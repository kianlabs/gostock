package inventory

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"slices"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type undoProductRequest struct {
	Name     string `json:"name"`
	Price    int    `json:"price"`
	ImageURL string `json:"image_url"`
}

type undoVariantSnapshot struct {
	ID    int    `json:"id"`
	Size  string `json:"size"`
	Price int    `json:"price"`
	Stock int    `json:"stock"`
}

type undoMotifSnapshot struct {
	ID       int                   `json:"id"`
	Name     string                `json:"name"`
	ImageURL string                `json:"image_url"`
	Variants []undoVariantSnapshot `json:"variants"`
}

type undoMotifsRequest struct {
	Motifs []undoMotifSnapshot `json:"motifs"`
}

type undoStockRequest struct {
	Changes []StockChangeReceipt `json:"changes"`
}

func (h inventoryHTTP) undoProduct(c *gin.Context) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	var req undoProductRequest
	if err := httpapi.ReadJSON(c, &req); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if req.Name == "" || req.Price <= 0 {
		httpapi.WriteError(c, httpapi.InputError("Data pembatalan model tidak lengkap."))
		return
	}
	op, err := requestOperation(c, fmt.Sprintf("undo-product:%d", productID), req, nil)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	sendInventoryNoContent(c, h.repo.UndoProduct(c.Request.Context(), productID, req, op))
}

// UndoProduct membatalkan model baru yang belum memiliki motif, perubahan nama/harga, atau pesanan.
func (r *ProductRepository) UndoProduct(ctx context.Context, productID int, req undoProductRequest, op database.Operation) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var receipt struct{}
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		var name string
		var price int
		var photoID sql.NullString
		err = tx.QueryRowContext(ctx, "SELECT name, price, photo_id FROM products WHERE id=? AND archived_at IS NULL", productID).
			Scan(&name, &price, &photoID)
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("%w: model sudah dihapus atau diarsipkan", database.ErrConflict)
		}
		if err != nil {
			return err
		}
		if name != req.Name || price != req.Price || thumbnailURL(photoID) != req.ImageURL {
			return fmt.Errorf("%w: model sudah diubah, tidak dapat dibatalkan otomatis", database.ErrConflict)
		}
		var motifCount int
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM motifs WHERE product_id=?", productID).Scan(&motifCount); err != nil {
			return err
		}
		if motifCount != 0 {
			return fmt.Errorf("%w: model sudah memiliki motif, gunakan Kelola produk untuk menghapus", database.ErrConflict)
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM product_motif_sequences WHERE product_id=?", productID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM products WHERE id=?", productID); err != nil {
			return err
		}
		if err := rememberDeletedID(ctx, tx, "products", productID); err != nil {
			return err
		}
		if err := deleteUnusedPhoto(ctx, tx, photoID); err != nil {
			return err
		}
		return op.Save(ctx, tx, receipt)
	})
}

func (h inventoryHTTP) undoMotifs(c *gin.Context) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	var req undoMotifsRequest
	if err := httpapi.ReadJSON(c, &req); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if len(req.Motifs) == 0 || len(req.Motifs) > maxMotifsPerBatch {
		httpapi.WriteError(c, httpapi.InputError("Pilih antara 1 dan 24 motif untuk dibatalkan."))
		return
	}
	seen := make(map[int]bool, len(req.Motifs))
	for _, motif := range req.Motifs {
		if motif.ID < 1 || seen[motif.ID] || motif.Name == "" || len(motif.Variants) == 0 {
			httpapi.WriteError(c, httpapi.InputError("Data pembatalan motif tidak valid."))
			return
		}
		seen[motif.ID] = true
	}
	op, err := requestOperation(c, fmt.Sprintf("undo-motifs:%d", productID), req, nil)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	sendInventoryNoContent(c, h.repo.UndoMotifs(c.Request.Context(), productID, req.Motifs, op))
}

// UndoMotifs membatalkan satu atau banyak motif baru secara atomik (all-or-nothing).
// Menolak 409 jika salah satu motif sudah diubah, dipakai pesanan/Keep, atau memiliki
// mutasi stok lanjutan (termasuk perubahan stok yang kembali ke jumlah semula / ABA).
func (r *ProductRepository) UndoMotifs(ctx context.Context, productID int, motifs []undoMotifSnapshot, op database.Operation) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var receipt struct{}
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		defaultPrice, err := activeProductPrice(ctx, tx, productID)
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("%w: model tidak aktif atau sudah dihapus", database.ErrConflict)
		}
		if err != nil {
			return err
		}

		// Fase validasi penuh sebelum mutasi agar benar-benar all-or-nothing.
		for _, expected := range motifs {
			if err := verifyUndoableMotif(ctx, tx, productID, defaultPrice, expected); err != nil {
				return err
			}
		}

		var photos []sql.NullString
		newestMotif := 0
		for _, expected := range motifs {
			target := deletionTarget{product: productID, motif: expected.ID}
			where, args := target.variantFilter()
			variantsSub := "(SELECT v.id FROM variants v JOIN motifs m ON m.id=v.motif_id WHERE " + where + ")"
			if _, err := tx.ExecContext(ctx, `UPDATE variant_id_sequence SET last_id=MAX(last_id,
				COALESCE((SELECT MAX(id) FROM variants WHERE id IN `+variantsSub+`),0)) WHERE singleton=1`, args...); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM stock_movements WHERE order_id IS NULL AND variant_id IN "+variantsSub, args...); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM variants WHERE id IN "+variantsSub, args...); err != nil {
				return err
			}
			var photo sql.NullString
			if err := tx.QueryRowContext(ctx, "DELETE FROM motifs WHERE product_id=? AND id=? RETURNING photo_id",
				productID, expected.ID).Scan(&photo); err != nil {
				return err
			}
			newestMotif = max(newestMotif, expected.ID)
			if photo.Valid {
				photos = append(photos, photo)
			}
		}
		if newestMotif != 0 {
			if err := rememberDeletedID(ctx, tx, "motifs", newestMotif); err != nil {
				return err
			}
		}
		for _, photo := range photos {
			if err := deleteUnusedPhoto(ctx, tx, photo); err != nil {
				return err
			}
		}
		return op.Save(ctx, tx, receipt)
	})
}

func verifyUndoableMotif(ctx context.Context, tx *sql.Tx, productID, defaultPrice int, expected undoMotifSnapshot) error {
	var currentName, currentImage string
	err := tx.QueryRowContext(ctx, `SELECT name, COALESCE('/api/photos/' || photo_id, image_url)
		FROM motifs WHERE product_id=? AND id=? AND archived_at IS NULL`, productID, expected.ID).
		Scan(&currentName, &currentImage)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("%w: motif sudah diubah atau dihapus", database.ErrConflict)
	}
	if err != nil {
		return err
	}
	if currentName != expected.Name || currentImage != expected.ImageURL {
		return fmt.Errorf("%w: nama atau foto motif sudah diubah, tidak dapat dibatalkan otomatis", database.ErrConflict)
	}

	rows, err := tx.QueryContext(ctx, `SELECT v.id, v.size,
			CASE WHEN v.uses_default_price THEN ? ELSE v.price END,
			v.stock, v.reserved,
			EXISTS(SELECT 1 FROM order_items i WHERE i.variant_id=v.id) OR
			EXISTS(SELECT 1 FROM stock_movements s WHERE s.variant_id=v.id AND s.order_id IS NOT NULL),
			(SELECT COUNT(*) FROM stock_movements s WHERE s.variant_id=v.id),
			(SELECT COUNT(*) FROM stock_movements s WHERE s.variant_id=v.id AND s.reason='stok_awal' AND s.physical_before=0 AND s.physical_after=v.stock AND s.order_id IS NULL)
		FROM variants v WHERE v.motif_id=? ORDER BY v.id`, defaultPrice, expected.ID)
	if err != nil {
		return err
	}
	defer rows.Close()

	var current []undoVariantSnapshot
	for rows.Next() {
		var snap undoVariantSnapshot
		var reserved, totalMoves, initialMoves int
		var ordered bool
		if err := rows.Scan(&snap.ID, &snap.Size, &snap.Price, &snap.Stock, &reserved, &ordered, &totalMoves, &initialMoves); err != nil {
			return err
		}
		if reserved != 0 || ordered {
			return fmt.Errorf("%w: motif sudah memiliki Keep atau riwayat pesanan, tidak dapat dibatalkan", database.ErrConflict)
		}
		// Lindungi terhadap ABA (mis. stok 5 -> 3 -> 5): hanya boleh ada tepat 1 mutasi stok_awal (atau 0 bila stok awal 0).
		if (snap.Stock == 0 && totalMoves != 0) || (snap.Stock > 0 && (totalMoves != 1 || initialMoves != 1)) {
			return fmt.Errorf("%w: stok motif sudah memiliki perubahan lanjutan, tidak dapat dibatalkan otomatis", database.ErrConflict)
		}
		current = append(current, snap)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	want := slices.Clone(expected.Variants)
	slices.SortFunc(want, func(a, b undoVariantSnapshot) int { return cmp.Compare(a.ID, b.ID) })
	if !slices.Equal(want, current) {
		return fmt.Errorf("%w: ukuran, harga, atau stok motif sudah berubah", database.ErrConflict)
	}
	return nil
}

func (h inventoryHTTP) undoStock(c *gin.Context) {
	productID, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	var req undoStockRequest
	if err := httpapi.ReadJSON(c, &req); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if len(req.Changes) == 0 || len(req.Changes) > 500 {
		httpapi.WriteError(c, httpapi.InputError("Pilih antara 1 dan 500 perubahan stok untuk dibatalkan."))
		return
	}
	seen := make(map[int]bool, len(req.Changes))
	for _, item := range req.Changes {
		if item.VariantID < 1 || seen[item.VariantID] || item.MovementID < 1 || item.Size == "" ||
			item.PhysicalBefore < 0 || item.PhysicalAfter < 0 || item.ReservedAfter < 0 ||
			item.PhysicalBefore == item.PhysicalAfter {
			httpapi.WriteError(c, httpapi.InputError("Data pembatalan stok tidak valid."))
			return
		}
		seen[item.VariantID] = true
	}
	op, err := requestOperation(c, fmt.Sprintf("undo-stock:%d", productID), req, nil)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	result, err := h.repo.UndoStock(c.Request.Context(), productID, req.Changes, op)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

// UndoStock mengembalikan stok fisik dari mutasi stok terbaru secara atomik tanpa
// menghapus riwayat transaksi. Menolak 409 jika sudah ada mutasi lebih baru (ABA-safe)
// atau jika jumlah Keep/stok/ukuran tidak lagi cocok dengan snapshot mutasi asal.
func (r *ProductRepository) UndoStock(ctx context.Context, productID int, changes []StockChangeReceipt, op database.Operation) (StockResult, error) {
	var result StockResult
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &result)
		if err != nil {
			return err
		}
		if replayed {
			if err := requireReplayTargets(ctx, tx, "products", []int{productID}); err != nil {
				return err
			}
			ids := make([]int, 0, len(changes))
			for _, item := range changes {
				ids = append(ids, item.VariantID)
			}
			return requireReplayTargets(ctx, tx, "variants", ids)
		}
		if _, err := activeProductPrice(ctx, tx, productID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("%w: model tidak aktif atau sudah dihapus", database.ErrConflict)
			}
			return err
		}

		// Validasi semua varian terlebih dahulu sebelum menulis (all-or-nothing).
		type validated struct {
			before Variant
			target int
		}
		plan := make([]validated, 0, len(changes))
		for _, item := range changes {
			var curSize string
			var curStock, curReserved int
			err := tx.QueryRowContext(ctx, `SELECT v.size, v.stock, v.reserved FROM variants v
				JOIN motifs m ON m.id = v.motif_id
				WHERE v.id = ? AND m.product_id = ? AND m.archived_at IS NULL`,
				item.VariantID, productID).Scan(&curSize, &curStock, &curReserved)
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("%w: ukuran tidak lagi tersedia", database.ErrConflict)
			}
			if err != nil {
				return err
			}
			if curSize != item.Size || curStock != item.PhysicalAfter || curReserved != item.ReservedAfter {
				return fmt.Errorf("%w: stok atau Keep sudah berubah, tidak dapat dibatalkan otomatis", database.ErrConflict)
			}
			if item.PhysicalBefore < curReserved {
				return fmt.Errorf("%w: pembatalan membuat stok fisik ukuran %s di bawah Keep", database.ErrConflict, curSize)
			}

			var mvReason, mvSize string
			var mvBefore, mvAfter, mvResAfter int
			var mvOrderID sql.NullInt64
			err = tx.QueryRowContext(ctx, `SELECT reason, size, physical_before, physical_after, reserved_after, order_id
				FROM stock_movements WHERE id = ? AND variant_id = ?`, item.MovementID, item.VariantID).
				Scan(&mvReason, &mvSize, &mvBefore, &mvAfter, &mvResAfter, &mvOrderID)
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("%w: riwayat stok asal tidak ditemukan", database.ErrConflict)
			}
			if err != nil {
				return err
			}
			if mvOrderID.Valid || (mvReason != "barang_masuk" && mvReason != "koreksi" && mvReason != "rusak" && mvReason != "retur_supplier") {
				return fmt.Errorf("%w: mutasi pesanan atau stok awal tidak dapat dibatalkan lewat aksi ini", database.ErrConflict)
			}
			if mvSize != item.Size || mvBefore != item.PhysicalBefore || mvAfter != item.PhysicalAfter || mvResAfter != item.ReservedAfter {
				return fmt.Errorf("%w: snapshot mutasi stok tidak cocok", database.ErrConflict)
			}

			// ABA guard: pastikan tidak ada satu pun mutasi lebih baru untuk varian ini
			// (meski stok akhirnya kembali ke angka yang sama).
			var latestID int
			if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id), 0) FROM stock_movements WHERE variant_id = ?`, item.VariantID).Scan(&latestID); err != nil {
				return err
			}
			if latestID != item.MovementID {
				return fmt.Errorf("%w: sudah ada transaksi atau perubahan stok lebih baru pada ukuran %s", database.ErrConflict, curSize)
			}

			plan = append(plan, validated{
				before: Variant{ID: item.VariantID, Size: curSize, Stock: curStock, Reserved: curReserved},
				target: item.PhysicalBefore,
			})
		}

		for _, step := range plan {
			if _, err := tx.ExecContext(ctx, "UPDATE variants SET stock = ? WHERE id = ?", step.target, step.before.ID); err != nil {
				return fmt.Errorf("undo variant stock: %w", err)
			}
			// Jangan hapus riwayat transaksi valid: catat pembalikan sebagai koreksi auditable.
			movementID, err := insertMovementID(ctx, tx, step.before, step.target, "koreksi")
			if err != nil {
				return err
			}
			result.Updated++
			result.Receipts = append(result.Receipts, StockChangeReceipt{
				VariantID:      step.before.ID,
				Size:           step.before.Size,
				MovementID:     movementID,
				PhysicalBefore: step.before.Stock,
				PhysicalAfter:  step.target,
				ReservedAfter:  step.before.Reserved,
			})
		}
		return op.Save(ctx, tx, result)
	})
	return result, err
}
