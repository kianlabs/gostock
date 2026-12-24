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
		err = tx.QueryRowContext(ctx, `INSERT INTO orders(customer_id,customer_name,customer_phone,owner,channel,
			delivery_address,shipping_fee,notes,status,payment_status,payment_method,keep_until,keep_initial_until,
			created_at,fulfillment_at,updated_at)
			SELECT id,name,phone,?,?,?, ?,?,'keep',?,?,?,?,?,?,? FROM customers WHERE id=? RETURNING id`,
			input.Owner, input.Channel, input.Address, input.ShippingFee, input.Notes, input.PaymentStatus, input.PaymentMethod,
			keep, keep, now.Unix(), fulfillment, now.Unix(), input.CustomerID).Scan(&receipt.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return httpapi.NotFoundError("Pelanggan tidak ditemukan.")
		}
		if err != nil {
			return fmt.Errorf("insert order: %w", err)
		}
		amount, _, err := reserveOrderItems(ctx, tx, receipt.ID, input.Items, int64(input.ShippingFee), now)
		if err != nil {
			return err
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
			if err := addOrderEvent(ctx, tx, receipt.ID, "paid", now); err != nil {
				return err
			}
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
// pay: unpaid->paid, termasuk completed yang belum lunas.
// prepare: keep->prepared | complete: prepared+paid->completed
// cancel: keep/prepared->cancelled (lunas wajib konfirmasi refund)
// add_items/edit_info: hanya keep/prepared, stok ikut disesuaikan.
// reduce_item: hanya keep/prepared yang belum lunas.
// set_item_prepared: centang siap per barang, idempoten.
// extend_keep: Pending manual satu kali dari cutoff awal.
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
			keep_until,keep_initial_until,COALESCE(keep_extended_at,0),keep_extension_count
			FROM orders WHERE id=?`, id).
			Scan(&order.CustomerName, &order.Status, &order.PaymentStatus, &order.PaymentMethod, &order.Channel, &order.Address, &order.Notes, &order.Subtotal, &order.ShippingFee, &order.FulfillmentAt, &order.Revision,
				&order.KeepUntil, &order.KeepInitialUntil, &order.KeepExtendedAt, &order.KeepExtensionCount)
		if err != nil {
			return err
		}
		if action.ExpectedRevision != order.Revision {
			return orderConflict("Versi pesanan tidak sesuai. Tinjau pesanan terbaru sebelum melanjutkan.")
		}
		// Pesanan lama bisa sudah diserahkan sebelum pembayaran dicatat.
		if order.Status != "keep" && order.Status != "prepared" && !(order.Status == "completed" && order.PaymentStatus == "unpaid" && action.Action == "pay") {
			return orderConflict("Pesanan sudah selesai atau dibatalkan.")
		}
		eventDetail := ""
		var notification *notifications.Event
		switch action.Action {
		case "pay":
			if order.PaymentStatus != "unpaid" {
				return orderConflict("Pembayaran sudah dicatat.")
			}
			if !validPaymentMethod(action.PaymentMethod) {
				return httpapi.InputError("Pilih metode pembayaran.")
			}
			if err := checkOrderTotal(action.ConfirmedTotal, order.Subtotal+order.ShippingFee, true); err != nil {
				return err
			}
			order.PaymentStatus, order.PaymentMethod = "paid", action.PaymentMethod
			notification = &notifications.Event{Type: notifications.PaymentReceived}
		case "prepare":
			if order.Status != "keep" {
				return orderConflict("Barang sudah ditandai siap.")
			}
			if _, err := tx.ExecContext(ctx, "UPDATE order_items SET prepared_quantity=quantity WHERE order_id=?", id); err != nil {
				return err
			}
			order.Status = "prepared"
		case "set_item_prepared":
			eventDetail, err = setItemPrepared(ctx, tx, id, action)
			if err != nil {
				return err
			}
			order.Status, err = refreshPreparedStatus(ctx, tx, id)
			if err != nil {
				return err
			}
		case "complete":
			if order.Status != "prepared" {
				return orderConflict("Tandai barang siap sebelum serah terima.")
			}
			if order.PaymentStatus != "paid" {
				return orderConflict("Catat pembayaran hingga lunas sebelum serah terima.")
			}
			if err := settleOrderStock(ctx, tx, id, true); err != nil {
				return err
			}
			order.Status = "completed"
		case "cancel":
			if order.PaymentStatus == "paid" && !action.RefundConfirmed {
				return orderConflict("Konfirmasi pengembalian dana sebelum membatalkan pesanan lunas.")
			}
			if err := checkOrderTotal(action.ConfirmedTotal, order.Subtotal+order.ShippingFee, order.PaymentStatus == "paid"); err != nil {
				return err
			}
			if err := settleOrderStock(ctx, tx, id, false); err != nil {
				return err
			}
			if order.PaymentStatus == "paid" {
				order.PaymentStatus = "refunded"
				if err := addOrderEvent(ctx, tx, id, "refund", now); err != nil {
					return err
				}
			}
			order.Status = "cancelled"
			notification = &notifications.Event{Type: notifications.OrderCancelled}
			eventDetail = strings.TrimSpace(action.Reason)
			if utf8.RuneCountInString(eventDetail) > 300 {
				return httpapi.InputError("Alasan pembatalan maksimal 300 karakter.")
			}
		case "add_items":
			if err := validateOrderItems(action.Items); err != nil {
				return err
			}
			if order.PaymentStatus == "paid" && !action.PaidConfirmed {
				return orderConflict("Konfirmasi pembayaran tambahan untuk pesanan lunas.")
			}
			var lines int
			if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM order_items WHERE order_id=?", id).Scan(&lines); err != nil {
				return err
			}
			if lines+len(action.Items) > maxOrderItems {
				return httpapi.InputError("Pesanan maksimal 200 baris ukuran.")
			}
			added, detail, err := reserveOrderItems(ctx, tx, id, action.Items, order.Subtotal+order.ShippingFee, now)
			if err != nil {
				return err
			}
			order.Subtotal += added
			if err := checkOrderTotal(action.ConfirmedTotal, order.Subtotal+order.ShippingFee, order.PaymentStatus == "paid"); err != nil {
				return err
			}
			eventDetail = detail
			// Barang tambahan belum disiapkan, barang lama tetap seperti semula.
			order.Status, err = refreshPreparedStatus(ctx, tx, id)
			if err != nil {
				return err
			}
			notification = &notifications.Event{
				Type: notifications.OrderItemsAdded, Items: selectionDeltas(action.Items),
			}
		case "reduce_item":
			if order.PaymentStatus == "paid" {
				return orderConflict("Pesanan sudah lunas. Pengurangan barang pada pesanan lunas belum didukung karena pencatatan pengembalian dana sebagian belum tersedia; batalkan pesanan dengan konfirmasi refund jika perlu.")
			}
			var reduced notifications.ItemDelta
			order.Subtotal, eventDetail, reduced, err = reduceOrderItem(ctx, tx, id, action)
			if err != nil {
				return err
			}
			order.Status, err = refreshPreparedStatus(ctx, tx, id)
			if err != nil {
				return err
			}
			notification = &notifications.Event{
				Type: notifications.OrderItemsReduced, Items: []notifications.ItemDelta{reduced},
			}
		case "extend_keep":
			// Pending manual satu kali; lewat batas tidak membatalkan apa pun.
			if order.KeepExtensionCount >= 1 {
				return orderConflict("Pending sudah dipakai satu kali untuk pesanan ini.")
			}
			initial := order.KeepInitialUntil
			if initial <= 0 {
				initial = order.KeepUntil
			}
			target := pendingDeadline(initial)
			if target <= now.Unix() {
				return orderConflict("Batas Pending sudah terlewat. Hubungi pelanggan untuk keputusan Keep berikutnya.")
			}
			eventDetail = fmt.Sprintf("Batas Keep %s WIB menjadi Pending sampai %s WIB",
				time.Unix(order.KeepUntil, 0).In(WIB).Format("02 Jan 2006 15.04"),
				time.Unix(target, 0).In(WIB).Format("02 Jan 2006 15.04"))
			order.KeepUntil = target
			order.KeepExtendedAt = now.Unix()
			order.KeepExtensionCount = 1
		case "edit_info":
			eventDetail, err = order.editInfo(action, now)
			if err != nil {
				return err
			}
		default:
			return httpapi.InputError("Aksi pesanan tidak valid.")
		}
		var extendedAt any
		if order.KeepExtendedAt > 0 {
			extendedAt = order.KeepExtendedAt
		}
		err = tx.QueryRowContext(ctx, `UPDATE orders SET status=?,payment_status=?,payment_method=?,channel=?,delivery_address=?,shipping_fee=?,notes=?,fulfillment_at=?,subtotal=?,updated_at=?,
			keep_until=?,keep_extended_at=?,keep_extension_count=?,
			revision=revision+1 WHERE id=? AND revision=? RETURNING id`,
			order.Status, order.PaymentStatus, order.PaymentMethod, order.Channel, order.Address, order.ShippingFee, order.Notes, order.FulfillmentAt, order.Subtotal, now.Unix(),
			order.KeepUntil, extendedAt, order.KeepExtensionCount, id, action.ExpectedRevision).Scan(&receipt.ID)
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

// refreshPreparedStatus: pesanan siap hanya bila tidak ada barang yang
// belum disiapkan penuh.
func refreshPreparedStatus(ctx context.Context, tx *sql.Tx, id int) (string, error) {
	var pending bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM order_items WHERE order_id=? AND prepared_quantity<quantity)", id).Scan(&pending)
	if err != nil {
		return "", err
	}
	if pending {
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
	var totalQty int
	if err := tx.QueryRowContext(ctx, "SELECT COALESCE(SUM(quantity),0) FROM order_items WHERE order_id=?", id).Scan(&totalQty); err != nil {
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
	if err := tx.QueryRowContext(ctx, "SELECT COALESCE(SUM(quantity*unit_price),0) FROM order_items WHERE order_id=?", id).Scan(&subtotal); err != nil {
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
		return orderConflict("Tidak ada barang untuk diproses.")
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
