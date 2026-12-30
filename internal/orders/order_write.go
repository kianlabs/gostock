package orders

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/reportlog"
)

func (r *Repository) Create(ctx context.Context, input OrderInput, op database.Operation, now time.Time) (OrderReceipt, error) {
	var receipt OrderReceipt
	committed := false
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			// Replay idempoten tidak mencatat peristiwa notifikasi lagi.
			return err
		}
		keep, fulfillment, err := orderSchedule(input, now)
		if err != nil {
			return err
		}
		method := input.PaymentMethod
		if !validPaymentMethod(method) {
			method = "transfer"
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO orders(customer_id,customer_name,customer_phone,owner,channel,
			delivery_address,shipping_fee,notes,status,payment_status,payment_method,keep_until,keep_initial_until,
			created_at,fulfillment_at,updated_at)
			SELECT id,name,phone,?,?,?, ?,?,'keep',?,?,?,?,?,?,? FROM customers WHERE id=? RETURNING id`,
			input.Owner, input.Channel, input.Address, input.ShippingFee, input.Notes, input.PaymentStatus, method,
			keep, keep, now.Unix(), fulfillment, now.Unix(), input.CustomerID).Scan(&receipt.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return httpapi.NotFoundError("Pelanggan tidak ditemukan.")
		}
		if err != nil {
			return fmt.Errorf("insert order: %w", err)
		}
		// Rekap Harian: tangkap eligibility sebelum barang dan pembayaran dicatat.
		reportTracker, err := reportlog.Begin(ctx, tx, receipt.ID)
		if err != nil {
			return fmt.Errorf("report log begin: %w", err)
		}
		var amount int64
		if len(input.Items) > 0 {
			amount, _, err = reserveOrderItems(ctx, tx, receipt.ID, input.Items, int64(input.ShippingFee), now)
			if err != nil {
				return err
			}
		}
		if len(input.SynergyItems) > 0 {
			if _, err := insertSynergyItems(ctx, tx, receipt.ID, input.SynergyItems, now); err != nil {
				return err
			}
			known, _, err := synergyKnownTotal(input.SynergyItems)
			if err != nil {
				return err
			}
			if known > maxOrderTotal-amount-int64(input.ShippingFee) {
				return httpapi.InputError("Total harga melebihi batas.")
			}
			amount += known
		}
		if err := checkOrderTotal(input.ConfirmedTotal, amount+int64(input.ShippingFee), input.PaymentStatus == "paid"); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE orders SET subtotal=? WHERE id=?", amount, receipt.ID); err != nil {
			return err
		}
		if err := addOrderEvent(ctx, tx, receipt.ID, "created", now); err != nil {
			return err
		}
		if input.PaymentStatus == "paid" {
			total := amount + int64(input.ShippingFee)
			entries, err := entriesOrCashShorthand(input.Payments, input.PaymentMethod, total)
			if err != nil {
				return err
			}
			sum, err := validatePaymentEntries(entries, false)
			if err != nil {
				return err
			}
			if sum != total {
				return orderConflict("Total pembayaran harus sama dengan total pesanan agar lunas.")
			}
			detail, derived, err := recordPaymentEntries(ctx, tx, receipt.ID, "payment", entries, "", now)
			if err != nil {
				return err
			}
			if derived != "mixed" {
				if _, err := tx.ExecContext(ctx, "UPDATE orders SET payment_method=? WHERE id=?", derived, receipt.ID); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO order_events(order_id,kind,detail,created_at) VALUES(?,?,?,?)",
				receipt.ID, "paid", detail, now.Unix()); err != nil {
				return err
			}
		}
		if err := reportTracker.Commit(ctx, tx); err != nil {
			return fmt.Errorf("report log commit: %w", err)
		}
		// Pesanan yang langsung lunas cukup notifikasi pesanan masuk;
		// peristiwa pembayaran hanya untuk pelunasan pesanan lama.
		if err := r.notifier.EnqueueTx(ctx, tx, notifications.Event{
			OrderID: int64(receipt.ID), Type: notifications.OrderCreated,
			Items: selectionDeltas(input.Items), SourceDeviceID: input.SourceDeviceID,
		}, now); err != nil {
			return err
		}
		if err := op.Save(ctx, tx, receipt); err != nil {
			return err
		}
		committed = true
		return nil
	})
	if err == nil && committed {
		r.notifier.Wake()
	}
	return receipt, err
}

func selectionDeltas(selections []OrderSelection) []notifications.ItemDelta {
	deltas := make([]notifications.ItemDelta, len(selections))
	for i, selection := range selections {
		deltas[i] = notifications.ItemDelta{VariantID: selection.VariantID, Quantity: selection.Quantity}
	}
	return deltas
}

// reserveOrderItems mencatat barang baru sebagai belum disiapkan dan
// mengembalikan rincian barang untuk histori pesanan.
func reserveOrderItems(ctx context.Context, tx *sql.Tx, orderID int, selections []OrderSelection, total int64, now time.Time) (int64, string, error) {
	subtotal := int64(0)
	var details []string
	for _, selection := range selections {
		var model, motif, legacy string
		var photo sql.NullString
		var price int64
		before := inventory.Variant{ID: selection.VariantID}
		err := tx.QueryRowContext(ctx, `SELECT p.name,m.name,v.size,CASE WHEN v.uses_default_price THEN p.price ELSE v.price END,
			v.stock,v.reserved,m.photo_id,m.image_url FROM variants v JOIN motifs m ON m.id=v.motif_id
			JOIN products p ON p.id=m.product_id WHERE v.id=? AND m.archived_at IS NULL AND p.archived_at IS NULL`, before.ID).
			Scan(&model, &motif, &before.Size, &price, &before.Stock, &before.Reserved, &photo, &legacy)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, "", orderConflict("Ukuran sudah tidak tersedia.")
		}
		if err != nil {
			return 0, "", err
		}
		if selection.ExpectedSize != "" && selection.ExpectedSize != before.Size {
			return 0, "", orderConflict("Ukuran berubah. Periksa kembali pilihan barang.")
		}
		if price <= 0 {
			return 0, "", httpapi.InputError("Harga jual barang harus lebih dari Rp0. Periksa harga di katalog.")
		}
		if selection.ExpectedUnitPrice != nil && *selection.ExpectedUnitPrice != price {
			return 0, "", orderConflict(fmt.Sprintf("Harga %s · %s · %s berubah. Periksa kembali harga pesanan.", model, motif, before.Size))
		}
		if selection.Quantity > before.Stock-before.Reserved {
			return 0, "", orderConflict(fmt.Sprintf("Stok Ready %s · %s · %s tinggal %d.", model, motif, before.Size, before.Stock-before.Reserved))
		}
		if price > (maxOrderTotal-total-subtotal)/int64(selection.Quantity) {
			return 0, "", httpapi.InputError("Total harga melebihi batas.")
		}
		subtotal += price * int64(selection.Quantity)
		_, err = tx.ExecContext(ctx, `INSERT INTO order_items(order_id,variant_id,model_name,motif_name,size,quantity,prepared_quantity,created_at,unit_price,photo_id,legacy_photo)
			VALUES(?,?,?,?,?,?,0,?,?,?,?)`, orderID, before.ID, model, motif, before.Size, selection.Quantity, now.Unix(), price, photo, legacy)
		if err != nil {
			return 0, "", fmt.Errorf("insert order item: %w", err)
		}
		if err := writeOrderStock(ctx, tx, orderID, before, before.Size, before.Stock, before.Reserved+selection.Quantity, "keep"); err != nil {
			return 0, "", err
		}
		details = append(details, fmt.Sprintf("%s · %s (%s) +%d pcs", model, motif, before.Size, selection.Quantity))
	}
	return subtotal, strings.Join(details, "; "), nil
}

func writeOrderStock(ctx context.Context, tx *sql.Tx, orderID int, before inventory.Variant, size string, physical, reserved int, reason string) error {
	if reserved < 0 || physical < reserved {
		return orderConflict("Reservasi tidak lagi sesuai dengan stok.")
	}
	var id int
	err := tx.QueryRowContext(ctx, `UPDATE variants SET stock=?, reserved=? WHERE id=? AND stock=? AND reserved=? RETURNING id`,
		physical, reserved, before.ID, before.Stock, before.Reserved).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return orderConflict("Stok berubah. Muat ulang pesanan.")
	}
	if err != nil {
		return fmt.Errorf("update order stock: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO stock_movements(variant_id,size,reason,physical_before,physical_after,reserved_before,reserved_after,order_id)
		VALUES(?,?,?,?,?,?,?,?)`, id, size, reason, before.Stock, physical, before.Reserved, reserved, orderID)
	return err
}

func addOrderEvent(ctx context.Context, tx *sql.Tx, id int, kind string, now time.Time) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO order_events(order_id,kind,created_at) VALUES(?,?,?)", id, kind, now.Unix())
	return err
}

// Change satu transaksi untuk semua aksi pesanan:
// pay: melunasi sisa tagihan persis, termasuk completed yang belum lunas.
// refund: sebagian/penuh append-only, stok tidak berubah.
// undo_handover: koreksi salah serah terima stok sendiri yang sudah direfund penuh.
// prepare: keep->prepared | complete: prepared+lunas->completed
// cancel: keep/prepared->cancelled, sisa dana wajib direfund atomik.
// add_items/edit_info: hanya keep/prepared, stok ikut disesuaikan.
// reduce_item: kelebihan bayar wajib direfund dalam transaksi yang sama.
// set_item_prepared: centang siap per barang, idempoten.
// extend_keep: geser jadwal satu hari WIB, hitung Pending dari batas awal.
// Status prepared hanya bila semua barang disiapkan penuh; barang lama
// yang sudah siap tidak ikut ter-reset oleh tambah/kurangi/ganti penerimaan.
// Semua aksi wajib expected_revision cocok; replay idempoten berhenti di awal.
func (r *Repository) Change(ctx context.Context, id int, action OrderAction, op database.Operation, now time.Time) (OrderReceipt, error) {
	var receipt OrderReceipt
	committed := false
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			// Replay idempoten tidak mencatat peristiwa notifikasi lagi.
			return err
		}
		order := Order{ID: id}
		err = tx.QueryRowContext(ctx, `SELECT customer_name,status,payment_status,payment_method,channel,delivery_address,notes,subtotal,shipping_fee,fulfillment_at,revision,
			keep_until,keep_initial_until,COALESCE(keep_extended_at,0),keep_extension_count,compensation_amount
			FROM orders WHERE id=?`, id).
			Scan(&order.CustomerName, &order.Status, &order.PaymentStatus, &order.PaymentMethod, &order.Channel, &order.Address, &order.Notes, &order.Subtotal, &order.ShippingFee, &order.FulfillmentAt, &order.Revision,
				&order.KeepUntil, &order.KeepInitialUntil, &order.KeepExtendedAt, &order.KeepExtensionCount, &order.CompensationAmount)
		if err != nil {
			return err
		}
		if action.ExpectedRevision != order.Revision {
			return orderConflict("Versi pesanan tidak sesuai. Tinjau pesanan terbaru sebelum melanjutkan.")
		}
		order.AmountPaid, order.AmountRefunded, err = ledgerTotals(ctx, tx, id)
		if err != nil {
			return err
		}
		order.TotalAmount = order.totalAmount()
		order.OutstandingAmount = order.outstanding()
		// Pesanan lama bisa sudah diserahkan sebelum pembayaran dicatat;
		// refund setelah serah terima tidak mengembalikan stok otomatis.
		if order.Status != "keep" && order.Status != "prepared" &&
			!(order.Status == "completed" && (action.Action == "pay" || action.Action == "refund" || action.Action == "undo_handover")) {
			return orderConflict("Pesanan sudah selesai atau dibatalkan.")
		}
		// Once all goods are cancelled, the active parent exists only to
		// account for the remaining customer refund. Do not reopen it for
		// another payment, reservation, edits or fulfillment.
		if (order.Status == "keep" || order.Status == "prepared") && action.Action != "refund" && action.Action != "cancel" {
			activeItems, err := countActiveOrderItems(ctx, tx, id)
			if err != nil {
				return err
			}
			if activeItems == 0 {
				return orderConflict("Pesanan tidak memiliki barang aktif. Selesaikan refund atau pembatalan.")
			}
		}
		reportTracker, err := reportlog.Begin(ctx, tx, id)
		if err != nil {
			return fmt.Errorf("report log begin: %w", err)
		}
		eventDetail := ""
		var notification *notifications.Event
		switch action.Action {
		case "pay":
			eventDetail, notification, err = order.pay(ctx, tx, action, now)
		case "refund":
			eventDetail, err = order.refund(ctx, tx, action, now)
		case "prepare":
			eventDetail, err = order.prepare(ctx, tx)
		case "set_item_prepared":
			eventDetail, err = order.markItemPrepared(ctx, tx, action)
		case "complete":
			eventDetail, err = order.complete(ctx, tx, now)
		case "undo_handover":
			eventDetail, err = order.undoMistakenHandover(ctx, tx, action)
		case "cancel":
			eventDetail, notification, err = order.cancel(ctx, tx, action, now)
		case "add_items":
			eventDetail, notification, err = order.addItems(ctx, tx, action, now)
		case "reduce_item":
			eventDetail, notification, err = order.reduceItem(ctx, tx, action, now)
		case "extend_keep":
			eventDetail, err = order.extendKeep(now)
		case "edit_info":
			eventDetail, err = order.editInfo(action, now)
		default:
			return httpapi.InputError("Aksi pesanan tidak valid.")
		}
		if err != nil {
			return err
		}
		syncPaymentStatus(&order)
		var extendedAt any
		if order.KeepExtendedAt > 0 {
			extendedAt = order.KeepExtendedAt
		}
		err = tx.QueryRowContext(ctx, `UPDATE orders SET status=?,payment_status=?,payment_method=?,channel=?,delivery_address=?,shipping_fee=?,notes=?,fulfillment_at=?,subtotal=?,updated_at=?,
			keep_until=?,keep_initial_until=?,keep_extended_at=?,keep_extension_count=?,compensation_amount=?,
			revision=revision+1 WHERE id=? AND revision=? RETURNING id`,
			order.Status, order.PaymentStatus, order.PaymentMethod, order.Channel, order.Address, order.ShippingFee, order.Notes, order.FulfillmentAt, order.Subtotal, now.Unix(),
			order.KeepUntil, order.KeepInitialUntil, extendedAt, order.KeepExtensionCount, order.CompensationAmount, id, action.ExpectedRevision).Scan(&receipt.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return orderConflict("Pesanan berubah. Tinjau kembali pesanan terbaru.")
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO order_events(order_id,kind,detail,created_at) VALUES(?,?,?,?)",
			id, action.Action, eventDetail, now.Unix()); err != nil {
			return err
		}
		if err := reportTracker.Commit(ctx, tx); err != nil {
			return fmt.Errorf("report log commit: %w", err)
		}
		if notification != nil {
			notification.OrderID = int64(id)
			notification.CustomerName = order.CustomerName
			notification.SourceDeviceID = action.SourceDeviceID
			if err := r.notifier.EnqueueTx(ctx, tx, *notification, now); err != nil {
				return err
			}
		}
		if err := op.Save(ctx, tx, receipt); err != nil {
			return err
		}
		committed = true
		return nil
	})
	if err == nil && committed {
		r.notifier.Wake()
	}
	return receipt, err
}

func (order *Order) pay(ctx context.Context, tx *sql.Tx, action OrderAction, now time.Time) (string, *notifications.Event, error) {
	id := order.ID
	var eventDetail string
	activeItems, err := countActiveOrderItems(ctx, tx, id)
	if err != nil {
		return "", nil, err
	}
	if activeItems == 0 {
		return "", nil, orderConflict("Pesanan tanpa barang aktif tidak dapat menerima pembayaran baru.")
	}
	if err := requireKnownSynergyPrice(ctx, tx, id); err != nil {
		return "", nil, err
	}
	if order.outstanding() <= 0 {
		return "", nil, orderConflict("Pembayaran sudah lunas.")
	}
	if err := checkOrderTotal(action.ConfirmedTotal, order.totalAmount(), true); err != nil {
		return "", nil, err
	}
	entries, err := entriesOrCashShorthand(action.Payments, action.PaymentMethod, order.outstanding())
	if err != nil {
		return "", nil, err
	}
	sum, err := validatePaymentEntries(entries, false)
	if err != nil {
		return "", nil, err
	}
	// Tanpa cicilan: satu pencatatan melunasi seluruh sisa, tidak lebih.
	if sum != order.outstanding() {
		return "", nil, orderConflict(fmt.Sprintf("Pembayaran harus sama dengan sisa tagihan Rp%d.", order.outstanding()))
	}
	detail, derived, err := recordPaymentEntries(ctx, tx, id, "payment", entries, "", now)
	if err != nil {
		return "", nil, err
	}
	order.AmountPaid += sum
	if derived != "mixed" {
		order.PaymentMethod = derived
	}
	eventDetail = detail
	notification := &notifications.Event{Type: notifications.PaymentReceived}
	return eventDetail, notification, nil
}

func (order *Order) refund(ctx context.Context, tx *sql.Tx, action OrderAction, now time.Time) (string, error) {
	id := order.ID
	var eventDetail string
	compensation := action.RefundKind == "compensation"
	// Barang Sinergi yang sudah disetor ke toko hanya boleh
	// direfund lewat retur agar kredit/uang toko ikut tercatat.
	// Kompensasi tidak mengubah barang maupun kewajiban ke toko.
	var settledSynergy bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM synergy_items
				WHERE order_id=? AND settlement_status='settled'
				AND fulfillment_status IN ('delivered','return_pending'))`, id).Scan(&settledSynergy); err != nil {
		return "", err
	}
	if settledSynergy && !compensation {
		return "", orderConflict("Barang Sinergi sudah disetor ke toko. Gunakan retur barang Sinergi agar pengembalian toko tercatat.")
	}
	if order.netPaid() <= 0 {
		return "", orderConflict("Tidak ada dana yang dapat dikembalikan.")
	}
	if strings.TrimSpace(action.RefundReason) == "" {
		return "", httpapi.InputError("Alasan refund wajib diisi.")
	}
	sum, err := validatePaymentEntries(action.Payments, true)
	if err != nil {
		return "", err
	}
	if sum > order.netPaid() {
		return "", orderConflict(fmt.Sprintf("Refund melebihi dana yang diterima Rp%d.", order.netPaid()))
	}
	if err := checkRefundKind(ctx, tx, *order, action.RefundKind, sum); err != nil {
		return "", err
	}
	detail, _, err := recordPaymentEntries(ctx, tx, id, "refund", action.Payments, action.RefundReason, now)
	if err != nil {
		return "", err
	}
	order.AmountRefunded += sum
	eventDetail = fmt.Sprintf("%s · %s", detail, strings.TrimSpace(action.RefundReason))
	if compensation {
		order.CompensationAmount += sum
		eventDetail = "Kompensasi, barang tetap di pelanggan · " + eventDetail
	}
	if order.Status == "keep" || order.Status == "prepared" {
		activeItems, err := countActiveOrderItems(ctx, tx, id)
		if err != nil {
			return "", err
		}
		if activeItems == 0 && order.netPaid() == 0 {
			// Semua barang batal dan dana sudah kembali, jadi pesanan ikut ditutup.
			order.Status = "cancelled"
		}
	}
	return eventDetail, nil
}

func (order *Order) prepare(ctx context.Context, tx *sql.Tx) (string, error) {
	id := order.ID
	var eventDetail string
	if order.Status != "keep" {
		return "", orderConflict("Barang sudah ditandai siap.")
	}
	activeItems, err := countActiveOrderItems(ctx, tx, id)
	if err != nil {
		return "", err
	}
	if activeItems == 0 {
		return "", orderConflict("Pesanan tidak memiliki barang aktif untuk disiapkan.")
	}
	if _, err := tx.ExecContext(ctx, "UPDATE order_items SET prepared_quantity=quantity WHERE order_id=?", id); err != nil {
		return "", err
	}
	order.Status, err = refreshPreparedStatus(ctx, tx, id)
	if err != nil {
		return "", err
	}
	if order.Status != "prepared" {
		eventDetail = "Barang sendiri siap; barang Sinergi belum diambil dari toko asal"
	}
	return eventDetail, nil
}

func (order *Order) markItemPrepared(ctx context.Context, tx *sql.Tx, action OrderAction) (string, error) {
	id := order.ID
	var eventDetail string
	var err error
	eventDetail, err = setItemPrepared(ctx, tx, id, action)
	if err != nil {
		return "", err
	}
	order.Status, err = refreshPreparedStatus(ctx, tx, id)
	if err != nil {
		return "", err
	}
	return eventDetail, nil
}

func (order *Order) complete(ctx context.Context, tx *sql.Tx, now time.Time) (string, error) {
	id := order.ID
	if order.Status != "prepared" {
		return "", orderConflict("Tandai barang siap sebelum serah terima.")
	}
	activeItems, err := countActiveOrderItems(ctx, tx, id)
	if err != nil {
		return "", err
	}
	if activeItems == 0 {
		return "", orderConflict("Pesanan tanpa barang aktif tidak dapat diserahkan.")
	}
	if order.outstanding() > 0 {
		return "", orderConflict(fmt.Sprintf("Sisa tagihan Rp%d. Catat pembayaran hingga lunas sebelum serah terima.", order.outstanding()))
	}
	if err := requireKnownSynergyPrice(ctx, tx, id); err != nil {
		return "", err
	}
	if blocked, err := synergyBlocksPrepared(ctx, tx, id); err != nil {
		return "", err
	} else if blocked {
		return "", orderConflict("Barang Sinergi belum diambil dari toko asal.")
	}
	if err := settleOrderStock(ctx, tx, id, true); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET fulfillment_status='delivered',
				physical_status='with_customer',delivered_at=?,updated_at=?
				WHERE order_id=? AND fulfillment_status='picked_up'`, now.Unix(), now.Unix(), id); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO synergy_events(synergy_item_id,kind,detail,created_at)
				SELECT id,'delivered','Diserahkan ke pelanggan',? FROM synergy_items
				WHERE order_id=? AND fulfillment_status='delivered' AND delivered_at=?`,
		now.Unix(), id, now.Unix()); err != nil {
		return "", err
	}
	order.Status = "completed"
	return "", nil
}

func (order *Order) cancel(ctx context.Context, tx *sql.Tx, action OrderAction, now time.Time) (string, *notifications.Event, error) {
	id := order.ID
	var eventDetail string
	eventDetail = strings.TrimSpace(action.Reason)
	if utf8.RuneCountInString(eventDetail) > 300 {
		return "", nil, httpapi.InputError("Alasan pembatalan maksimal 300 karakter.")
	}
	if err := checkOrderTotal(action.ConfirmedTotal, order.totalAmount(), order.netPaid() > 0); err != nil {
		return "", nil, err
	}
	var refundEntries []PaymentEntryInput
	if order.netPaid() > 0 {
		var entries []PaymentEntryInput
		if len(action.Payments) > 0 {
			entries = action.Payments
		} else {
			allCash, err := ledgerIsAllCash(ctx, tx, id)
			if err != nil {
				return "", nil, err
			}
			if !allCash {
				return "", nil, httpapi.InputError("Pilih rekening sumber refund aktual untuk pembayaran transfer, campuran, atau historis tidak diketahui.")
			}
			method := action.PaymentMethod
			if method == "" && action.RefundConfirmed {
				method = "cash"
			}
			entries, err = entriesOrCashShorthand(nil, method, order.netPaid())
			if err != nil {
				return "", nil, err
			}
		}
		// Rincian eksplisit wajib referensi; jalan pintas tunai lama
		// hanya berlaku untuk ledger all-cash dan dilindungi kunci idempotensi.
		sum, err := validatePaymentEntries(entries, len(action.Payments) > 0)
		if err != nil {
			return "", nil, err
		}
		if sum != order.netPaid() {
			return "", nil, orderConflict(fmt.Sprintf("Refund pembatalan harus sama dengan dana diterima Rp%d.", order.netPaid()))
		}
		refundEntries = entries
	} else if len(action.Payments) > 0 {
		return "", nil, orderConflict("Pesanan ini tidak memiliki dana untuk direfund.")
	}
	if err := settleOrderStock(ctx, tx, id, false); err != nil {
		return "", nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET
				physical_status=CASE
					WHEN physical_status='set_aside' THEN 'awaiting_return_pickup'
					WHEN physical_status='picked_up' THEN 'picked_up_for_return'
					ELSE physical_status END,
				fulfillment_status='cancelled',cancelled_at=?,updated_at=?
				WHERE order_id=? AND fulfillment_status IN ('keep','reserved','picked_up')`,
		now.Unix(), now.Unix(), id); err != nil {
		return "", nil, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO synergy_events(synergy_item_id,kind,detail,created_at)
				SELECT id,'cancelled','Pesanan dibatalkan',? FROM synergy_items
				WHERE order_id=? AND fulfillment_status='cancelled' AND cancelled_at=?`,
		now.Unix(), id, now.Unix()); err != nil {
		return "", nil, err
	}
	if len(refundEntries) > 0 {
		reason := strings.TrimSpace(action.RefundReason)
		if reason == "" {
			reason = eventDetail
		}
		if reason == "" {
			reason = "Pembatalan pesanan"
		}
		detail, _, err := recordPaymentEntries(ctx, tx, id, "refund", refundEntries, reason, now)
		if err != nil {
			return "", nil, err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO order_events(order_id,kind,detail,created_at) VALUES(?,?,?,?)",
			id, "refund", detail+" · "+reason, now.Unix()); err != nil {
			return "", nil, err
		}
		order.AmountRefunded += order.netPaid()
		if eventDetail != "" {
			eventDetail += " · "
		}
		eventDetail += "Refund " + detail
	}
	order.Status = "cancelled"
	notification := &notifications.Event{Type: notifications.OrderCancelled}
	return eventDetail, notification, nil
}

func (order *Order) addItems(ctx context.Context, tx *sql.Tx, action OrderAction, now time.Time) (string, *notifications.Event, error) {
	id := order.ID
	var eventDetail string
	var err error
	if len(action.Items)+len(action.SynergyItems) == 0 {
		return "", nil, httpapi.InputError("Pilih barang tambahan.")
	}
	if len(action.Items) > 0 {
		if err := validateOrderItems(action.Items); err != nil {
			return "", nil, err
		}
	}
	if err := validateSynergyInputs(action.SynergyItems); err != nil {
		return "", nil, err
	}
	var lines int
	if err := tx.QueryRowContext(ctx, `SELECT
				(SELECT COUNT(*) FROM order_items WHERE order_id=?) +
				(SELECT COUNT(*) FROM synergy_items WHERE order_id=?
					AND fulfillment_status NOT IN ('cancelled','returned'))`, id, id).Scan(&lines); err != nil {
		return "", nil, err
	}
	if lines+len(action.Items)+len(action.SynergyItems) > maxOrderItems {
		return "", nil, httpapi.InputError("Pesanan maksimal 200 baris barang.")
	}
	var added int64
	var detail string
	if len(action.Items) > 0 {
		added, detail, err = reserveOrderItems(ctx, tx, id, action.Items, order.Subtotal+order.ShippingFee, now)
		if err != nil {
			return "", nil, err
		}
	}
	if len(action.SynergyItems) > 0 {
		synergyDetail, err := insertSynergyItems(ctx, tx, id, action.SynergyItems, now)
		if err != nil {
			return "", nil, err
		}
		known, unknown, err := synergyKnownTotal(action.SynergyItems)
		if err != nil {
			return "", nil, err
		}
		if unknown && order.netPaid() > 0 {
			return "", nil, orderConflict("Harga share barang Sinergi tambahan wajib dilengkapi karena pesanan sudah ada pembayaran.")
		}
		if known > maxOrderTotal-order.Subtotal-added-order.ShippingFee {
			return "", nil, httpapi.InputError("Total harga melebihi batas.")
		}
		added += known
		if detail != "" {
			detail += "; "
		}
		detail += synergyDetail
	}
	order.Subtotal += added
	if _, unknown, err := orderSubtotalTx(ctx, tx, id); err != nil {
		return "", nil, err
	} else if !unknown {
		if err := checkOrderTotal(action.ConfirmedTotal, order.totalAmount(), order.netPaid() > 0); err != nil {
			return "", nil, err
		}
	}
	eventDetail = detail
	// Tambahan setelah lunas menjadi sisa tagihan, bukan lunas diam-diam.
	if order.outstanding() > 0 && order.netPaid() > 0 {
		eventDetail += fmt.Sprintf(" · Sisa tagihan Rp%d", order.outstanding())
	}
	// Barang tambahan belum disiapkan, barang lama tetap seperti semula.
	order.Status, err = refreshPreparedStatus(ctx, tx, id)
	if err != nil {
		return "", nil, err
	}
	notification := &notifications.Event{
		Type: notifications.OrderItemsAdded, Items: selectionDeltas(action.Items),
	}
	return eventDetail, notification, nil
}

func (order *Order) reduceItem(ctx context.Context, tx *sql.Tx, action OrderAction, now time.Time) (string, *notifications.Event, error) {
	id := order.ID
	var eventDetail string
	var err error
	var refundSum int64
	if len(action.Payments) > 0 {
		sum, err := validatePaymentEntries(action.Payments, true)
		if err != nil {
			return "", nil, err
		}
		refundSum = sum
	}
	var reduced notifications.ItemDelta
	order.Subtotal, eventDetail, reduced, err = reduceOrderItem(ctx, tx, id, action)
	if err != nil {
		return "", nil, err
	}
	// Refund hanya kelebihan bayar setelah total baru dihitung.
	requiredRefund := order.netPaid() - order.totalAmount()
	if requiredRefund < 0 {
		requiredRefund = 0
	}
	if refundSum != requiredRefund {
		return "", nil, orderConflict(fmt.Sprintf("Pengurangan ini wajib refund Rp%d dari sumber dana.", requiredRefund))
	}
	if requiredRefund > 0 {
		reason := strings.TrimSpace(action.RefundReason)
		if reason == "" {
			reason = "Pengurangan barang"
		}
		detail, _, err := recordPaymentEntries(ctx, tx, id, "refund", action.Payments, reason, now)
		if err != nil {
			return "", nil, err
		}
		order.AmountRefunded += refundSum
		eventDetail += " · Refund " + detail
	}
	activeItems, err := countActiveOrderItems(ctx, tx, id)
	if err != nil {
		return "", nil, err
	}
	if activeItems == 0 {
		if order.netPaid() == 0 {
			order.Status = "cancelled"
		} else {
			order.Status = "keep"
		}
	} else {
		order.Status, err = refreshPreparedStatus(ctx, tx, id)
		if err != nil {
			return "", nil, err
		}
	}
	notification := &notifications.Event{
		Type: notifications.OrderItemsReduced, Items: []notifications.ItemDelta{reduced},
	}
	return eventDetail, notification, nil
}

func (order *Order) extendKeep(now time.Time) (string, error) {
	// Pending manual satu kali; lewat batas tidak membatalkan apa pun.
	if order.KeepExtensionCount >= 1 {
		return "", orderConflict("Pending sudah dipakai satu kali untuk pesanan ini.")
	}
	initial := order.KeepInitialUntil
	if initial <= 0 {
		initial = order.KeepUntil
	}
	target := pendingDeadline(initial)
	if target <= now.Unix() {
		return "", orderConflict("Batas Pending sudah terlewat. Hubungi pelanggan untuk keputusan Keep berikutnya.")
	}
	eventDetail := fmt.Sprintf("Batas Keep %s WIB menjadi Pending sampai %s WIB",
		time.Unix(order.KeepUntil, 0).In(WIB).Format("02 Jan 2006 15.04"),
		time.Unix(target, 0).In(WIB).Format("02 Jan 2006 15.04"))
	// Jadwal dan cutoff bisa berbeda tanggal bila dibuat mulai pukul 15.00 WIB.
	if order.FulfillmentAt > 0 {
		previous := time.Unix(order.FulfillmentAt, 0).In(WIB)
		next := previous.AddDate(0, 0, 1)
		order.FulfillmentAt = next.Unix()
		eventDetail += fmt.Sprintf(". Jadwal ambil/kirim dari %s menjadi %s WIB",
			previous.Format("02 Jan 2006 15.04"), next.Format("02 Jan 2006 15.04"))
	}
	order.KeepUntil = target
	order.KeepExtendedAt = now.Unix()
	order.KeepExtensionCount = 1
	return eventDetail, nil
}

// checkRefundKind: nominal saja tidak membedakan kompensasi dari koreksi atau
// barang kembali, jadi kasus ambigu ditolak sampai pengguna memilih.
func checkRefundKind(ctx context.Context, tx *sql.Tx, order Order, kind string, sum int64) error {
	settledOrder := order.Status == "completed" && order.outstanding() <= 0
	switch kind {
	case "":
		if settledOrder && sum < order.netPaid() {
			return orderConflict("Pilih jenis refund: kompensasi (barang tetap di pelanggan) atau koreksi (sisa tagihan dibuka lagi). Muat ulang GoStock bila pilihannya belum muncul.")
		}
	case "correction":
	case "compensation":
		if !settledOrder {
			return orderConflict("Kompensasi hanya untuk pesanan yang sudah lunas dan diserahkan.")
		}
		if sum >= order.netPaid() {
			return orderConflict("Kompensasi harus lebih kecil dari dana diterima. Untuk mengembalikan seluruh dana, catat sebagai refund penuh.")
		}
		active, err := countActiveOrderItems(ctx, tx, order.ID)
		if err != nil {
			return err
		}
		var returning bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM synergy_items WHERE order_id=? AND fulfillment_status='return_pending')",
			order.ID).Scan(&returning); err != nil {
			return err
		}
		if active == 0 || returning {
			return orderConflict("Selesaikan retur barang dulu. Kompensasi hanya untuk barang yang tetap di pelanggan.")
		}
	default:
		return httpapi.InputError("Jenis refund tidak valid.")
	}
	return nil
}

// countActiveOrderItems menghitung total pcs aktif (stok sendiri + Sinergi
// yang belum batal/retur) agar pesanan campuran atau kosong terdeteksi akurat.
func countActiveOrderItems(ctx context.Context, tx *sql.Tx, id int) (int, error) {
	var total int
	err := tx.QueryRowContext(ctx, `SELECT
		COALESCE((SELECT SUM(quantity) FROM order_items WHERE order_id=?),0) +
		COALESCE((SELECT SUM(quantity) FROM synergy_items WHERE order_id=?
			AND fulfillment_status NOT IN ('cancelled','returned')),0)`, id, id).Scan(&total)
	return total, err
}

// refreshPreparedStatus: pesanan siap hanya bila punya barang aktif dan
// tidak ada barang yang belum disiapkan penuh.
func refreshPreparedStatus(ctx context.Context, tx *sql.Tx, id int) (string, error) {
	active, err := countActiveOrderItems(ctx, tx, id)
	if err != nil {
		return "", err
	}
	if active == 0 {
		return "keep", nil
	}
	var pending bool
	err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM order_items WHERE order_id=? AND prepared_quantity<quantity)", id).Scan(&pending)
	if err != nil {
		return "", err
	}
	if pending {
		return "keep", nil
	}
	blocked, err := synergyBlocksPrepared(ctx, tx, id)
	if err != nil {
		return "", err
	}
	if blocked {
		return "keep", nil
	}
	return "prepared", nil
}

// setItemPrepared mencentang atau melepas centang satu barang. Mengulang
// nilai yang sama tetap berhasil agar ketukan ganda tidak jadi error.
func setItemPrepared(ctx context.Context, tx *sql.Tx, id int, action OrderAction) (string, error) {
	if action.ItemID <= 0 || action.Prepared == nil {
		return "", httpapi.InputError("Pilih barang dan status siapnya.")
	}
	var modelName, motifName, itemSize string
	err := tx.QueryRowContext(ctx, "SELECT model_name,motif_name,size FROM order_items WHERE id=? AND order_id=?", action.ItemID, id).
		Scan(&modelName, &motifName, &itemSize)
	if errors.Is(err, sql.ErrNoRows) {
		return "", orderConflict("Barang pada pesanan tidak ditemukan.")
	}
	if err != nil {
		return "", err
	}
	prepared := 0
	if *action.Prepared {
		prepared = 1
	}
	if _, err := tx.ExecContext(ctx, "UPDATE order_items SET prepared_quantity=CASE WHEN ?=1 THEN quantity ELSE 0 END WHERE id=? AND order_id=?",
		prepared, action.ItemID, id); err != nil {
		return "", err
	}
	state := "belum disiapkan"
	if *action.Prepared {
		state = "sudah disiapkan"
	}
	return fmt.Sprintf("%s · %s (%s) %s", modelName, motifName, itemSize, state), nil
}

func reduceOrderItem(ctx context.Context, tx *sql.Tx, id int, action OrderAction) (int64, string, notifications.ItemDelta, error) {
	var subtotal int64
	if action.ItemID <= 0 || action.RemoveQuantity <= 0 {
		return 0, "", notifications.ItemDelta{}, httpapi.InputError("Pilih barang dan jumlah pengurangan yang valid.")
	}
	var variantID, itemQty int
	var modelName, motifName, itemSize string
	err := tx.QueryRowContext(ctx, `SELECT variant_id,model_name,motif_name,size,quantity
				FROM order_items WHERE id=? AND order_id=?`, action.ItemID, id).
		Scan(&variantID, &modelName, &motifName, &itemSize, &itemQty)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", notifications.ItemDelta{}, orderConflict("Barang pada pesanan tidak ditemukan.")
	}
	if err != nil {
		return 0, "", notifications.ItemDelta{}, err
	}
	if action.RemoveQuantity > itemQty {
		return 0, "", notifications.ItemDelta{}, httpapi.InputError("Jumlah pengurangan melebihi jumlah barang pada pesanan.")
	}
	totalQty, err := countActiveOrderItems(ctx, tx, id)
	if err != nil {
		return 0, "", notifications.ItemDelta{}, err
	}
	if totalQty-action.RemoveQuantity <= 0 {
		return 0, "", notifications.ItemDelta{}, orderConflict("Tidak dapat menghapus seluruh barang. Gunakan Batalkan keep untuk membatalkan pesanan.")
	}
	var before inventory.Variant
	before.ID = variantID
	if err := tx.QueryRowContext(ctx, "SELECT size,stock,reserved FROM variants WHERE id=?", variantID).
		Scan(&before.Size, &before.Stock, &before.Reserved); err != nil {
		return 0, "", notifications.ItemDelta{}, err
	}
	if action.RemoveQuantity == itemQty {
		if _, err := tx.ExecContext(ctx, "DELETE FROM order_items WHERE id=? AND order_id=?", action.ItemID, id); err != nil {
			return 0, "", notifications.ItemDelta{}, err
		}
	} else {
		// Kesiapan tidak boleh melebihi jumlah baru; satu UPDATE agar
		// batas prepared_quantity <= quantity tidak dilanggar sesaat.
		if _, err := tx.ExecContext(ctx, "UPDATE order_items SET quantity=quantity-?, prepared_quantity=MIN(prepared_quantity, quantity-?) WHERE id=? AND order_id=?", action.RemoveQuantity, action.RemoveQuantity, action.ItemID, id); err != nil {
			return 0, "", notifications.ItemDelta{}, err
		}
	}
	subtotal, _, err = orderSubtotalTx(ctx, tx, id)
	if err != nil {
		return 0, "", notifications.ItemDelta{}, err
	}
	if err := writeOrderStock(ctx, tx, id, before, before.Size, before.Stock, before.Reserved-action.RemoveQuantity, "kurangi_keep"); err != nil {
		return 0, "", notifications.ItemDelta{}, err
	}
	return subtotal, fmt.Sprintf("%s · %s (%s) -%d pcs", modelName, motifName, itemSize, action.RemoveQuantity),
		notifications.ItemDelta{VariantID: variantID, ModelName: modelName, Quantity: action.RemoveQuantity}, nil
}

func settleOrderStock(ctx context.Context, tx *sql.Tx, id int, complete bool) error {
	// Gabungkan kuantitas varian berulang tanpa mengubah snapshot harga tiap baris.
	rows, err := tx.QueryContext(ctx, `SELECT v.id,v.size,v.stock,v.reserved,SUM(i.quantity)
		FROM order_items i JOIN variants v ON v.id=i.variant_id WHERE i.order_id=? GROUP BY v.id ORDER BY v.id`, id)
	if err != nil {
		return err
	}
	type settlement struct {
		before   inventory.Variant
		quantity int
	}
	var entries []settlement
	for rows.Next() {
		var entry settlement
		if err := rows.Scan(&entry.before.ID, &entry.before.Size, &entry.before.Stock, &entry.before.Reserved, &entry.quantity); err != nil {
			rows.Close()
			return err
		}
		entries = append(entries, entry)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		// Pesanan Sinergi saja memang tanpa pergerakan stok sendiri, tetapi
		// tetap wajib memiliki minimal satu barang Sinergi yang belum batal/retur
		// saat diselesaikan (serah terima tidak boleh kosong).
		var synergy int
		query := "SELECT COUNT(*) FROM synergy_items WHERE order_id=?"
		if complete {
			query += " AND fulfillment_status NOT IN ('cancelled','returned')"
		}
		if err := tx.QueryRowContext(ctx, query, id).Scan(&synergy); err != nil {
			return err
		}
		if synergy == 0 {
			return orderConflict("Tidak ada barang aktif untuk diproses.")
		}
		return nil
	}
	for _, entry := range entries {
		before := entry.before
		physical, reason := before.Stock, "batalkan_keep"
		if complete {
			physical -= entry.quantity
			reason = "serah_terima"
		}
		if err := writeOrderStock(ctx, tx, id, before, before.Size, physical, before.Reserved-entry.quantity, reason); err != nil {
			return err
		}
	}
	return nil
}
