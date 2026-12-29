package inventory

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/httpapi"
)

const (
	maxPhotoBytes    = 5 << 20
	maxUploadBytes   = 32 << 20
	maxPhotoPixels   = 16_000_000
	maxThumbnailSide = 480
)

type inventoryPhoto struct {
	ID        string
	MIME      string
	Original  []byte
	Thumbnail []byte
}

// Dekode satu unggahan sekaligus tanpa menghambat permintaan katalog dan stok.
var photoUploadSlot = make(chan struct{}, 1)

func readPhoto(r io.Reader) (*inventoryPhoto, error) {
	data, err := io.ReadAll(io.LimitReader(r, maxPhotoBytes+1))
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, httpapi.InputError("Unggahan foto tidak lengkap. Coba unggah kembali.")
	}
	if err != nil {
		return nil, fmt.Errorf("read photo: %w", err)
	}
	if len(data) > maxPhotoBytes {
		return nil, httpapi.InputError("Setiap foto maksimal 5 MiB.")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "jpeg" && format != "png") {
		return nil, httpapi.InputError("Gunakan foto JPEG atau PNG yang valid.")
	}
	if config.Width <= 0 || config.Height <= 0 || config.Width > maxPhotoPixels/config.Height {
		return nil, httpapi.InputError("Resolusi foto maksimal 16 megapiksel.")
	}
	source, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, httpapi.InputError("File foto rusak atau tidak lengkap.")
	}

	width, height := config.Width, config.Height
	if side := max(width, height); side > maxThumbnailSide {
		width = max(1, int(int64(width)*maxThumbnailSide/int64(side)))
		height = max(1, int(int64(height)*maxThumbnailSide/int64(side)))
	}
	orientation := 1
	if format == "jpeg" {
		orientation = jpegOrientation(data)
	}
	size := image.Pt(width, height)
	if orientation >= 5 {
		size = image.Pt(height, width)
	}
	thumbnail := image.NewRGBA(image.Rectangle{Max: size})
	bounds := source.Bounds()
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			dstX, dstY := orientedPhotoPoint(x, y, width, height, orientation)
			thumbnail.Set(dstX, dstY, source.At(bounds.Min.X+int(int64(x)*int64(config.Width)/int64(width)), bounds.Min.Y+int(int64(y)*int64(config.Height)/int64(height))))
		}
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, thumbnail, &jpeg.Options{Quality: 82}); err != nil {
		return nil, fmt.Errorf("encode photo thumbnail: %w", err)
	}
	hash := sha256.Sum256(data)
	return &inventoryPhoto{
		ID: hex.EncodeToString(hash[:]), MIME: "image/" + format, Original: data, Thumbnail: encoded.Bytes(),
	}, nil
}

func orientedPhotoPoint(x, y, width, height, orientation int) (int, int) {
	switch orientation {
	case 2:
		return width - 1 - x, y
	case 3:
		return width - 1 - x, height - 1 - y
	case 4:
		return x, height - 1 - y
	case 5:
		return y, x
	case 6:
		return height - 1 - y, x
	case 7:
		return height - 1 - y, width - 1 - x
	case 8:
		return y, width - 1 - x
	default:
		return x, y
	}
}

func jpegOrientation(data []byte) int {
	for offset := 2; offset+4 <= len(data) && data[offset] == 0xff; {
		marker := data[offset+1]
		if marker == 0xda || marker == 0xd9 {
			break
		}
		length := int(binary.BigEndian.Uint16(data[offset+2:]))
		if length < 2 || length > len(data)-offset-2 {
			break
		}
		body := data[offset+4 : offset+2+length]
		if marker == 0xe1 && bytes.HasPrefix(body, []byte("Exif\x00\x00")) {
			return exifOrientation(body[6:])
		}
		offset += 2 + length
	}
	return 1
}

func exifOrientation(tiff []byte) int {
	if len(tiff) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	offset := int64(order.Uint32(tiff[4:]))
	if order.Uint16(tiff[2:]) != 42 || offset < 8 || offset+2 > int64(len(tiff)) {
		return 1
	}
	directory := tiff[offset:]
	entries := min(int(order.Uint16(directory)), (len(directory)-2)/12)
	for i := 0; i < entries; i++ {
		entry := directory[2+i*12:]
		if order.Uint16(entry) == 0x112 && order.Uint16(entry[2:]) == 3 && order.Uint32(entry[4:]) == 1 {
			orientation := int(order.Uint16(entry[8:]))
			if orientation >= 1 && orientation <= 8 {
				return orientation
			}
		}
	}
	return 1
}

func thumbnailURL(photoID sql.NullString) string {
	if !photoID.Valid {
		return ""
	}
	return "/api/photos/" + photoID.String + "?thumbnail=1"
}

func storePhoto(ctx context.Context, tx *sql.Tx, photo *inventoryPhoto) (sql.NullString, error) {
	if photo == nil {
		return sql.NullString{}, nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO inventory_photos (id, mime_type, original, thumbnail)
		VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, photo.ID, photo.MIME, photo.Original, photo.Thumbnail)
	if err != nil {
		return sql.NullString{}, fmt.Errorf("store photo: %w", err)
	}
	return sql.NullString{String: photo.ID, Valid: true}, nil
}

func deleteUnusedPhoto(ctx context.Context, tx *sql.Tx, photoID sql.NullString) error {
	if !photoID.Valid {
		return nil
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM inventory_photos WHERE id = ?
		AND NOT EXISTS (SELECT 1 FROM motifs WHERE photo_id = ?)
		AND NOT EXISTS (SELECT 1 FROM products WHERE photo_id = ?)
		AND NOT EXISTS (SELECT 1 FROM order_items WHERE photo_id = ?)`, photoID.String, photoID.String, photoID.String, photoID.String)
	if err != nil {
		return fmt.Errorf("delete unused photo: %w", err)
	}
	return nil
}

// ID foto adalah hash isinya, jadi satu URL tidak pernah berganti gambar.
const photoCacheControl = "private, max-age=2592000, immutable"

func (r *ProductRepository) photoMeta(ctx context.Context, id string, thumbnail bool) (string, int, error) {
	query := "SELECT mime_type, length(original) FROM inventory_photos WHERE id = ?"
	if thumbnail {
		query = "SELECT 'image/jpeg', length(thumbnail) FROM inventory_photos WHERE id = ?"
	}
	var mime string
	var size int
	err := r.db.QueryRowContext(ctx, query, id).Scan(&mime, &size)
	return mime, size, err
}

func (r *ProductRepository) photoExists(ctx context.Context, id string) (bool, error) {
	var exists bool
	err := r.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM inventory_photos WHERE id = ?)", id).Scan(&exists)
	return exists, err
}

func (r *ProductRepository) photo(ctx context.Context, id string, thumbnail bool) (string, []byte, error) {
	query := "SELECT mime_type, original FROM inventory_photos WHERE id = ?"
	if thumbnail {
		query = "SELECT 'image/jpeg', thumbnail FROM inventory_photos WHERE id = ?"
	}
	var mime string
	var data []byte
	err := r.db.QueryRowContext(ctx, query, id).Scan(&mime, &data)
	return mime, data, err
}

func photoHandler(repo *ProductRepository) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.Param("photo")
		if _, err := hex.DecodeString(id); len(id) != sha256.Size*2 || err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		thumbnail := c.Query("thumbnail") == "1"
		etag := strconv.Quote(fmt.Sprintf("%s-%t", id, thumbnail))
		// Cek If-None-Match sebelum membaca BLOB agar revalidasi 304 hanya memakai index PK.
		if c.GetHeader("If-None-Match") == etag {
			exists, err := repo.photoExists(c.Request.Context(), id)
			if err != nil {
				httpapi.WriteError(c, err)
				return
			}
			if !exists {
				httpapi.WriteError(c, sql.ErrNoRows)
				return
			}
			c.Header("Cache-Control", photoCacheControl)
			c.Header("ETag", etag)
			c.Header("X-Content-Type-Options", "nosniff")
			c.Status(http.StatusNotModified)
			return
		}
		if c.Request.Method == http.MethodHead {
			mime, size, err := repo.photoMeta(c.Request.Context(), id, thumbnail)
			if err != nil {
				httpapi.WriteError(c, err)
				return
			}
			c.Header("Cache-Control", photoCacheControl)
			c.Header("ETag", etag)
			c.Header("X-Content-Type-Options", "nosniff")
			c.Header("Content-Length", strconv.Itoa(size))
			c.Header("Content-Type", mime)
			c.Status(http.StatusOK)
			return
		}
		mime, data, err := repo.photo(c.Request.Context(), id, thumbnail)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.Header("Cache-Control", photoCacheControl)
		c.Header("ETag", etag)
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Length", strconv.Itoa(len(data)))
		c.Header("Content-Type", mime)
		c.Data(http.StatusOK, mime, data)
	}
}
