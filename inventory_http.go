package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

const maxInventoryJSON = 128 << 10

func decodeInventoryJSON(body io.Reader, output any) error {
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(output); err != nil {
		return requestReadError(err)
	}
	var extra json.RawMessage
	if err := decoder.Decode(&extra); err != io.EOF {
		return requestReadError(err)
	}
	return nil
}

func requestReadError(err error) error {
	var sizeError *http.MaxBytesError
	if errors.As(err, &sizeError) {
		return sizeError
	}
	return inventoryInputError("Isi permintaan tidak valid.")
}

type unsupportedMediaTypeError struct{}

func (unsupportedMediaTypeError) Error() string {
	return "Format permintaan harus JSON."
}

func requireJSONContentType(c *gin.Context) error {
	media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || media != "application/json" {
		return unsupportedMediaTypeError{}
	}
	return nil
}

// requireNoBody rejects a payload on mutations that take none, so a stray
// or smuggled body is never silently ignored.
func requireNoBody(c *gin.Context) error {
	if c.Request.Body == nil || c.Request.ContentLength == 0 {
		return nil
	}
	var one [1]byte
	n, err := c.Request.Body.Read(one[:])
	if n > 0 {
		return inventoryInputError("Permintaan ini tidak menerima isi.")
	}
	if err != nil && err != io.EOF {
		return requestReadError(err)
	}
	return nil
}

func readJSON(c *gin.Context, output any) error {
	if err := requireJSONContentType(c); err != nil {
		return err
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxInventoryJSON)
	return decodeInventoryJSON(c.Request.Body, output)
}

func readInventoryForm(c *gin.Context, output any, maxPhotos int) (map[int]*inventoryPhoto, error) {
	media, _, _ := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if media != "multipart/form-data" {
		return nil, readJSON(c, output)
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxUploadBytes)
	reader, err := c.Request.MultipartReader()
	if err != nil {
		return nil, requestReadError(err)
	}
	photos := make(map[int]*inventoryPhoto)
	hasData := false
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, requestReadError(err)
		}
		name := part.FormName()
		// Browsers send a Blob part with the default filename "blob"
		// (FormData.set with a Blob and no filename); an explicit empty
		// filename is the other shape our frontend may produce. Any
		// other filename is not the JSON data contract.
		if name == "data" && !hasData && (part.FileName() == "" || part.FileName() == "blob") {
			media, _, err := mime.ParseMediaType(part.Header.Get("Content-Type"))
			if err != nil || media != "application/json" {
				return nil, unsupportedMediaTypeError{}
			}
			if err := decodeInventoryJSON(http.MaxBytesReader(c.Writer, part, maxInventoryJSON), output); err != nil {
				return nil, err
			}
			hasData = true
			continue
		}
		index, err := strconv.Atoi(strings.TrimPrefix(name, "photo_"))
		if err != nil || !strings.HasPrefix(name, "photo_") || index < 0 || index >= maxPhotos || photos[index] != nil || part.FileName() == "" {
			return nil, inventoryInputError("Kolom unggahan foto tidak valid atau duplikat.")
		}
		photo, err := readPhoto(part)
		if err != nil {
			return nil, fmt.Errorf("Foto %d: %w", index+1, err)
		}
		photos[index] = photo
	}
	if !hasData {
		return nil, inventoryInputError("Data formulir wajib diisi.")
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
			inventoryError(c, errPhotoBusy)
			c.Abort()
			return
		}
	}
	c.Next()
}

var errPhotoBusy = errors.New("unggahan lain sedang diproses")

type inventoryNotFoundError string

func (e inventoryNotFoundError) Error() string { return string(e) }

func inventoryError(c *gin.Context, err error) {
	var input inventoryInputError
	var notFound inventoryNotFoundError
	var sizeError *http.MaxBytesError
	var mediaError unsupportedMediaTypeError
	switch {
	case errors.As(err, &mediaError):
		c.JSON(http.StatusUnsupportedMediaType, gin.H{"error": err.Error()})
	case errors.As(err, &sizeError):
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "Ukuran permintaan melebihi batas."})
	case errors.Is(err, errPhotoBusy):
		c.Header("Retry-After", "2")
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "Unggahan lain sedang diproses. Coba lagi."})
	case errors.As(err, &input):
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
	case errors.As(err, &notFound):
		c.JSON(http.StatusNotFound, gin.H{"error": notFound.Error()})
	case errors.Is(err, sql.ErrNoRows):
		c.JSON(http.StatusNotFound, gin.H{"error": "Barang tidak ditemukan."})
	case errors.Is(err, errInventoryConflict):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
	default:
		log.Printf("inventory request failed: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Terjadi galat server."})
	}
}

func routeEntityID(c *gin.Context, name, label string) (int, bool) {
	id, err := strconv.Atoi(c.Param(name))
	if err != nil || id <= 0 {
		inventoryError(c, inventoryInputError("ID "+label+" tidak valid."))
		return 0, false
	}
	return id, true
}

func routeInventoryID(c *gin.Context, name string) (int, bool) {
	return routeEntityID(c, name, "barang")
}

func requestOperation(c *gin.Context, scope string, data any, photos map[int]*inventoryPhoto) (inventoryOperation, error) {
	key := c.GetHeader("Idempotency-Key")
	if len(key) > 128 || strings.ContainsAny(key, " \t\n\r") {
		return inventoryOperation{}, inventoryInputError("Kunci pengiriman tidak valid.")
	}
	op := inventoryOperation{scope: scope, key: key}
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
	op.fingerprint = hex.EncodeToString(hash[:])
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
		return input, nil, inventoryInputError("Nama model wajib diisi.")
	}
	if input.Price <= 0 {
		return input, nil, inventoryInputError("Harga dasar harus lebih dari Rp0.")
	}
	if input.Price > maxInventoryValue {
		return input, nil, inventoryInputError("Harga dasar melebihi batas.")
	}
	if input.InitialMotifs != nil {
		if input.InitialMotif != nil || len(input.InitialMotifs) == 0 || len(input.InitialMotifs) > maxMotifsPerBatch || len(input.InitialMotifs) != len(photos) {
			return input, nil, inventoryInputError("Pilih satu foto untuk setiap motif.")
		}
		for i := range input.InitialMotifs {
			if photos[i] == nil {
				return input, nil, inventoryInputError("Urutan foto motif tidak valid.")
			}
		}
	} else if len(photos) > 1 || len(photos) == 1 && photos[0] == nil {
		return input, nil, inventoryInputError("Foto model tidak valid.")
	}
	for i, raw := range input.motifs() {
		if c.Request.Method != http.MethodPost || raw.ModelPhotoURL != "" {
			return input, nil, inventoryInputError("Gunakan foto unggahan model baru untuk motif awal.")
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
		inventoryError(c, err)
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
	if err := requireNoBody(c); err != nil {
		inventoryError(c, err)
		return
	}
	if id, ok := routeInventoryID(c, "product"); ok {
		sendInventoryNoContent(c, h.repo.ArchiveProduct(c.Request.Context(), id))
	}
}

func sendInventoryNoContent(c *gin.Context, err error) {
	if err != nil {
		inventoryError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
