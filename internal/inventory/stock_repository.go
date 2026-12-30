package inventory

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

const stockHistoryPageSize = 30

type StockChangeReceipt struct {
	VariantID      int    `json:"variant_id"`
	Size           string `json:"size"`
	MovementID     int    `json:"movement_id"`
	PhysicalBefore int    `json:"physical_before"`
	PhysicalAfter  int    `json:"physical_after"`
	ReservedAfter  int    `json:"reserved_after"`
}

type StockResult struct {
	Updated  int                  `json:"updated"`
	Receipts []StockChangeReceipt `json:"receipts,omitempty"`
}

type StockHistory struct {
	Movements  []StockMovement `json:"movements"`
	NextBefore int             `json:"next_before,omitempty"`
}

func validateStockRequest(request StockRequest) error {
	switch request.Reason {
	case "barang_masuk", "koreksi", "rusak", "retur_supplier":
	default:
		return httpapi.InputError("Pilih alasan perubahan stok.")
	}
	if len(request.Changes) == 0 || len(request.Changes) > 500 {
		return httpapi.InputError("Pilih antara 1 dan 500 perubahan stok.")
	}
	seen := make(map[int]bool, len(request.Changes))
	for _, change := range request.Changes {
		if change.VariantID < 1 || seen[change.VariantID] {
			return httpapi.InputError("Ukuran stok tidak valid atau duplikat.")
		}
		seen[change.VariantID] = true
		if change.Quantity == nil || *change.Quantity < 0 || *change.Quantity > MaxValue {
			return httpapi.InputError("Stok fisik harus berupa bilangan bulat nonnegatif.")
		}
		if change.ExpectedReserved != nil && (*change.ExpectedReserved < 0 || *change.ExpectedReserved > MaxValue) {
			return httpapi.InputError("Jumlah Keep awal tidak valid.")
		}
		if request.Reason == "barang_masuk" && *change.Quantity == 0 {
			return httpapi.InputError("Jumlah barang masuk harus lebih dari nol.")
		}
		if request.Reason != "barang_masuk" && (change.Expected == nil || *change.Expected < 0) {
			return httpapi.InputError("Muat stok awal sebelum menyimpan koreksi.")
		}
	}
	return nil
}

func (r *ProductRepository) AdjustStock(ctx context.Context, productID int, request StockRequest, op database.Operation) (StockResult, error) {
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
			ids := make([]int, 0, len(request.Changes))
			for _, change := range request.Changes {
				ids = append(ids, change.VariantID)
			}
			return requireReplayTargets(ctx, tx, "variants", ids)
		}
		if _, err := activeProductPrice(ctx, tx, productID); err != nil {
			return err
		}
		for _, change := range request.Changes {
			receipt, updated, err := applyStockChange(ctx, tx, productID, request.Reason, change)
			if err != nil {
				return err
			}
			if updated {
				result.Updated++
				result.Receipts = append(result.Receipts, receipt)
			}
		}
		return op.Save(ctx, tx, result)
	})
	return result, err
}

func applyStockChange(ctx context.Context, tx *sql.Tx, productID int, reason string, change StockChange) (StockChangeReceipt, bool, error) {
	before := Variant{ID: change.VariantID}
	err := tx.QueryRowContext(ctx, `SELECT v.size, v.stock, v.reserved FROM variants v
		JOIN motifs m ON m.id = v.motif_id WHERE v.id = ? AND m.product_id = ? AND m.archived_at IS NULL`,
		change.VariantID, productID).Scan(&before.Size, &before.Stock, &before.Reserved)
	if errors.Is(err, sql.ErrNoRows) && change.ExpectedSize != "" {
		return StockChangeReceipt{}, false, fmt.Errorf("%w: ukuran tidak lagi tersedia", database.ErrConflict)
	}
	if err != nil {
		return StockChangeReceipt{}, false, err
	}
	if change.ExpectedSize != "" && change.ExpectedSize != before.Size {
		return StockChangeReceipt{}, false, fmt.Errorf("%w: periksa kembali ukuran", database.ErrConflict)
	}
	// Koreksi menetapkan jumlah fisik akhir. Restock mengirim selisih saja.
	if change.Expected != nil && *change.Expected != before.Stock {
		return StockChangeReceipt{}, false, fmt.Errorf("%w: muat ulang stok fisik", database.ErrConflict)
	}
	if change.ExpectedReserved != nil && *change.ExpectedReserved != before.Reserved {
		return StockChangeReceipt{}, false, fmt.Errorf("%w: jumlah Keep berubah, muat ulang stok", database.ErrConflict)
	}
	after := *change.Quantity
	if reason == "barang_masuk" {
		if *change.Quantity > MaxValue-before.Stock {
			return StockChangeReceipt{}, false, httpapi.InputError("Stok fisik melebihi batas.")
		}
		after += before.Stock
	}
	if after < before.Reserved {
		return StockChangeReceipt{}, false, fmt.Errorf("%w: stok fisik ukuran %s di bawah Keep", database.ErrConflict, before.Size)
	}
	if (reason == "rusak" || reason == "retur_supplier") && after > before.Stock {
		return StockChangeReceipt{}, false, httpapi.InputError("Barang rusak dan retur supplier hanya untuk pengurangan stok.")
	}
	if after == before.Stock {
		return StockChangeReceipt{}, false, nil
	}
	_, err = tx.ExecContext(ctx, "UPDATE variants SET stock = ? WHERE id = ?", after, before.ID)
	if err != nil {
		return StockChangeReceipt{}, false, fmt.Errorf("update variant stock: %w", err)
	}
	movementID, err := insertMovementID(ctx, tx, before, after, reason)
	if err != nil {
		return StockChangeReceipt{}, false, err
	}
	return StockChangeReceipt{
		VariantID:      before.ID,
		Size:           before.Size,
		MovementID:     movementID,
		PhysicalBefore: before.Stock,
		PhysicalAfter:  after,
		ReservedAfter:  before.Reserved,
	}, true, nil
}

func insertMovement(ctx context.Context, tx *sql.Tx, before Variant, after int, reason string) error {
	_, err := insertMovementID(ctx, tx, before, after, reason)
	return err
}

func insertMovementID(ctx context.Context, tx *sql.Tx, before Variant, after int, reason string) (int, error) {
	var id int
	err := tx.QueryRowContext(ctx, `INSERT INTO stock_movements
		(variant_id, size, reason, physical_before, physical_after, reserved_before, reserved_after)
		VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, before.ID, before.Size, reason, before.Stock, after, before.Reserved, before.Reserved).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("insert stock movement: %w", err)
	}
	return id, nil
}

func (r *ProductRepository) StockHistory(ctx context.Context, productID, motifID, before int, filterType ...string) (StockHistory, error) {
	var exists int
	if err := r.db.QueryRowContext(ctx, "SELECT id FROM motifs WHERE id = ? AND product_id = ?", motifID, productID).Scan(&exists); err != nil {
		return StockHistory{}, err
	}
	query := `SELECT s.id, s.variant_id, s.size, s.reason, s.physical_before, s.physical_after,
		s.reserved_before, s.reserved_after, s.created_at, s.order_id
		FROM variants v JOIN stock_movements s ON s.variant_id = v.id WHERE v.motif_id = ?`
	args := []any{motifID}
	if len(filterType) > 0 {
		switch filterType[0] {
		case "masuk":
			query += " AND s.reason IN ('stok_awal', 'barang_masuk')"
		case "keep":
			query += " AND s.reason IN ('keep', 'batalkan_keep', 'kurangi_keep')"
		case "keluar":
			query += " AND s.reason IN ('serah_terima', 'rusak', 'retur_supplier')"
		case "koreksi":
			query += " AND s.reason IN ('koreksi', 'koreksi_serah_terima')"
		case "rusak":
			query += " AND s.reason = 'rusak'"
		}
	}
	if before > 0 {
		query += " AND s.id < ?"
		args = append(args, before)
	}
	query += " ORDER BY s.id DESC LIMIT ?"
	args = append(args, stockHistoryPageSize+1)
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return StockHistory{}, fmt.Errorf("query stock history: %w", err)
	}
	defer rows.Close()
	history := StockHistory{Movements: []StockMovement{}}
	for rows.Next() {
		var entry StockMovement
		err := rows.Scan(&entry.ID, &entry.VariantID, &entry.Size, &entry.Reason, &entry.PhysicalBefore,
			&entry.PhysicalAfter, &entry.ReservedBefore, &entry.ReservedAfter, &entry.CreatedAt, &entry.OrderID)
		if err != nil {
			return StockHistory{}, fmt.Errorf("read stock history: %w", err)
		}
		history.Movements = append(history.Movements, entry)
	}
	if err := rows.Err(); err != nil {
		return StockHistory{}, err
	}
	if len(history.Movements) > stockHistoryPageSize {
		history.Movements = history.Movements[:stockHistoryPageSize]
		history.NextBefore = history.Movements[stockHistoryPageSize-1].ID
	}
	return history, nil
}
