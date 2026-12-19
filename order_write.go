package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

func (r *ProductRepository) createOrder(ctx context.Context, input OrderInput, op inventoryOperation, now time.Time) (OrderReceipt, error) {
	var receipt OrderReceipt
	err := r.transact(ctx, func(tx *sql.Tx) error {
		replayed, err := op.replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		keep, fulfillment, err := orderSchedule(input, now)
		if err != nil {
			return err
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO orders(customer_id,customer_name,customer_phone,owner,channel,
			delivery_address,shipping_fee,notes,status,payment_status,payment_method,keep_until,
			created_at,fulfillment_at,updated_at)
			SELECT id,name,phone,?,?,?, ?,?,'keep',?,?,?,?,?,? FROM customers WHERE id=? RETURNING id`,
			input.Owner, input.Channel, input.Address, input.ShippingFee, input.Notes, input.PaymentStatus, input.PaymentMethod,
			keep, now.Unix(), fulfillment, now.Unix(), input.CustomerID).Scan(&receipt.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return inventoryNotFoundError("Pelanggan tidak ditemukan.")
		}
		if err != nil {
			return fmt.Errorf("insert order: %w", err)
		}
		amount, err := reserveOrderItems(ctx, tx, receipt.ID, input.Items, int64(input.ShippingFee))
		if err != nil {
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
		return op.save(ctx, tx, receipt)
	})
	return receipt, err
}

func reserveOrderItems(ctx context.Context, tx *sql.Tx, orderID int, selections []OrderSelection, total int64) (int64, error) {
	subtotal := int64(0)
	for _, selection := range selections {
		var model, motif, legacy string
		var photo sql.NullString
		var price int64
		before := Variant{ID: selection.VariantID}
		err := tx.QueryRowContext(ctx, `SELECT p.name,m.name,v.size,CASE WHEN v.uses_default_price THEN p.price ELSE v.price END,
			v.stock,v.reserved,m.photo_id,m.image_url FROM variants v JOIN motifs m ON m.id=v.motif_id
			JOIN products p ON p.id=m.product_id WHERE v.id=? AND m.archived_at IS NULL AND p.archived_at IS NULL`, before.ID).
			Scan(&model, &motif, &before.Size, &price, &before.Stock, &before.Reserved, &photo, &legacy)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, orderConflict("Ukuran sudah tidak tersedia.")
		}
		if err != nil {
			return 0, err
		}
		if selection.Quantity > before.Stock-before.Reserved {
			return 0, orderConflict(fmt.Sprintf("Stok Ready %s · %s · %s tinggal %d.", model, motif, before.Size, before.Stock-before.Reserved))
		}
		if price > (maxOrderTotal-total-subtotal)/int64(selection.Quantity) {
			return 0, inventoryInputError("Total harga melebihi batas.")
		}
		subtotal += price * int64(selection.Quantity)
		_, err = tx.ExecContext(ctx, `INSERT INTO order_items(order_id,variant_id,model_name,motif_name,size,quantity,unit_price,photo_id,legacy_photo)
			VALUES(?,?,?,?,?,?,?,?,?)`, orderID, before.ID, model, motif, before.Size, selection.Quantity, price, photo, legacy)
		if err != nil {
			return 0, fmt.Errorf("insert order item: %w", err)
		}
		if err := writeOrderStock(ctx, tx, orderID, before, before.Size, before.Stock, before.Reserved+selection.Quantity, "keep"); err != nil {
			return 0, err
		}
	}
	return subtotal, nil
}

func writeOrderStock(ctx context.Context, tx *sql.Tx, orderID int, before Variant, size string, physical, reserved int, reason string) error {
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

func (r *ProductRepository) changeOrder(ctx context.Context, id int, action OrderAction, op inventoryOperation, now time.Time) (OrderReceipt, error) {
	var receipt OrderReceipt
	err := r.transact(ctx, func(tx *sql.Tx) error {
		replayed, err := op.replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		var status, payment, method string
		var subtotal, fee int64
		err = tx.QueryRowContext(ctx, "SELECT status,payment_status,payment_method,subtotal,shipping_fee FROM orders WHERE id=?", id).
			Scan(&status, &payment, &method, &subtotal, &fee)
		if err != nil {
			return err
		}
		if status != "keep" && status != "prepared" && !(status == "completed" && action.Action == "pay") {
			return orderConflict("Pesanan sudah selesai atau dibatalkan.")
		}
		switch action.Action {
		case "pay":
			if payment == "paid" {
				return orderConflict("Pembayaran sudah dicatat.")
			}
			if !validPaymentMethod(action.PaymentMethod) {
				return inventoryInputError("Pilih metode pembayaran.")
			}
			payment, method = "paid", action.PaymentMethod
		case "prepare":
			if status != "keep" {
				return orderConflict("Barang sudah ditandai siap.")
			}
			status = "prepared"
		case "complete":
			if status != "prepared" {
				return orderConflict("Tandai barang siap sebelum serah terima.")
			}
			// Handover and payment are tracked independently (e.g. cash on pickup).
			if err := settleOrderStock(ctx, tx, id, true); err != nil {
				return err
			}
			status = "completed"
		case "cancel":
			if payment == "paid" && !action.RefundConfirmed {
				return orderConflict("Konfirmasi pengembalian dana sebelum membatalkan pesanan lunas.")
			}
			if err := settleOrderStock(ctx, tx, id, false); err != nil {
				return err
			}
			if payment == "paid" {
				payment = "refunded"
				if err := addOrderEvent(ctx, tx, id, "refund", now); err != nil {
					return err
				}
			}
			status = "cancelled"
		case "add_items":
			if err := validateOrderItems(action.Items); err != nil {
				return err
			}
			if payment == "paid" && !action.PaidConfirmed {
				return orderConflict("Konfirmasi pembayaran tambahan untuk pesanan lunas.")
			}
			var lines int
			if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM order_items WHERE order_id=?", id).Scan(&lines); err != nil {
				return err
			}
			if lines+len(action.Items) > maxOrderItems {
				return inventoryInputError("Pesanan maksimal 200 baris ukuran.")
			}
			added, err := reserveOrderItems(ctx, tx, id, action.Items, subtotal+fee)
			if err != nil {
				return err
			}
			subtotal += added
			status = "keep"
		default:
			return inventoryInputError("Aksi pesanan tidak valid.")
		}
		_, err = tx.ExecContext(ctx, `UPDATE orders SET status=?,payment_status=?,payment_method=?,subtotal=?,updated_at=? WHERE id=?`,
			status, payment, method, subtotal, now.Unix(), id)
		if err != nil {
			return err
		}
		reason := ""
		if action.Action == "cancel" {
			reason = strings.TrimSpace(action.Reason)
			if utf8.RuneCountInString(reason) > 300 {
				return inventoryInputError("Alasan pembatalan maksimal 300 karakter.")
			}
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO order_events(order_id,kind,detail,created_at) VALUES(?,?,?,?)",
			id, action.Action, reason, now.Unix()); err != nil {
			return err
		}
		receipt.ID = id
		return op.save(ctx, tx, receipt)
	})
	return receipt, err
}

func settleOrderStock(ctx context.Context, tx *sql.Tx, id int, complete bool) error {
	// Consolidate repeated variants appended at different prices without changing item snapshots.
	rows, err := tx.QueryContext(ctx, `SELECT v.id,v.size,v.stock,v.reserved,SUM(i.quantity)
		FROM order_items i JOIN variants v ON v.id=i.variant_id WHERE i.order_id=? GROUP BY v.id ORDER BY v.id`, id)
	if err != nil {
		return err
	}
	type settlement struct {
		before   Variant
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
