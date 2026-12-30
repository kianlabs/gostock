package orders

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/reportlog"
)

// undoMistakenHandover membalik serah terima yang salah dicatat, bukan retur.
// Scope sengaja sempit: stok sendiri, pembayaran sudah direfund penuh, dan
// tidak ada mutasi stok baru setelah serah terima. Ledger kas tidak diubah.
// Repository.Change mencatat event, revisi, idempotensi dan rekap secara atomik.
func (order *Order) undoMistakenHandover(ctx context.Context, tx *sql.Tx, action OrderAction) (string, error) {
	reason := strings.TrimSpace(action.Reason)
	if reason == "" || utf8.RuneCountInString(reason) > 300 {
		return "", httpapi.InputError("Alasan koreksi wajib diisi, maksimal 300 karakter.")
	}
	if !order.isFullyRefundedClosed() || order.Status != "completed" || order.CompensationAmount != 0 || order.AmountPaid != order.totalAmount() {
		return "", orderConflict("Koreksi hanya untuk pesanan selesai dengan pembayaran penuh yang sudah dikembalikan seluruhnya.")
	}
	if err := checkOrderTotal(action.ConfirmedTotal, order.totalAmount(), true); err != nil {
		return "", err
	}
	var archived bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM order_items i
		JOIN variants v ON v.id=i.variant_id JOIN motifs m ON m.id=v.motif_id
		JOIN products p ON p.id=m.product_id WHERE i.order_id=? AND (m.archived_at IS NOT NULL OR p.archived_at IS NOT NULL))`, order.ID).Scan(&archived); err != nil {
		return "", err
	}
	if archived {
		return "", orderConflict("Model atau motif sudah diarsipkan. Tinjau katalog sebelum koreksi.")
	}
	var hasSynergy bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM synergy_items WHERE order_id=?)", order.ID).Scan(&hasSynergy); err != nil {
		return "", err
	}
	if hasSynergy {
		return "", orderConflict("Koreksi ini hanya mendukung pesanan stok sendiri tanpa Sinergi.")
	}
	rows, err := tx.QueryContext(ctx, `SELECT v.id,v.size,v.stock,v.reserved,SUM(i.quantity),SUM(i.prepared_quantity)
        FROM order_items i JOIN variants v ON v.id=i.variant_id
        WHERE i.order_id=? GROUP BY v.id ORDER BY v.id`, order.ID)
	if err != nil {
		return "", err
	}
	type entry struct {
		before        inventory.Variant
		qty, prepared int
	}
	var entries []entry
	for rows.Next() {
		var e entry
		if err := rows.Scan(&e.before.ID, &e.before.Size, &e.before.Stock, &e.before.Reserved, &e.qty, &e.prepared); err != nil {
			rows.Close()
			return "", err
		}
		entries = append(entries, e)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return "", err
	}
	if len(entries) == 0 {
		return "", orderConflict("Tidak ada barang yang bisa dikoreksi.")
	}
	// Bukti serah terima harus merupakan mutasi terakhir setiap varian.
	// Jangan menebak stok jika varian sudah dihitung ulang setelah serah terima.
	for _, e := range entries {
		if e.qty <= 0 || e.qty != e.prepared || e.qty > inventory.MaxValue-e.before.Stock {
			return "", orderConflict("Jumlah atau kesiapan barang tidak memungkinkan koreksi otomatis.")
		}
		var movementOrder sql.NullInt64
		var movementReason, movementSize string
		var physicalBefore, physicalAfter, reservedBefore, reservedAfter int
		err := tx.QueryRowContext(ctx, `SELECT order_id,reason,size,physical_before,physical_after,reserved_before,reserved_after
            FROM stock_movements WHERE variant_id=? ORDER BY id DESC LIMIT 1`, e.before.ID).
			Scan(&movementOrder, &movementReason, &movementSize, &physicalBefore, &physicalAfter, &reservedBefore, &reservedAfter)
		if errors.Is(err, sql.ErrNoRows) {
			return "", orderConflict("Bukti mutasi serah terima tidak ditemukan.")
		}
		if err != nil {
			return "", err
		}
		if !movementOrder.Valid || movementOrder.Int64 != int64(order.ID) || movementReason != "serah_terima" ||
			movementSize != e.before.Size || physicalBefore-physicalAfter != e.qty || reservedBefore-reservedAfter != e.qty ||
			physicalAfter != e.before.Stock || reservedAfter != e.before.Reserved {
			return "", orderConflict("Stok sudah berubah setelah serah terima. Jangan koreksi otomatis; tinjau histori stok dahulu.")
		}
	}
	for _, e := range entries {
		if err := writeOrderStock(ctx, tx, order.ID, e.before, e.before.Size, e.before.Stock+e.qty, e.before.Reserved+e.qty, "koreksi_serah_terima"); err != nil {
			return "", err
		}
	}
	// Pembayaran yang tidak nyata juga tidak boleh tetap dihitung sebagai barang
	// lunas di rekap. Tutup lifecycle lama tanpa mengubah snapshot terkunci.
	if err := reportlog.ReverseMistakenOwnEligibility(ctx, tx, order.ID, reason); err != nil {
		return "", err
	}
	order.Status = "prepared"
	return reason, nil
}
