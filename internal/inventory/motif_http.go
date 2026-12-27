package inventory

import (
	"database/sql"
	"fmt"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

func readMotifs(c *gin.Context, preview bool) ([]MotifInput, map[int]*inventoryPhoto, error) {
	var inputs []MotifInput
	var photos map[int]*inventoryPhoto
	var err error
	if preview {
		err = httpapi.ReadJSON(c, &inputs)
	} else {
		photos, err = readInventoryForm(c, &inputs, maxMotifsPerBatch)
	}
	if err != nil {
		return nil, nil, err
	}
	if len(inputs) == 0 || len(inputs) > maxMotifsPerBatch {
		return nil, nil, httpapi.InputError("Isi antara 1 dan 24 motif.")
	}
	for index := range photos {
		if index >= len(inputs) {
			return nil, nil, httpapi.InputError("Foto tidak memiliki baris motif.")
		}
	}
	for i, input := range inputs {
		if input.ModelPhotoURL != "" && photos[i] != nil {
			return nil, nil, httpapi.InputError(fmt.Sprintf("Motif %d: pilih foto model atau unggah foto baru.", i+1))
		}
		inputs[i], err = validateMotif(input)
		if err != nil {
			return nil, nil, fmt.Errorf("Motif %d: %w", i+1, err)
		}
	}
	return inputs, photos, nil
}

func (h inventoryHTTP) previewMotifs(c *gin.Context) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	inputs, _, err := readMotifs(c, true)
	if err == nil {
		err = h.repo.CheckMotifDefaults(c.Request.Context(), productID, inputs)
	}
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	var stock int64
	for _, motif := range inputs {
		for _, variant := range motif.Variants {
			stock += int64(*variant.Stock)
		}
	}
	c.JSON(http.StatusOK, gin.H{"motifs": len(inputs), "stock": stock})
}

func (h inventoryHTTP) createMotifs(c *gin.Context) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	input, photos, err := readMotifs(c, false)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	op, err := requestOperation(c, fmt.Sprintf("motifs:%d", productID), input, photos)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	motifs, err := h.repo.CreateMotifs(c.Request.Context(), productID, input, photos, op)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusCreated, motifs)
}

func motifRouteIDs(c *gin.Context) (int, int, bool) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return 0, 0, false
	}
	motifID, ok := routeInventoryID(c, "motif")
	return productID, motifID, ok
}

func (h inventoryHTTP) motif(c *gin.Context) {
	productID, motifID, ok := motifRouteIDs(c)
	if !ok {
		return
	}
	product, err := h.getProduct(c, productID)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	for _, motif := range product.Motifs {
		if motif.ID == motifID {
			c.JSON(http.StatusOK, motif)
			return
		}
	}
	httpapi.WriteError(c, sql.ErrNoRows)
}

func (h inventoryHTTP) updateMotif(c *gin.Context) {
	productID, motifID, ok := motifRouteIDs(c)
	if !ok {
		return
	}
	var input struct {
		Name     *string          `json:"name"`
		Expected *catalogSnapshot `json:"expected"`
	}
	photos, err := readInventoryForm(c, &input, 1)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if input.Name == nil {
		httpapi.WriteError(c, httpapi.InputError("Kirim nama motif. Gunakan teks kosong untuk nama otomatis."))
		return
	}
	name, err := inventoryName(*input.Name)
	if err == nil {
		err = h.repo.UpdateMotif(c.Request.Context(), productID, motifID, name, photos[0], input.Expected)
	}
	sendInventoryNoContent(c, err)
}

func (h inventoryHTTP) archiveMotif(c *gin.Context) {
	if err := httpapi.RequireNoBody(c); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	productID, motifID, ok := motifRouteIDs(c)
	if ok {
		sendInventoryNoContent(c, h.repo.ArchiveMotif(c.Request.Context(), productID, motifID))
	}
}

func (h inventoryHTTP) saveVariant(c *gin.Context) {
	productID, motifID, ok := motifRouteIDs(c)
	if !ok {
		return
	}
	status, variantID := http.StatusCreated, 0
	if c.Request.Method == http.MethodPatch {
		status = http.StatusOK
		variantID, ok = routeInventoryID(c, "variant")
		if !ok {
			return
		}
	}
	var input VariantInput
	if err := httpapi.ReadJSON(c, &input); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	input, err := normalizeVariant(input)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if (variantID == 0) != (input.Stock != nil) {
		httpapi.WriteError(c, httpapi.InputError("Isi stok awal saat membuat ukuran. Gunakan Atur stok untuk koreksi."))
		return
	}
	var op database.Operation
	if variantID == 0 {
		op, err = httpapi.Operation(c, fmt.Sprintf("variant:create:%d:%d", productID, motifID), input, nil)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
	}
	variant, err := h.repo.SaveVariant(c.Request.Context(), productID, motifID, variantID, input, op)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(status, variant)
}

func (h inventoryHTTP) deleteVariant(c *gin.Context) {
	if err := httpapi.RequireNoBody(c); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	productID, motifID, ok := motifRouteIDs(c)
	if !ok {
		return
	}
	if variantID, ok := routeInventoryID(c, "variant"); ok {
		sendInventoryNoContent(c, h.repo.DeleteVariant(c.Request.Context(), productID, motifID, variantID, c.Query("expected_size")))
	}
}

func (h inventoryHTTP) adjustStock(c *gin.Context) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	var input StockRequest
	err := httpapi.ReadJSON(c, &input)
	if err == nil {
		err = validateStockRequest(input)
	}
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	op, err := requestOperation(c, fmt.Sprintf("stock:%d", productID), input, nil)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	result, err := h.repo.AdjustStock(c.Request.Context(), productID, input, op)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func (h inventoryHTTP) history(c *gin.Context) {
	productID, motifID, ok := motifRouteIDs(c)
	if !ok {
		return
	}
	var before int
	if raw := c.Query("before"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 {
			httpapi.WriteError(c, httpapi.InputError("Posisi riwayat tidak valid."))
			return
		}
		before = value
	}
	filterType := c.Query("type")
	if !httpapi.OneOf(filterType, "", "masuk", "keep", "keluar", "koreksi", "rusak") {
		httpapi.WriteError(c, httpapi.InputError("Filter riwayat stok tidak valid."))
		return
	}
	history, err := h.repo.StockHistory(c.Request.Context(), productID, motifID, before, filterType)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, history)
}
