// Package reportlog mencatat keadaan barang yang relevan bagi Rekap Harian
// sebagai log append-only. Paket ini hanya membaca tabel existing; tidak
// menyentuh pembayaran, stok, atau settlement, dan tidak mengimpor paket
// orders/synergy agar tidak ada siklus impor.
package reportlog

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// Now adalah jam yang dipakai untuk effective_at. Tes boleh menggantinya
// sebelum ada akses konkuren. Nilainya selalu dibaca DI DALAM transaksi.
var Now = time.Now

const (
	SourceOwn     = "own"
	SourceSynergy = "synergy"
)

type DBTX interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type rowRef struct {
	source string
	id     int
}

type beforeInfo struct {
	key      int64
	eligible bool
}

type itemRow struct {
	source    string
	id        int
	key       sql.NullInt64
	storeID   sql.NullInt64
	storeName string
	name      string
	qty       int
	share     sql.NullInt64
	deduction sql.NullInt64
	active    bool
	returned  bool
	eligible  bool
	legacy    bool
}

// Tracker menangkap eligibility SEBELUM mutasi agar barang yang sudah
// eligible sebelum fitur ada (legacy) tidak pernah dihitung diam-diam.
type Tracker struct {
	orderID int
	before  map[rowRef]beforeInfo
}

// Begin dipanggil di dalam transaksi mutasi, sebelum perubahan apa pun.
func Begin(ctx context.Context, tx DBTX, orderID int) (*Tracker, error) {
	rows, err := loadRows(ctx, tx, orderID)
	if err != nil {
		return nil, err
	}
	t := &Tracker{orderID: orderID, before: map[rowRef]beforeInfo{}}
	for _, r := range rows {
		t.before[rowRef{r.source, r.id}] = beforeInfo{key: r.key.Int64, eligible: r.eligible}
	}
	return t, nil
}

type lastEvent struct {
	key       int64
	source    string
	itemID    int
	storeID   sql.NullInt64
	storeName string
	itemName  string
	qty       int
	share     sql.NullInt64
	deduction sql.NullInt64
}

// Commit dipanggil setelah seluruh mutasi (termasuk orders.subtotal dan
// ledger pembayaran) selesai di transaksi yang sama. Galat apa pun wajib
// membatalkan transaksi bisnis pemanggil.
func (t *Tracker) Commit(ctx context.Context, tx DBTX) error {
	_, err := syncOrder(ctx, tx, t.orderID, t.before, false, "")
	return err
}

// ReverseMistakenOwnEligibility mengoreksi barang yang sempat masuk rekap
// karena pembayaran dan serah terima salah input. Panggil hanya dari aksi
// koreksi eksplisit yang sudah memastikan pembayaran direfund penuh.
// Kunci lama ditutup dengan event nol, bukan dihapus atau dipakai ulang;
// pembayaran yang nyata nanti menciptakan lifecycle baru. Rekap terkunci
// tetap immutable, koreksi efektif pada waktu transaksi sebenarnya.
func ReverseMistakenOwnEligibility(ctx context.Context, tx DBTX, orderID int, reason string) error {
	rows, err := loadRows(ctx, tx, orderID)
	if err != nil {
		return err
	}
	at, err := effectiveTime(ctx, tx)
	if err != nil {
		return err
	}
	for _, r := range rows {
		if r.source != SourceOwn || r.eligible {
			return fmt.Errorf("reversal requires unpaid own stock")
		}
		if !r.key.Valid {
			continue
		}
		last, err := latestEvent(ctx, tx, r.key.Int64)
		if err != nil {
			return err
		}
		if last == nil || last.source != SourceOwn || last.itemID != r.id || last.qty != r.qty {
			return fmt.Errorf("report evidence inconsistent for corrected order")
		}
		if err := insertEvent(ctx, tx, r.key.Int64, orderID, r, 0, "reconcile", "Salah input serah terima: "+reason, at); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE order_items SET report_key=NULL WHERE id=? AND order_id=? AND report_key=?", r.id, orderID, r.key.Int64); err != nil {
			return err
		}
	}
	return nil
}

// Reconcile adalah prosedur eksplisit untuk drift yang terdeteksi: keadaan
// sekarang dicatat dengan cause 'reconcile' pada waktu NYATA rekonsiliasi.
// Tidak pernah mengarang waktu historis.
func Reconcile(ctx context.Context, tx DBTX, orderID int, note string) (int, error) {
	return syncOrder(ctx, tx, orderID, nil, true, note)
}

func syncOrder(ctx context.Context, tx DBTX, orderID int, before map[rowRef]beforeInfo, reconcile bool, note string) (int, error) {
	rows, err := loadRows(ctx, tx, orderID)
	if err != nil {
		return 0, err
	}
	at, err := effectiveTime(ctx, tx)
	if err != nil {
		return 0, err
	}
	changed := 0
	seen := map[int64]bool{}
	for _, r := range rows {
		var last *lastEvent
		if r.key.Valid {
			seen[r.key.Int64] = true
			last, err = latestEvent(ctx, tx, r.key.Int64)
			if err != nil {
				return changed, err
			}
		}
		if last == nil {
			if r.legacy || !r.eligible {
				continue
			}
			if !reconcile {
				b, existed := before[rowRef{r.source, r.id}]
				if existed && b.key == r.key.Int64 && b.eligible {
					continue // sudah eligible sebelum mutasi tanpa event: bukan transisi
				}
			}
			key, err := ensureKey(ctx, tx, r, at)
			if err != nil {
				return changed, err
			}
			seen[key] = true
			cause := "eligible"
			if reconcile {
				cause = "reconcile"
			}
			if err := insertEvent(ctx, tx, key, orderID, r, r.qty, cause, note, at); err != nil {
				return changed, err
			}
			changed++
			continue
		}
		if last.qty == 0 {
			continue // terminal: tidak ada transisi lifecycle yang mengaktifkan kembali
		}
		want := 0
		if r.active {
			want = r.qty
		}
		if want == last.qty && r.share == last.share && r.deduction == last.deduction {
			continue
		}
		cause := "deduction"
		switch {
		case want == 0 && r.returned:
			cause = "return"
		case want == 0:
			cause = "cancel"
		case want != last.qty:
			cause = "qty"
		case r.share != last.share:
			cause = "price"
		}
		if reconcile {
			cause = "reconcile"
		}
		if err := insertEvent(ctx, tx, last.key, orderID, r, want, cause, note, at); err != nil {
			return changed, err
		}
		changed++
	}
	// Baris yang sudah terhitung tetapi hilang dari tabel (reduceOrderItem
	// menghapus baris saat kuantitas habis) dicatat keluar dengan nama lama.
	gone, err := openEventsForOrder(ctx, tx, orderID)
	if err != nil {
		return changed, err
	}
	for _, g := range gone {
		if seen[g.key] {
			continue
		}
		cause := "delete"
		if reconcile {
			cause = "reconcile"
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO report_item_events(item_key,order_id,source,item_id,
			store_id,store_name,item_name,qty,share_price,deduction_per_pcs,cause,note,effective_at)
			VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?)`, g.key, orderID, g.source, g.itemID, g.storeID,
			g.storeName, g.itemName, g.share, g.deduction, cause, note, at); err != nil {
			return changed, err
		}
		changed++
	}
	return changed, nil
}

func loadRows(ctx context.Context, tx DBTX, orderID int) ([]itemRow, error) {
	var status string
	var subtotal, shipping, paid, refunded int64
	err := tx.QueryRowContext(ctx, `SELECT status,subtotal,shipping_fee,
		COALESCE((SELECT SUM(amount) FROM order_payments WHERE order_id=? AND kind='payment'),0),
		COALESCE((SELECT SUM(amount) FROM order_payments WHERE order_id=? AND kind='refund'),0)
		FROM orders WHERE id=?`, orderID, orderID, orderID).Scan(&status, &subtotal, &shipping, &paid, &refunded)
	if err != nil {
		return nil, err
	}
	total := subtotal + shipping
	orderPaid := status != "cancelled" && total > 0 && paid-refunded >= total
	var out []itemRow

	own, err := tx.QueryContext(ctx, `SELECT id,report_key,model_name,motif_name,quantity,report_legacy
		FROM order_items WHERE order_id=? ORDER BY id`, orderID)
	if err != nil {
		return nil, err
	}
	for own.Next() {
		r := itemRow{source: SourceOwn}
		var model, motif string
		if err := own.Scan(&r.id, &r.key, &model, &motif, &r.qty, &r.legacy); err != nil {
			own.Close()
			return nil, err
		}
		r.name = strings.TrimSpace(model + " " + motif)
		r.active = status != "cancelled"
		r.eligible = orderPaid
		out = append(out, r)
	}
	if err := own.Err(); err != nil {
		own.Close()
		return nil, err
	}
	own.Close()

	syn, err := tx.QueryContext(ctx, `SELECT id,report_key,store_id,store_name,item_name,variant_label,
		quantity,share_price,deduction_per_pcs,fulfillment_status,picked_at,report_legacy
		FROM synergy_items WHERE order_id=? ORDER BY id`, orderID)
	if err != nil {
		return nil, err
	}
	defer syn.Close()
	for syn.Next() {
		r := itemRow{source: SourceSynergy}
		var name, variant, fulfillment string
		var picked sql.NullInt64
		if err := syn.Scan(&r.id, &r.key, &r.storeID, &r.storeName, &name, &variant, &r.qty,
			&r.share, &r.deduction, &fulfillment, &picked, &r.legacy); err != nil {
			return nil, err
		}
		r.name = strings.TrimSpace(name + " " + variant)
		r.returned = fulfillment == "returned"
		r.active = fulfillment != "cancelled" && fulfillment != "returned" && status != "cancelled"
		taken := picked.Valid && (fulfillment == "picked_up" || fulfillment == "delivered" || fulfillment == "return_pending")
		r.eligible = orderPaid && taken && r.share.Valid
		out = append(out, r)
	}
	return out, syn.Err()
}

// effectiveTime: jam dibaca di dalam transaksi tulis (txlock immediate) dan
// tidak pernah mundur dari event terakhir maupun penguncian terakhir, sehingga
// urutan commit = urutan waktu walau jam sistem mundur atau ada tabrakan detik.
func effectiveTime(ctx context.Context, tx DBTX) (int64, error) {
	var floor int64
	if err := tx.QueryRowContext(ctx, `SELECT MAX(
		COALESCE((SELECT MAX(effective_at) FROM report_item_events),0),
		COALESCE((SELECT MAX(finalized_at) FROM daily_reports),0),
		COALESCE((SELECT MAX(window_end) FROM daily_reports),0))`).Scan(&floor); err != nil {
		return 0, err
	}
	now := Now().Unix()
	if now < floor {
		now = floor
	}
	return now, nil
}

// EffectiveTime dipakai penguncian agar finalized_at mengikuti aturan yang sama.
func EffectiveTime(ctx context.Context, tx DBTX) (int64, error) { return effectiveTime(ctx, tx) }

func ensureKey(ctx context.Context, tx DBTX, r itemRow, at int64) (int64, error) {
	if r.key.Valid {
		return r.key.Int64, nil
	}
	res, err := tx.ExecContext(ctx, "INSERT INTO report_item_keys(source,created_at) VALUES(?,?)", r.source, at)
	if err != nil {
		return 0, err
	}
	key, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	table := "order_items"
	if r.source == SourceSynergy {
		table = "synergy_items"
	}
	if _, err := tx.ExecContext(ctx, "UPDATE "+table+" SET report_key=? WHERE id=?", key, r.id); err != nil {
		return 0, err
	}
	return key, nil
}

func insertEvent(ctx context.Context, tx DBTX, key int64, orderID int, r itemRow, qty int, cause, note string, at int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO report_item_events(item_key,order_id,source,item_id,store_id,
		store_name,item_name,qty,share_price,deduction_per_pcs,cause,note,effective_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, key, orderID, r.source, r.id, r.storeID, r.storeName, r.name,
		qty, r.share, r.deduction, cause, note, at)
	return err
}

func latestEvent(ctx context.Context, tx DBTX, key int64) (*lastEvent, error) {
	var e lastEvent
	err := tx.QueryRowContext(ctx, `SELECT item_key,source,item_id,store_id,store_name,item_name,qty,
		share_price,deduction_per_pcs FROM report_item_events WHERE item_key=? ORDER BY id DESC LIMIT 1`, key).
		Scan(&e.key, &e.source, &e.itemID, &e.storeID, &e.storeName, &e.itemName, &e.qty, &e.share, &e.deduction)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}

func openEventsForOrder(ctx context.Context, tx DBTX, orderID int) ([]lastEvent, error) {
	rows, err := tx.QueryContext(ctx, `SELECT e.item_key,e.source,e.item_id,e.store_id,e.store_name,e.item_name,
		e.qty,e.share_price,e.deduction_per_pcs FROM report_item_events e
		WHERE e.order_id=? AND e.qty>0
		  AND e.id=(SELECT MAX(x.id) FROM report_item_events x WHERE x.item_key=e.item_key)`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []lastEvent
	for rows.Next() {
		var e lastEvent
		if err := rows.Scan(&e.key, &e.source, &e.itemID, &e.storeID, &e.storeName, &e.itemName, &e.qty, &e.share, &e.deduction); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
