package httpapi

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
)

type InputError string

func (e InputError) Error() string { return string(e) }

const MaxJSON = 128 << 10

func DecodeJSON(body io.Reader, output any) error {
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(output); err != nil {
		return ReadError(err)
	}
	var extra json.RawMessage
	if err := decoder.Decode(&extra); err != io.EOF {
		return ReadError(err)
	}
	return nil
}

func ReadError(err error) error {
	var sizeError *http.MaxBytesError
	if errors.As(err, &sizeError) {
		return sizeError
	}
	return InputError("Isi permintaan tidak valid.")
}

type UnsupportedMediaTypeError struct{}

func (UnsupportedMediaTypeError) Error() string {
	return "Format permintaan harus JSON."
}

func RequireJSONContentType(c *gin.Context) error {
	media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || media != "application/json" {
		return UnsupportedMediaTypeError{}
	}
	return nil
}

// Tolak payload pada endpoint tanpa body agar data tambahan tidak diabaikan diam-diam.
func RequireNoBody(c *gin.Context) error {
	if c.Request.Body == nil || c.Request.ContentLength == 0 {
		return nil
	}
	var one [1]byte
	n, err := c.Request.Body.Read(one[:])
	if n > 0 {
		return InputError("Permintaan ini tidak menerima isi.")
	}
	if err != nil && err != io.EOF {
		return ReadError(err)
	}
	return nil
}

func ReadJSON(c *gin.Context, output any) error {
	if err := RequireJSONContentType(c); err != nil {
		return err
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxJSON)
	return DecodeJSON(c.Request.Body, output)
}

var ErrPhotoBusy = errors.New("unggahan lain sedang diproses")

type NotFoundError string

func (e NotFoundError) Error() string { return string(e) }

func WriteError(c *gin.Context, err error) {
	var input InputError
	var notFound NotFoundError
	var sizeError *http.MaxBytesError
	var mediaError UnsupportedMediaTypeError
	switch {
	case errors.As(err, &mediaError):
		c.JSON(http.StatusUnsupportedMediaType, gin.H{"error": err.Error()})
	case errors.As(err, &sizeError):
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "Ukuran permintaan melebihi batas."})
	case errors.Is(err, ErrPhotoBusy):
		c.Header("Retry-After", "2")
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "Unggahan lain sedang diproses. Coba lagi."})
	case errors.As(err, &input):
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
	case errors.As(err, &notFound):
		c.JSON(http.StatusNotFound, gin.H{"error": notFound.Error()})
	case errors.Is(err, sql.ErrNoRows):
		c.JSON(http.StatusNotFound, gin.H{"error": "Barang tidak ditemukan."})
	case errors.Is(err, database.ErrConflict):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
	default:
		log.Printf("inventory request failed: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Terjadi galat server."})
	}
}

func EntityID(c *gin.Context, name, label string) (int, bool) {
	id, err := strconv.Atoi(c.Param(name))
	if err != nil || id <= 0 {
		WriteError(c, InputError("ID "+label+" tidak valid."))
		return 0, false
	}
	return id, true
}

func QueryCursor(raw string) (int, error) {
	if raw == "" {
		return 0, nil
	}
	id, err := strconv.Atoi(raw)
	if err != nil || id < 1 {
		return 0, InputError("Posisi halaman tidak valid.")
	}
	return id, nil
}
func OneOf(value string, options ...string) bool {
	for _, option := range options {
		if value == option {
			return true
		}
	}
	return false
}

func Respond(c *gin.Context, status int, result any, err error) {
	if err != nil {
		WriteError(c, err)
		return
	}
	c.JSON(status, result)
}

func Operation(c *gin.Context, scope string, data any, photoIDs map[int]string) (database.Operation, error) {
	key := c.GetHeader("Idempotency-Key")
	if len(key) > 128 || strings.ContainsAny(key, " \t\n\r") {
		return database.Operation{}, InputError("Kunci pengiriman tidak valid.")
	}
	op := database.Operation{Scope: scope, Key: key}
	if key == "" {
		return op, nil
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
