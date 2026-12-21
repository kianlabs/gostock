package main

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

const orderColumns = `o.id,o.customer_id,o.customer_name,o.customer_phone,o.owner,o.channel,o.delivery_address,
	o.shipping_fee,o.notes,o.status,o.payment_status,o.payment_method,o.subtotal,o.keep_until,o.fulfillment_at,
	o.created_at,o.updated_at,o.revision,
	COALESCE((SELECT SUM(i.quantity) FROM order_items i WHERE i.order_id=o.id),0),
	COALESCE((SELECT COALESCE('/api/photos/' || i.photo_id || '?thumbnail=1',i.legacy_photo) FROM order_items i
		WHERE i.order_id=o.id ORDER BY i.id LIMIT 1),'')`

type rowScanner interface{ Scan(...any) error }

func scanOrder(row rowScanner) (Order, error) {
	var order Order
	err := row.Scan(&order.ID, &order.CustomerID, &order.CustomerName, &order.CustomerPhone, &order.Owner, &order.Channel, &order.Address,
		&order.ShippingFee, &order.Notes, &order.Status, &order.PaymentStatus, &order.PaymentMethod, &order.Subtotal, &order.KeepUntil,
		&order.FulfillmentAt, &order.CreatedAt, &order.UpdatedAt, &order.Revision, &order.Quantity, &order.PhotoURL)
	return order, err
}

type OrderFilter struct {
	Search                   string
	Customer, Before         int
	Status, Payment, Channel string
	DayStart, DayEnd         int64
	Now                      int64
}

type OrderGroup struct {
	Key      string `json:"key"`
	Count    int    `json:"count"`
	Quantity int64  `json:"quantity"`
}

type OrderPage struct {
	Orders    []Order      `json:"orders"`
	Groups    []OrderGroup `json:"groups"`
	Next      int          `json:"next"`
	ServerNow int64        `json:"server_now"`
}

const orderGroupKeySQL = `CASE
	WHEN o.status IN ('keep','prepared') AND o.fulfillment_at>0 AND o.fulfillment_at<? THEN 'overdue'
	WHEN o.fulfillment_at=0 THEN 'unscheduled'
	ELSE 'date:' || date(o.fulfillment_at,'unixepoch','+7 hours') END`

func (r *ProductRepository) listOrders(ctx context.Context, f OrderFilter) (OrderPage, error) {
	tests := []string{"1=1"}
	var args []any
	add := func(s string, values ...any) { tests = append(tests, s); args = append(args, values...) }
	if f.Customer > 0 {
		add("o.customer_id=?", f.Customer)
	}
	if f.Search != "" {
		raw := strings.TrimPrefix(strings.ToLower(f.Search), "#")
		digits, _ := phoneDigits(raw)
		if strings.HasPrefix(digits, "0") {
			digits = "62" + digits[1:]
		}
		add(`(instr(lower(o.customer_name),lower(?))>0 OR CAST(o.id AS TEXT)=? OR
			(?<>'' AND instr(o.customer_phone,?)>0))`, f.Search, strings.TrimLeft(raw, "0"), digits, digits)
	}
	switch f.Status {
	case "active":
		add("o.status IN ('keep','prepared')")
	case "expiring":
		add("o.status IN ('keep','prepared') AND o.keep_until<=?", f.Now+2*3600)
	case "":
	default:
		add("o.status=?", f.Status)
	}
	if f.Payment != "" {
		add("o.payment_status=?", f.Payment)
		if f.Payment == "unpaid" {
			add("o.status<>'cancelled'")
		}
	}
	if f.Channel != "" {
		add("o.channel=?", f.Channel)
	}
	if f.DayStart > 0 {
		add("o.created_at>=? AND o.created_at<?", f.DayStart, f.DayEnd)
	}

	// Group totals cover the whole filtered result, not just the current page.
	groupQuery := "SELECT " + orderGroupKeySQL + ` AS group_key,COUNT(*),
		COALESCE(SUM((SELECT SUM(i.quantity) FROM order_items i WHERE i.order_id=o.id)),0)
		FROM orders o WHERE ` + strings.Join(tests, " AND ") +
		` GROUP BY group_key ORDER BY CASE group_key WHEN 'overdue' THEN 0 WHEN 'unscheduled' THEN 2 ELSE 1 END, group_key`
	groupArgs := append([]any{f.Now}, args...)
	groupRows, err := r.db.QueryContext(ctx, groupQuery, groupArgs...)
	if err != nil {
		return OrderPage{}, fmt.Errorf("list order groups: %w", err)
	}
	groups := []OrderGroup{}
	for groupRows.Next() {
		var group OrderGroup
		if err := groupRows.Scan(&group.Key, &group.Count, &group.Quantity); err != nil {
			groupRows.Close()
			return OrderPage{}, err
		}
		groups = append(groups, group)
	}
	if err := groupRows.Err(); err != nil {
		groupRows.Close()
		return OrderPage{}, err
	}
	if err := groupRows.Close(); err != nil {
		return OrderPage{}, err
	}

	pageTests, pageArgs := tests, args
	if f.Before > 0 {
		pageTests = append(append([]string{}, tests...), "o.id<?")
		pageArgs = append(append([]any{}, args...), f.Before)
	}
	query := "SELECT " + orderColumns + " FROM orders o WHERE " + strings.Join(pageTests, " AND ") + " ORDER BY o.id DESC LIMIT 31"
	rows, err := r.db.QueryContext(ctx, query, pageArgs...)
	if err != nil {
		return OrderPage{}, fmt.Errorf("list orders: %w", err)
	}
	defer rows.Close()
	page := OrderPage{Orders: []Order{}, Groups: groups, ServerNow: f.Now}
	for rows.Next() {
		order, err := scanOrder(rows)
		if err != nil {
			return OrderPage{}, err
		}
		page.Orders = append(page.Orders, order)
	}
	if len(page.Orders) > 30 {
		page.Orders = page.Orders[:30]
		page.Next = page.Orders[29].ID
	}
	return page, rows.Err()
}

func (r *ProductRepository) orderDetail(ctx context.Context, id int) (OrderDetail, error) {
	detail := OrderDetail{Items: []OrderItem{}, Events: []OrderEvent{}, ServerNow: time.Now().Unix()}
	err := r.transact(ctx, func(tx *sql.Tx) error {
		var err error
		detail.Order, err = scanOrder(tx.QueryRowContext(ctx, "SELECT "+orderColumns+" FROM orders o WHERE o.id=?", id))
		if err != nil {
			return err
		}
		detail.Items, err = readOrderItems(ctx, tx, id)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT kind,detail,created_at FROM order_events WHERE order_id=? ORDER BY id DESC", id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var event OrderEvent
			if err := rows.Scan(&event.Kind, &event.Detail, &event.CreatedAt); err != nil {
				return err
			}
			detail.Events = append(detail.Events, event)
		}
		return rows.Err()
	})
	return detail, err
}

// Derive the label from the current catalog while preserving the order snapshot.
const hideOrderMotifName = `EXISTS (
        SELECT 1 FROM variants v JOIN motifs m ON m.id = v.motif_id
        WHERE v.id = i.variant_id AND m.archived_at IS NULL AND NOT EXISTS (
            SELECT 1 FROM motifs sibling
            WHERE sibling.product_id = m.product_id AND sibling.id <> m.id AND sibling.archived_at IS NULL
        )
    )`

func readOrderItems(ctx context.Context, tx *sql.Tx, id int) ([]OrderItem, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,variant_id,model_name,motif_name,size,quantity,unit_price,
		COALESCE('/api/photos/' || photo_id || '?thumbnail=1',legacy_photo), `+hideOrderMotifName+`
		FROM order_items i WHERE order_id=? ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []OrderItem{}
	for rows.Next() {
		var item OrderItem
		if err := rows.Scan(&item.ID, &item.VariantID, &item.ModelName, &item.MotifName, &item.Size, &item.Quantity, &item.UnitPrice, &item.PhotoURL, &item.HideMotifName); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

type PreparationOrder struct {
	Revision      int64       `json:"revision"`
	ID            int         `json:"id"`
	Customer      string      `json:"customer_name"`
	Channel       string      `json:"channel"`
	Address       string      `json:"delivery_address"`
	Status        string      `json:"status"`
	FulfillmentAt int64       `json:"fulfillment_at"`
	Items         []OrderItem `json:"items"`
}

type PreparationPage struct {
	Orders    []PreparationOrder `json:"orders"`
	Groups    []OrderGroup       `json:"groups"`
	Next      int                `json:"next"`
	ServerNow int64              `json:"server_now"`
}

func (r *ProductRepository) preparation(ctx context.Context, channel string, before int) (PreparationPage, error) {
	// Preparation totals are computed over every active order for the channel,
	// not just the rows on the current page.
	groupRows, err := r.db.QueryContext(ctx, `SELECT
		CASE WHEN o.fulfillment_at=0 THEN 'unscheduled'
			ELSE 'date:' || date(o.fulfillment_at,'unixepoch','+7 hours') END AS group_key,
		COUNT(*),COALESCE(SUM((SELECT SUM(i.quantity) FROM order_items i WHERE i.order_id=o.id)),0)
		FROM orders o WHERE o.status IN ('keep','prepared') AND (?='' OR o.channel=?)
		GROUP BY group_key ORDER BY group_key`, channel, channel)
	if err != nil {
		return PreparationPage{}, err
	}
	groups := []OrderGroup{}
	for groupRows.Next() {
		var group OrderGroup
		if err := groupRows.Scan(&group.Key, &group.Count, &group.Quantity); err != nil {
			groupRows.Close()
			return PreparationPage{}, err
		}
		groups = append(groups, group)
	}
	if err := groupRows.Err(); err != nil {
		groupRows.Close()
		return PreparationPage{}, err
	}
	if err := groupRows.Close(); err != nil {
		return PreparationPage{}, err
	}

	// Limit orders before joining items. One query covers the whole page of picking rows.
	rows, err := r.db.QueryContext(ctx, `WITH selected AS (
		SELECT id,customer_name,channel,delivery_address,status,fulfillment_at,revision FROM orders
		WHERE status IN ('keep','prepared') AND (?='' OR channel=?) AND (?=0 OR id<?)
		ORDER BY id DESC LIMIT 21
	) SELECT o.id,o.customer_name,o.channel,o.delivery_address,o.status,o.fulfillment_at,o.revision,
		i.id,i.variant_id,i.model_name,i.motif_name,i.size,i.quantity,i.unit_price,
		COALESCE('/api/photos/'||i.photo_id||'?thumbnail=1',i.legacy_photo), `+hideOrderMotifName+`
		FROM selected o JOIN order_items i ON i.order_id=o.id ORDER BY o.id DESC,i.id`, channel, channel, before, before)
	if err != nil {
		return PreparationPage{}, err
	}
	defer rows.Close()
	page := PreparationPage{Orders: []PreparationOrder{}, Groups: groups, ServerNow: time.Now().Unix()}
	for rows.Next() {
		var order PreparationOrder
		var item OrderItem
		if err := rows.Scan(&order.ID, &order.Customer, &order.Channel, &order.Address, &order.Status, &order.FulfillmentAt, &order.Revision,
			&item.ID, &item.VariantID, &item.ModelName, &item.MotifName, &item.Size, &item.Quantity, &item.UnitPrice, &item.PhotoURL, &item.HideMotifName); err != nil {
			return page, err
		}
		if len(page.Orders) == 0 || page.Orders[len(page.Orders)-1].ID != order.ID {
			if len(page.Orders) == 20 {
				page.Next = page.Orders[19].ID
				break
			}
			page.Orders = append(page.Orders, order)
		}
		current := &page.Orders[len(page.Orders)-1]
		current.Items = append(current.Items, item)
	}
	return page, rows.Err()
}
