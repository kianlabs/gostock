package inventory

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/kianlabs/gostock/internal/database"
)

const motifDefaultsQuery = "SELECT price, photo_id FROM products WHERE id = ? AND archived_at IS NULL"

func (r *ProductRepository) CheckMotifDefaults(ctx context.Context, productID int, inputs []MotifInput) error {
	_, _, err := readMotifDefaults(r.db.QueryRowContext(ctx, motifDefaultsQuery, productID), inputs)
	return err
}

// Cek ulang poster dalam transaksi karena hasil pratinjau bisa kedaluwarsa.
func readMotifDefaults(row *sql.Row, inputs []MotifInput) (int, sql.NullString, error) {
	var price int
	var photoID sql.NullString
	if err := row.Scan(&price, &photoID); err != nil {
		return 0, sql.NullString{}, err
	}
	for i, input := range inputs {
		if input.ModelPhotoURL != "" && input.ModelPhotoURL != thumbnailURL(photoID) {
			return 0, sql.NullString{}, fmt.Errorf("%w: periksa kembali foto model untuk motif %d", database.ErrConflict, i+1)
		}
	}
	return price, photoID, nil
}

func (r *ProductRepository) CreateMotifs(ctx context.Context, productID int, inputs []MotifInput, photos map[int]*inventoryPhoto, op database.Operation) ([]Motif, error) {
	var motifs []Motif
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &motifs)
		if err != nil {
			return err
		}
		if replayed {
			if err := requireReplayTargets(ctx, tx, "products", []int{productID}); err != nil {
				return err
			}
			return requireMotifReplayTargets(ctx, tx, motifs)
		}
		defaultPrice, modelPhotoID, err := readMotifDefaults(tx.QueryRowContext(ctx, motifDefaultsQuery, productID), inputs)
		if err != nil {
			return err
		}
		// Saat beralih ke galeri, motif lama tetap memakai sampul model jika belum memiliki foto sendiri.
		if modelPhotoID.Valid {
			_, err = tx.ExecContext(ctx, `UPDATE motifs SET photo_id = ?
				WHERE product_id = ? AND archived_at IS NULL AND photo_id IS NULL AND image_url = ''
				AND (SELECT COUNT(*) FROM motifs WHERE product_id = ? AND archived_at IS NULL) = 1`,
				modelPhotoID, productID, productID)
			if err != nil {
				return fmt.Errorf("retain first motif cover: %w", err)
			}
		}
		motifs = make([]Motif, 0, len(inputs))
		for index, input := range inputs {
			photoID := modelPhotoID
			if input.ModelPhotoURL == "" {
				photoID, err = storePhoto(ctx, tx, photos[index])
				if err != nil {
					return fmt.Errorf("store photo for motif %d: %w", index+1, err)
				}
			}
			motif, err := createMotif(ctx, tx, productID, defaultPrice, input, photoID)
			if err != nil {
				return fmt.Errorf("create motif %d: %w", index+1, err)
			}
			motifs = append(motifs, motif)
		}
		return op.Save(ctx, tx, motifs)
	})
	return motifs, err
}

func canonicalMotifNumber(name string) (int, bool) {
	const prefix = "Motif "
	if !strings.HasPrefix(name, prefix) {
		return 0, false
	}
	number, err := strconv.Atoi(strings.TrimPrefix(name, prefix))
	if err != nil || number <= 0 || name != fmt.Sprintf("Motif %03d", number) {
		return 0, false
	}
	return number, true
}

// Lewati nomor yang sudah dipakai sebagai nama khusus dalam model ini.
func nextMotifNumber(ctx context.Context, tx *sql.Tx, productID int) (int, error) {
	for attempts := 0; attempts < 10000; attempts++ {
		var seq int
		err := tx.QueryRowContext(ctx, `INSERT INTO product_motif_sequences (product_id, last_number)
			VALUES (?, 1)
			ON CONFLICT(product_id) DO UPDATE SET last_number = last_number + 1
			RETURNING last_number`, productID).Scan(&seq)
		if err != nil {
			return 0, fmt.Errorf("allocate motif number: %w", err)
		}
		var used int
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM motifs WHERE product_id=? AND name=?)`,
			productID, fmt.Sprintf("Motif %03d", seq)).Scan(&used); err != nil {
			return 0, fmt.Errorf("check motif name: %w", err)
		}
		if used == 0 {
			return seq, nil
		}
	}
	return 0, fmt.Errorf("allocate motif number: no free code")
}

// Nomor otomatis tetap milik motif asal meski namanya berubah.
func requireAvailableMotifName(ctx context.Context, tx *sql.Tx, productID, motifID int, name string, owned sql.NullInt64) error {
	number, canonical := canonicalMotifNumber(name)
	if !canonical {
		return nil
	}
	var used, unchanged int
	query := "SELECT EXISTS(SELECT 1 FROM motifs WHERE product_id=? AND name=?"
	args := []any{productID, name}
	if motifID != 0 {
		query += " AND id<>?"
		args = append(args, motifID)
	}
	if err := tx.QueryRowContext(ctx, query+")", args...).Scan(&used); err != nil {
		return err
	}
	if used != 0 {
		return fmt.Errorf("%w: nama motif otomatis sudah digunakan pada model ini", database.ErrConflict)
	}
	if motifID != 0 {
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM motifs WHERE id=? AND name=?)", motifID, name).Scan(&unchanged); err != nil {
			return err
		}
		if unchanged != 0 {
			return nil
		}
	}
	if owned.Valid && owned.Int64 == int64(number) {
		return nil
	}
	var allocated int
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM motifs WHERE product_id=? AND id<>? AND motif_number=?)`,
		productID, motifID, number).Scan(&allocated); err != nil {
		return err
	}
	if allocated != 0 {
		return fmt.Errorf("%w: nomor motif sudah dialokasikan pada model ini", database.ErrConflict)
	}
	var last sql.NullInt64
	if err := tx.QueryRowContext(ctx, "SELECT last_number FROM product_motif_sequences WHERE product_id=?", productID).Scan(&last); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if last.Valid && last.Int64 >= int64(number) {
		return fmt.Errorf("%w: nomor motif sudah dialokasikan pada model ini", database.ErrConflict)
	}
	return nil
}

func createMotif(ctx context.Context, tx *sql.Tx, productID, defaultPrice int, input MotifInput, photoID sql.NullString) (Motif, error) {
	motif := Motif{Name: input.Name, Variants: make([]Variant, 0, len(input.Variants))}
	if photoID.Valid {
		motif.ImageURL = "/api/photos/" + photoID.String
		motif.ThumbnailURL = thumbnailURL(photoID)
	}
	var motifNumber sql.NullInt64
	if motif.Name == "" {
		seq, err := nextMotifNumber(ctx, tx, productID)
		if err != nil {
			return Motif{}, err
		}
		motifNumber = sql.NullInt64{Int64: int64(seq), Valid: true}
		motif.Name = fmt.Sprintf("Motif %03d", seq)
	} else if err := requireAvailableMotifName(ctx, tx, productID, 0, motif.Name, sql.NullInt64{}); err != nil {
		return Motif{}, err
	}
	err := tx.QueryRowContext(ctx, `INSERT INTO motifs (id,product_id,name,image_url,photo_id,motif_number)
		VALUES (MAX((SELECT COALESCE(MAX(id),0) FROM motifs),COALESCE((
			SELECT CAST(response AS INTEGER) FROM inventory_requests WHERE scope='catalog:deleted-id' AND key='motifs'
		),0))+1,?,?,'',?,?) RETURNING id`, productID, motif.Name, photoID, motifNumber).Scan(&motif.ID)
	if err != nil {
		return Motif{}, fmt.Errorf("insert motif: %w", err)
	}

	for _, variant := range input.Variants {
		created, err := createVariant(ctx, tx, motif.ID, defaultPrice, variant)
		if err != nil {
			return Motif{}, err
		}
		motif.Variants = append(motif.Variants, created)
	}
	return motif, nil
}

func (r *ProductRepository) UpdateMotif(ctx context.Context, productID, motifID int, name string, photo *inventoryPhoto, expected *catalogSnapshot) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		if _, err := activeMotifPrice(ctx, tx, productID, motifID); err != nil {
			return err
		}
		var previous sql.NullString
		var motifNumber sql.NullInt64
		var current catalogSnapshot
		if err := tx.QueryRowContext(ctx, "SELECT name, COALESCE('/api/photos/' || photo_id, image_url), photo_id, motif_number FROM motifs WHERE id = ?", motifID).
			Scan(&current.Name, &current.ImageURL, &previous, &motifNumber); err != nil {
			return err
		}
		if expected != nil && *expected != current {
			return fmt.Errorf("%w: periksa kembali nama dan foto motif", database.ErrConflict)
		}
		photoID, err := storePhoto(ctx, tx, photo)
		if err != nil {
			return err
		}
		if name == "" {
			if !motifNumber.Valid {
				seq, err := nextMotifNumber(ctx, tx, productID)
				if err != nil {
					return err
				}
				motifNumber = sql.NullInt64{Int64: int64(seq), Valid: true}
			}
			name = fmt.Sprintf("Motif %03d", motifNumber.Int64)
			if err := requireAvailableMotifName(ctx, tx, productID, motifID, name, motifNumber); err != nil {
				return err
			}
		} else if err := requireAvailableMotifName(ctx, tx, productID, motifID, name, motifNumber); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE motifs SET name = ?, motif_number = ?, photo_id = COALESCE(?, photo_id) WHERE id = ?", name, motifNumber, photoID, motifID)
		if err != nil {
			return fmt.Errorf("update motif: %w", err)
		}
		return deleteUnusedPhoto(ctx, tx, previous)
	})
}

// ArchiveMotif mengarsipkan motif. Idempoten berbasis state seperti
// ArchiveProduct: motif yang sudah terarsip di bawah produk ini
// mengembalikan sukses tanpa mengubah archived_at. Motif yang tidak ada
// atau milik produk lain tetap ErrNoRows, dan motif aktif di bawah produk
// yang sudah terarsip juga ErrNoRows seperti sebelumnya. Aturan stok nol
// hanya berlaku selagi motif masih aktif.
func (r *ProductRepository) ArchiveMotif(ctx context.Context, productID, motifID int) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var motifArchivedAt, productArchivedAt sql.NullString
		err := tx.QueryRowContext(ctx, `SELECT m.archived_at, p.archived_at
			FROM motifs m JOIN products p ON p.id = m.product_id
			WHERE p.id = ? AND m.id = ?`, productID, motifID).
			Scan(&motifArchivedAt, &productArchivedAt)
		if err != nil {
			return err
		}
		if motifArchivedAt.Valid {
			return nil
		}
		if productArchivedAt.Valid {
			return sql.ErrNoRows
		}
		var hasStock bool
		err = tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM variants WHERE motif_id = ? AND stock > 0)", motifID).Scan(&hasStock)
		if err != nil {
			return err
		}
		if hasStock {
			return fmt.Errorf("%w: arsip hanya untuk motif dengan stok fisik nol", database.ErrConflict)
		}
		_, err = tx.ExecContext(ctx, "UPDATE motifs SET archived_at = CURRENT_TIMESTAMP WHERE id = ? AND archived_at IS NULL", motifID)
		return err
	})
}

func createVariant(ctx context.Context, tx *sql.Tx, motifID, defaultPrice int, input VariantInput) (Variant, error) {
	variant := Variant{Size: input.Size, Stock: *input.Stock, Available: *input.Stock, UsesDefaultPrice: input.Price == nil, Price: defaultPrice}
	if input.Price != nil {
		variant.Price = *input.Price
	}
	err := tx.QueryRowContext(ctx, `UPDATE variant_id_sequence
		SET last_id = MAX(last_id, (SELECT COALESCE(MAX(id), 0) FROM variants)) + 1
		WHERE singleton = 1 RETURNING last_id`).Scan(&variant.ID)
	if err != nil {
		return Variant{}, fmt.Errorf("allocate variant ID: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO variants (id, motif_id, size, price, stock, uses_default_price)
		VALUES (?, ?, ?, ?, ?, ?)`, variant.ID, motifID, variant.Size, variant.Price, variant.Stock, variant.UsesDefaultPrice)
	if err != nil {
		return Variant{}, fmt.Errorf("insert variant: %w", err)
	}
	if variant.Stock > 0 {
		before := Variant{ID: variant.ID, Size: variant.Size}
		if err := insertMovement(ctx, tx, before, variant.Stock, "stok_awal"); err != nil {
			return Variant{}, err
		}
	}
	return variant, nil
}

func siblingSizes(ctx context.Context, tx *sql.Tx, motifID, exceptID int) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT size FROM variants WHERE motif_id = ? AND id <> ?", motifID, exceptID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sizes := []string{}
	for rows.Next() {
		var size string
		if err := rows.Scan(&size); err != nil {
			return nil, err
		}
		sizes = append(sizes, size)
	}
	return sizes, rows.Err()
}

func (r *ProductRepository) SaveVariant(ctx context.Context, productID, motifID, variantID int, input VariantInput, op database.Operation) (Variant, error) {
	var variant Variant
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		if replayed, err := op.Replay(ctx, tx, &variant); replayed || err != nil {
			return err
		}
		defaultPrice, err := activeMotifPrice(ctx, tx, productID, motifID)
		if err != nil {
			return err
		}
		sizes, err := siblingSizes(ctx, tx, motifID, variantID)
		if err != nil {
			return err
		}
		if err := validateSizes(append(sizes, input.Size)); err != nil {
			return err
		}
		if variantID == 0 {
			variant, err = createVariant(ctx, tx, motifID, defaultPrice, input)
			if err != nil {
				return err
			}
			return op.Save(ctx, tx, variant)
		}
		var current Variant
		if err := tx.QueryRowContext(ctx, `SELECT size, CASE WHEN uses_default_price THEN ? ELSE price END, uses_default_price, stock, reserved
			FROM variants WHERE id=? AND motif_id=?`, defaultPrice, variantID, motifID).
			Scan(&current.Size, &current.Price, &current.UsesDefaultPrice, &current.Stock, &current.Reserved); err != nil {
			return err
		}
		if expected := input.Expected; expected != nil && (current.Size != expected.Size ||
			current.Price != expected.Price || current.UsesDefaultPrice != expected.UsesDefaultPrice) {
			return fmt.Errorf("%w: periksa kembali ukuran dan harga", database.ErrConflict)
		}
		if current.Size != input.Size {
			if current.Reserved > 0 {
				return fmt.Errorf("%w: ukuran yang sedang di-Keep tidak dapat diganti", database.ErrConflict)
			}
			// Penggantian nama juga mengubah label stok yang baru dihitung admin lain.
			if expected := input.Expected; expected != nil && expected.Stock != nil && *expected.Stock != current.Stock {
				return fmt.Errorf("%w: periksa stok fisik sebelum mengganti ukuran", database.ErrConflict)
			}
		}
		variant.ID, variant.Size, variant.Price = variantID, input.Size, defaultPrice
		variant.UsesDefaultPrice = input.Price == nil
		if input.Price != nil {
			variant.Price = *input.Price
		}
		err = tx.QueryRowContext(ctx, `UPDATE variants SET size = ?, price = ?, uses_default_price = ?
			WHERE id = ? AND motif_id = ? RETURNING stock, reserved`, variant.Size, variant.Price, variant.UsesDefaultPrice,
			variantID, motifID).Scan(&variant.Stock, &variant.Reserved)
		variant.Available = variant.Stock - variant.Reserved
		return err
	})
	return variant, err
}

func (r *ProductRepository) DeleteVariant(ctx context.Context, productID, motifID, variantID int, expectedSize string) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		if _, err := activeMotifPrice(ctx, tx, productID, motifID); err != nil {
			return err
		}
		var size string
		var stock int
		var hasHistory bool
		err := tx.QueryRowContext(ctx, `SELECT size, stock, EXISTS(SELECT 1 FROM stock_movements WHERE variant_id = variants.id)
			FROM variants WHERE id = ? AND motif_id = ?`, variantID, motifID).Scan(&size, &stock, &hasHistory)
		if err != nil {
			return err
		}
		if expectedSize != "" && expectedSize != size {
			return fmt.Errorf("%w: periksa kembali ukuran sebelum menghapus", database.ErrConflict)
		}
		if stock != 0 || hasHistory {
			return fmt.Errorf("%w: ukuran dengan stok atau riwayat tidak dapat dihapus", database.ErrConflict)
		}
		sizes, err := siblingSizes(ctx, tx, motifID, variantID)
		if err != nil {
			return err
		}
		if len(sizes) == 0 {
			return fmt.Errorf("%w: motif harus memiliki minimal satu ukuran", database.ErrConflict)
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM variants WHERE id = ?", variantID)
		return err
	})
}
