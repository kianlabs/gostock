package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

func readInventoryForm(c *gin.Context, output any, maxPhotos int) (map[int]*inventoryPhoto, error) {
	media, _, _ := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if media != "multipart/form-data" {
		return nil, httpapi.ReadJSON(c, output)
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxUploadBytes)
	reader, err := c.Request.MultipartReader()
	if err != nil {
		return nil, httpapi.ReadError(err)
	}
	photos := make(map[int]*inventoryPhoto)
	hasData := false
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, httpapi.ReadError(err)
		}
		name := part.FormName()
		// FormData mengirim nama bawaan "blob" untuk Blob. Nama berkas kosong eksplisit berbeda dari parameter yang tidak dikirim.
		if name == "data" && !hasData && (part.FileName() == "" || part.FileName() == "blob") {
			media, _, err := mime.ParseMediaType(part.Header.Get("Content-Type"))
			if err != nil || media != "application/json" {
				return nil, httpapi.UnsupportedMediaTypeError{}
			}
			if err := httpapi.DecodeJSON(http.MaxBytesReader(c.Writer, part, httpapi.MaxJSON), output); err != nil {
				return nil, err
			}
			hasData = true
			continue
		}
		index, err := strconv.Atoi(strings.TrimPrefix(name, "photo_"))
		if err != nil || !strings.HasPrefix(name, "photo_") || index < 0 || index >= maxPhotos || photos[index] != nil || part.FileName() == "" {
			return nil, httpapi.InputError("Kolom unggahan foto tidak valid atau duplikat.")
		}
		photo, err := readPhoto(part)
		if err != nil {
			return nil, fmt.Errorf("Foto %d: %w", index+1, err)
		}
		photos[index] = photo
	}
	if !hasData {
		return nil, httpapi.InputError("Data formulir wajib diisi.")
	}
	return photos, nil
}

func limitPhotoUploads(c *gin.Context) {
	media, _, _ := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if media == "multipart/form-data" && (c.Request.Method == http.MethodPost || c.Request.Method == http.MethodPatch) {
		select {
		case photoUploadSlot <- struct{}{}:
			defer func() { <-photoUploadSlot }()
		default:
			httpapi.WriteError(c, httpapi.ErrPhotoBusy)
			c.Abort()
			return
		}
	}
	c.Next()
}

func routeInventoryID(c *gin.Context, name string) (int, bool) {
	return httpapi.EntityID(c, name, "barang")
}

func requestOperation(c *gin.Context, scope string, data any, photos map[int]*inventoryPhoto) (database.Operation, error) {
	key := c.GetHeader("Idempotency-Key")
	if len(key) > 128 || strings.ContainsAny(key, " \t\n\r") {
		return database.Operation{}, httpapi.InputError("Kunci pengiriman tidak valid.")
	}
	op := database.Operation{Scope: scope, Key: key}
	if key == "" {
		return op, nil
	}
	photoIDs := make(map[int]string, len(photos))
	for index, photo := range photos {
		photoIDs[index] = photo.ID
	}
	body, err := json.Marshal(struct {
		Data   any
		Photos map[int]string
	}{Data: data, Photos: photoIDs})
	if err != nil {
		return op, err
	}
	hash := sha256.Sum256(body)
	op.Fingerprint = hex.EncodeToString(hash[:])
	return op, nil
}

type inventoryHTTP struct {
	repo *ProductRepository
}

func registerInventoryRoutes(router *gin.Engine, repo *ProductRepository) {
	h := inventoryHTTP{repo: repo}
	product := router.Group("/api/products/:product")
	product.GET("", h.product)
	product.PATCH("", h.updateProduct)
	product.DELETE("", h.archiveProduct)
	product.DELETE("/permanent", h.deletePermanently)
	product.POST("/motifs", h.createMotifs)
	product.POST("/motifs/preview", h.previewMotifs)
	product.POST("/stock", h.adjustStock)
	motif := product.Group("/motifs/:motif")
	motif.GET("", h.motif)
	motif.PATCH("", h.updateMotif)
	motif.DELETE("", h.archiveMotif)
	motif.DELETE("/permanent", h.deletePermanently)
	motif.GET("/history", h.history)
	motif.POST("/variants", h.saveVariant)
	motif.PATCH("/variants/:variant", h.saveVariant)
	motif.DELETE("/variants/:variant", h.deleteVariant)
	motif.DELETE("/variants/:variant/permanent", h.deletePermanently)
	router.GET("/api/photos/:photo", photoHandler(repo))
	router.HEAD("/api/photos/:photo", photoHandler(repo))
}

func readProductForm(c *gin.Context) (CreateProductRequest, map[int]*inventoryPhoto, error) {
	var input CreateProductRequest
	limit := 1
	if c.Request.Method == http.MethodPost {
		limit = maxMotifsPerBatch
	}
	photos, err := readInventoryForm(c, &input, limit)
	if err != nil {
		return input, nil, err
	}
	input.Name, err = inventoryName(input.Name)
	if err != nil {
		return input, nil, err
	}
	if input.Name == "" {
		return input, nil, httpapi.InputError("Nama model wajib diisi.")
	}
	if input.Price <= 0 {
		return input, nil, httpapi.InputError("Harga dasar harus lebih dari Rp0.")
	}
	if input.Price > maxInventoryValue {
		return input, nil, httpapi.InputError("Harga dasar melebihi batas.")
	}
	if input.InitialMotifs != nil {
		if input.InitialMotif != nil || len(input.InitialMotifs) == 0 || len(input.InitialMotifs) > maxMotifsPerBatch || len(input.InitialMotifs) != len(photos) {
			return input, nil, httpapi.InputError("Pilih satu foto untuk setiap motif.")
		}
		for i := range input.InitialMotifs {
			if photos[i] == nil {
				return input, nil, httpapi.InputError("Urutan foto motif tidak valid.")
			}
		}
	} else if len(photos) > 1 || len(photos) == 1 && photos[0] == nil {
		return input, nil, httpapi.InputError("Foto model tidak valid.")
	}
	for i, raw := range input.motifs() {
		if c.Request.Method != http.MethodPost || raw.ModelPhotoURL != "" {
			return input, nil, httpapi.InputError("Gunakan foto unggahan model baru untuk motif awal.")
		}
		motif, err := validateMotif(raw)
		if err != nil {
			return input, nil, fmt.Errorf("Motif %d: %w", i+1, err)
		}
		if input.InitialMotif != nil {
			input.InitialMotif = &motif
		} else {
			input.InitialMotifs[i] = motif
		}
	}
	return input, photos, nil
}

func (h inventoryHTTP) product(c *gin.Context) {
	id, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	product, err := h.getProduct(c, id)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, product)
}

func (h inventoryHTTP) getProduct(c *gin.Context, id int) (Product, error) {
	product, err := h.repo.FindProduct(c.Request.Context(), id)
	if err != nil {
		return Product{}, err
	}
	prepared, err := prepareProducts([]Product{product})
	if err != nil {
		return Product{}, err
	}
	return prepared[0], nil
}

func (h inventoryHTTP) updateProduct(c *gin.Context) {
	id, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	input, photos, err := readProductForm(c)
	if err == nil {
		err = h.repo.UpdateProduct(c.Request.Context(), id, input, photos[0])
	}
	sendInventoryNoContent(c, err)
}

func (h inventoryHTTP) archiveProduct(c *gin.Context) {
	if err := httpapi.RequireNoBody(c); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if id, ok := routeInventoryID(c, "product"); ok {
		sendInventoryNoContent(c, h.repo.ArchiveProduct(c.Request.Context(), id))
	}
}

func sendInventoryNoContent(c *gin.Context, err error) {
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
