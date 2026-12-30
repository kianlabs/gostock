package orders

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

// RefundOnlySQL identifies an active order with no remaining goods. Its
// net paid balance is a refund obligation, never a collectible receivable.
// Queries using this predicate must alias orders as o.
const RefundOnlySQL = `(o.status IN ('keep','prepared')
    AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id)
    AND NOT EXISTS (SELECT 1 FROM synergy_items s WHERE s.order_id=o.id
        AND s.fulfillment_status NOT IN ('cancelled','returned')))`

const NetPaidSQL = `(COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
    - COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0))`

// Ikuti urutan pencatatan, bukan jam perangkat. Koreksi membatalkan serah
// terima sebelumnya, sedangkan refund tidak mengubah waktunya. Pencarian
// mundur lewat indeks (order_id,id) hanya diperlukan untuk pesanan selesai.
const ordersWithHandover = `orders o LEFT JOIN order_events handover ON handover.id =
 CASE WHEN o.status='completed' THEN (
  SELECT CASE WHEN e.kind='complete' AND e.created_at>0
   AND date(e.created_at,'unixepoch','+7 hours') IS NOT NULL THEN e.id END
  FROM order_events e WHERE e.order_id=o.id AND e.kind IN ('complete','undo_handover')
  ORDER BY e.id DESC LIMIT 1
 ) END`

// Data lama tanpa waktu serah terima tetap dikelompokkan menurut jadwal.
const listTimeSQL = "COALESCE(handover.created_at,o.fulfillment_at)"
const listSortSQL = `CASE WHEN o.status IN ('keep','prepared') THEN o.fulfillment_at ELSE -` + listTimeSQL + ` END`

const orderColumns = `o.id,o.customer_id,o.customer_name,o.customer_phone,o.owner,o.channel,o.delivery_address,
	o.shipping_fee,o.notes,o.status,o.payment_status,
	CASE
		WHEN EXISTS(SELECT 1 FROM order_payments p WHERE p.order_id=o.id AND p.method='cash')
			AND EXISTS(SELECT 1 FROM order_payments p WHERE p.order_id=o.id AND p.method IN ('transfer','unknown')) THEN 'mixed'
		WHEN EXISTS(SELECT 1 FROM order_payments p WHERE p.order_id=o.id AND p.method='transfer') THEN 'transfer'
		WHEN EXISTS(SELECT 1 FROM order_payments p WHERE p.order_id=o.id AND p.method='cash') THEN 'cash'
		ELSE o.payment_method END,
	o.subtotal,o.subtotal+o.shipping_fee,
	COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0),
	COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0),
	CASE
		WHEN o.status = 'cancelled' THEN 0
		WHEN o.status = 'completed'
			AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0) > 0
			AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
				-COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0) = 0
			THEN 0
		WHEN ` + RefundOnlySQL + `
			THEN 0
		ELSE o.subtotal+o.shipping_fee
			-COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
			+COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
			-o.compensation_amount
	END,
	o.compensation_amount,
	CASE
		WHEN ` + RefundOnlySQL + `
			AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
				-COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0) > 0
			THEN COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
				-COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
		ELSE 0
	END,
	o.keep_until,o.keep_initial_until,COALESCE(o.keep_extended_at,0),o.keep_extension_count,o.fulfillment_at,COALESCE(handover.created_at,0),
	o.created_at,o.updated_at,o.revision,
	COALESCE((SELECT SUM(i.quantity) FROM order_items i WHERE i.order_id=o.id),0) +
		COALESCE((SELECT SUM(s.quantity) FROM synergy_items s WHERE s.order_id=o.id
			AND s.fulfillment_status NOT IN ('cancelled','returned')),0),
	COALESCE((SELECT SUM(s.quantity) FROM synergy_items s WHERE s.order_id=o.id
		AND s.fulfillment_status NOT IN ('cancelled','returned')),0),
	EXISTS(SELECT 1 FROM synergy_items s WHERE s.order_id=o.id AND s.share_price IS NULL
		AND s.fulfillment_status NOT IN ('cancelled','returned')),
	COALESCE((SELECT SUM(i.prepared_quantity) FROM order_items i WHERE i.order_id=o.id),0) +
		COALESCE((SELECT SUM(s.quantity) FROM synergy_items s WHERE s.order_id=o.id
			AND s.fulfillment_status IN ('picked_up','delivered')),0),
	COALESCE((SELECT COALESCE('/api/photos/' || i.photo_id || '?thumbnail=1',i.legacy_photo) FROM order_items i
		WHERE i.order_id=o.id ORDER BY i.id LIMIT 1),'')`

type rowScanner interface{ Scan(...any) error }

func scanOrder(row rowScanner) (Order, error) {
	var order Order
	err := row.Scan(&order.ID, &order.CustomerID, &order.CustomerName, &order.CustomerPhone, &order.Owner, &order.Channel, &order.Address,
		&order.ShippingFee, &order.Notes, &order.Status, &order.PaymentStatus, &order.PaymentMethod, &order.Subtotal, &order.TotalAmount, &order.AmountPaid, &order.AmountRefunded, &order.OutstandingAmount, &order.CompensationAmount, &order.RefundDue, &order.KeepUntil, &order.KeepInitialUntil, &order.KeepExtendedAt, &order.KeepExtensionCount,
		&order.FulfillmentAt, &order.HandedOverAt, &order.CreatedAt, &order.UpdatedAt, &order.Revision, &order.Quantity, &order.SynergyQuantity, &order.HasUnknownPrice, &order.PreparedQuantity, &order.PhotoURL)
	return order, err
}

type OrderFilter struct {
	Search           string
	Customer         int
	Cursor           string
	Status, Payment  string
	Channel          string
	DayStart, DayEnd int64
	Now              int64
}

type orderPageCursor struct {
	Rank  int
	Sort  int64
	NegID int
	Now   int64
	// Tier hanya dipakai daftar persiapan: 0 belum siap, 1 sudah siap,
	// agar pesanan belum siap tampil di atas dalam kelompok tanggalnya.
	Tier int
}

func (c orderPageCursor) encode() string {
	value := fmt.Sprintf("%d.%d.%d", c.Rank, c.Sort, c.NegID)
	if c.Now > 0 {
		value += "." + strconv.FormatInt(c.Now, 10) + "." + strconv.Itoa(c.Tier)
	}
	return value
}

func parseOrderPageCursor(raw string) (orderPageCursor, error) {
	parts := strings.Split(raw, ".")
	if len(parts) < 3 || len(parts) > 5 {
		return orderPageCursor{}, fmt.Errorf("invalid order cursor")
	}
	rank, err := strconv.Atoi(parts[0])
	if err != nil || rank < 0 || rank > 4 {
		return orderPageCursor{}, fmt.Errorf("invalid order cursor rank")
	}
	sort, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return orderPageCursor{}, fmt.Errorf("invalid order cursor sort")
	}
	negID, err := strconv.Atoi(parts[2])
	if err != nil {
		return orderPageCursor{}, fmt.Errorf("invalid order cursor id")
	}
	cursor := orderPageCursor{Rank: rank, Sort: sort, NegID: negID}
	if len(parts) >= 4 {
		cursor.Now, err = strconv.ParseInt(parts[3], 10, 64)
		if err != nil || cursor.Now <= 0 {
			return orderPageCursor{}, fmt.Errorf("invalid order cursor time")
		}
	}
	if len(parts) == 5 {
		cursor.Tier, err = strconv.Atoi(parts[4])
		if err != nil || cursor.Tier < 0 || cursor.Tier > 1 {
			return orderPageCursor{}, fmt.Errorf("invalid order cursor tier")
		}
	}
	return cursor, nil
}

// Ikuti urutan scheduleRankSQL dari pesanan aktif terlambat hingga riwayat.
func scheduleRank(status string, fulfillment, now, dayStart, dayEnd int64) int {
	if status != "keep" && status != "prepared" {
		return 4
	}
	if fulfillment > 0 && fulfillment < now {
		return 0
	}
	if fulfillment == 0 {
		return 1
	}
	if fulfillment >= dayStart && fulfillment < dayEnd {
		return 2
	}
	if fulfillment >= dayEnd {
		return 3
	}
	return 1
}

func scheduleSort(status string, fulfillment int64) int64 {
	if status == "keep" || status == "prepared" {
		return fulfillment
	}
	return -fulfillment
}

func warehouseDay(now int64) (int64, int64) {
	local := time.Unix(now, 0).In(WIB)
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, WIB).Unix()
	return start, start + 24*3600
}

func scheduleRankSQL(now, dayStart, dayEnd int64) string {
	return fmt.Sprintf(`CASE
		WHEN o.status NOT IN ('keep','prepared') THEN 4
		WHEN o.fulfillment_at>0 AND o.fulfillment_at<%d THEN 0
		WHEN o.fulfillment_at=0 THEN 1
		WHEN o.fulfillment_at>=%d AND o.fulfillment_at<%d THEN 2
		WHEN o.fulfillment_at>=%d THEN 3
		ELSE 1 END`, now, dayStart, dayEnd, dayEnd)
}

// Daftar Pesanan juga mendahulukan Keep yang lewat batas agar sejalan dengan
// orderGroupKeySQL; daftar persiapan tetap memakai urutan jadwal saja.
func listRank(order Order, now, dayStart, dayEnd int64) int {
	active := order.Status == "keep" || order.Status == "prepared"
	if active && order.KeepUntil > 0 && order.KeepUntil <= now {
		return 0
	}
	return scheduleRank(order.Status, order.FulfillmentAt, now, dayStart, dayEnd)
}

func listRankSQL(now, dayStart, dayEnd int64) string {
	return fmt.Sprintf(`CASE WHEN o.status IN ('keep','prepared') AND o.keep_until>0 AND o.keep_until<=%d THEN 0
		ELSE %s END`, now, scheduleRankSQL(now, dayStart, dayEnd))
}

const scheduleSortSQL = `CASE WHEN o.status IN ('keep','prepared') THEN o.fulfillment_at ELSE -o.fulfillment_at END`

func listCursorFilter(rankSQL string) string {
	return `(` + rankSQL + ` > ? OR (` + rankSQL + ` = ? AND ` + listSortSQL + ` > ?) OR (` +
		rankSQL + ` = ? AND ` + listSortSQL + ` = ? AND -o.id > ?))`
}

type OrderGroup struct {
	Key      string `json:"key"`
	Count    int    `json:"count"`
	Quantity int64  `json:"quantity"`
}

type OrderPage struct {
	Orders    []Order      `json:"orders"`
	Groups    []OrderGroup `json:"groups"`
	Next      string       `json:"next"`
	ServerNow int64        `json:"server_now"`
	RefreshAt int64        `json:"refresh_at,omitempty"`
}

// Pesanan aktif masuk 'overdue' saat jadwal atau batas Keep-nya lewat, mana yang lebih dulu.
const orderGroupKeySQL = `CASE
	WHEN o.status IN ('keep','prepared') AND o.fulfillment_at>0 AND o.fulfillment_at<? THEN 'overdue'
	WHEN o.status IN ('keep','prepared') AND o.keep_until>0 AND o.keep_until<=? THEN 'overdue'
	WHEN ` + listTimeSQL + `=0 THEN 'unscheduled'
	ELSE 'date:' || date(` + listTimeSQL + `,'unixepoch','+7 hours') END`

func (r *Repository) readSnapshot(ctx context.Context) (*sql.Conn, func(), error) {
	return database.ReadSnapshot(ctx, r.db)
}

func (r *Repository) List(ctx context.Context, f OrderFilter) (OrderPage, error) {
	tests := []string{"1=1"}
	var args []any
	add := func(s string, values ...any) { tests = append(tests, s); args = append(args, values...) }
	if f.Customer > 0 {
		add("o.customer_id=?", f.Customer)
	}
	if f.Search != "" {
		raw := strings.TrimPrefix(strings.ToLower(f.Search), "#")
		digits, _ := customers.PhoneDigits(raw)
		if strings.HasPrefix(digits, "0") {
			digits = "62" + digits[1:]
		}
		add(`(instr(lower(o.customer_name),lower(?))>0 OR CAST(o.id AS TEXT)=? OR
			(?<>'' AND instr(o.customer_phone,?)>0))`, f.Search, strings.TrimLeft(raw, "0"), digits, digits)
	}
	effectiveNow := f.Now
	var cursor orderPageCursor
	if f.Cursor != "" {
		var err error
		cursor, err = parseOrderPageCursor(f.Cursor)
		if err != nil {
			return OrderPage{}, httpapi.InputError("Penanda halaman pesanan tidak valid.")
		}
		if cursor.Now > 0 {
			effectiveNow = cursor.Now
		}
	}
	dayStart, dayEnd := warehouseDay(effectiveNow)
	todayKey := "date:" + time.Unix(effectiveNow, 0).In(WIB).Format("2006-01-02")

	var keepWindow int64
	switch f.Status {
	case "active":
		add("o.status IN ('keep','prepared') AND NOT " + RefundOnlySQL)
	case "expiring", "overdue":
		add("o.status IN ('keep','prepared') AND NOT " + RefundOnlySQL)
		if f.Status == "expiring" {
			keepWindow = 2 * 3600
		}
	case "":
		// Daftar pencatatan tidak menampilkan pesanan batal; riwayatnya lewat
		// filter Dibatalkan atau pembayaran refunded yang eksplisit.
		if f.Payment != "refunded" {
			add("o.status<>'cancelled'")
		}
	default:
		add("o.status=?", f.Status)
		if f.Status == "keep" || f.Status == "prepared" {
			add("NOT " + RefundOnlySQL)
		}
	}
	switch f.Payment {
	case "refund_due":
		add(RefundOnlySQL + " AND " + NetPaidSQL + " > 0")
	case "paid", "unpaid":
		add("o.payment_status=? AND NOT "+RefundOnlySQL, f.Payment)
		if f.Payment == "unpaid" {
			add("o.status<>'cancelled'")
		}
	case "refunded":
		add("o.payment_status=?", f.Payment)
	}
	if f.Channel != "" {
		add("o.channel=?", f.Channel)
	}
	if f.DayStart > 0 {
		add(listTimeSQL+">=? AND "+listTimeSQL+"<?", f.DayStart, f.DayEnd)
	}

	conn, release, err := r.readSnapshot(ctx)
	if err != nil {
		return OrderPage{}, err
	}
	defer release()
	var refreshAt int64
	if f.Status == "expiring" || f.Status == "overdue" {
		// Pesanan berikutnya belum masuk hasil filter, bahkan bisa saat daftar kosong.
		limit := effectiveNow + keepWindow
		err := conn.QueryRowContext(ctx, "SELECT COALESCE(MIN(o.keep_until),0) FROM "+ordersWithHandover+" WHERE "+
			strings.Join(tests, " AND ")+" AND o.keep_until>?", append(args, limit)...).Scan(&refreshAt)
		if err != nil {
			return OrderPage{}, err
		}
		if refreshAt > 0 {
			refreshAt -= keepWindow
		}
		add("o.keep_until<=?", limit)
	}

	// Total grup mencakup seluruh hasil filter, termasuk halaman lain.
	// Urutan grup selaras dengan listRankSQL: overdue (0) -> tanpa jadwal (1) -> hari ini & mendatang ASC (2) -> riwayat lampau DESC (3).
	groupQuery := "SELECT " + orderGroupKeySQL + ` AS group_key,COUNT(*),
		MIN(NULLIF(o.keep_until,0)) FILTER (WHERE o.status IN ('keep','prepared')),
		MIN(NULLIF(o.fulfillment_at,0)) FILTER (WHERE o.status IN ('keep','prepared')),
		COALESCE(SUM(COALESCE((SELECT SUM(i.quantity) FROM order_items i WHERE i.order_id=o.id),0) +
			COALESCE((SELECT SUM(s.quantity) FROM synergy_items s WHERE s.order_id=o.id AND s.fulfillment_status NOT IN ('cancelled','returned')),0)),0)
		FROM ` + ordersWithHandover + ` WHERE ` + strings.Join(tests, " AND ") +
		` GROUP BY group_key ORDER BY
			CASE WHEN group_key='overdue' THEN 0 WHEN group_key='unscheduled' THEN 1 WHEN group_key>=? THEN 2 ELSE 3 END,
			CASE WHEN group_key>=? AND group_key<>'unscheduled' THEN group_key ELSE '' END ASC,
			group_key DESC`
	groupArgs := append([]any{effectiveNow, effectiveNow}, args...)
	groupArgs = append(groupArgs, todayKey, todayKey)
	groupRows, err := conn.QueryContext(ctx, groupQuery, groupArgs...)
	if err != nil {
		return OrderPage{}, fmt.Errorf("list order groups: %w", err)
	}
	groups := []OrderGroup{}
	for groupRows.Next() {
		var group OrderGroup
		var keep, fulfillment sql.NullInt64
		if err := groupRows.Scan(&group.Key, &group.Count, &keep, &fulfillment, &group.Quantity); err != nil {
			groupRows.Close()
			return OrderPage{}, err
		}
		// Keep lewat tepat pada batas, jadwal lewat satu detik sesudahnya.
		if group.Key != "overdue" {
			for _, at := range []int64{keep.Int64, fulfillment.Int64 + 1} {
				if at > effectiveNow && (refreshAt == 0 || at < refreshAt) {
					refreshAt = at
				}
			}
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

	rankSQL := listRankSQL(effectiveNow, dayStart, dayEnd)
	pageTests, pageArgs := append([]string{}, tests...), append([]any{}, args...)
	if f.Cursor != "" {
		pageTests = append(pageTests, listCursorFilter(rankSQL))
		pageArgs = append(pageArgs, cursor.Rank, cursor.Rank, cursor.Sort, cursor.Rank, cursor.Sort, cursor.NegID)
	}
	// Pilih ID halaman dan satu penanda halaman berikutnya sebelum menghitung
	// pembayaran dan rincian barang. IN tidak menjamin urutan hasil.
	sortOrder := " ORDER BY " + rankSQL + ", " + listSortSQL + ", -o.id"
	pageIDs := "SELECT o.id FROM " + ordersWithHandover + " WHERE " + strings.Join(pageTests, " AND ") + sortOrder + " LIMIT 31"
	query := "SELECT " + orderColumns + " FROM " + ordersWithHandover + " WHERE o.id IN (" + pageIDs + ")" + sortOrder
	rows, err := conn.QueryContext(ctx, query, pageArgs...)
	if err != nil {
		return OrderPage{}, fmt.Errorf("list orders: %w", err)
	}
	defer rows.Close()
	page := OrderPage{Orders: []Order{}, Groups: groups, ServerNow: effectiveNow, RefreshAt: refreshAt}
	for rows.Next() {
		order, err := scanOrder(rows)
		if err != nil {
			return OrderPage{}, err
		}
		page.Orders = append(page.Orders, order)
	}
	if len(page.Orders) > 30 {
		page.Orders = page.Orders[:30]
		last := page.Orders[29]
		sortTime := last.FulfillmentAt
		if last.HandedOverAt > 0 {
			sortTime = last.HandedOverAt
		}
		page.Next = orderPageCursor{
			Rank:  listRank(last, effectiveNow, dayStart, dayEnd),
			Sort:  scheduleSort(last.Status, sortTime),
			NegID: -last.ID,
			Now:   effectiveNow,
		}.encode()
	}
	if err := rows.Err(); err != nil {
		return OrderPage{}, err
	}
	if err := attachOrderStoreNames(ctx, conn, page.Orders); err != nil {
		return OrderPage{}, err
	}
	return page, nil
}

// Muat nama toko Sinergi unik per pesanan dalam satu kueri snapshot agar
// daftar Pesanan dapat dikelompokkan Hari -> Nama Toko -> Pelanggan tanpa N+1.
func attachOrderStoreNames(ctx context.Context, conn *sql.Conn, items []Order) error {
	if len(items) == 0 {
		return nil
	}
	placeholders := make([]string, len(items))
	args := make([]any, len(items))
	indexByID := make(map[int]int, len(items))
	for i, item := range items {
		placeholders[i] = "?"
		args[i] = item.ID
		indexByID[item.ID] = i
	}
	query := `SELECT s.order_id, ps.name,
			CASE WHEN s.fulfillment_status NOT IN ('cancelled','returned') THEN 1 ELSE 0 END AS is_active
		FROM synergy_items s
		JOIN partner_stores ps ON ps.id = s.store_id
		WHERE s.order_id IN (` + strings.Join(placeholders, ",") + `)
		GROUP BY s.order_id, ps.name, is_active
		ORDER BY s.order_id, ps.name COLLATE NOCASE`
	rows, err := conn.QueryContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("list order store names: %w", err)
	}
	defer rows.Close()
	activeStores := map[int][]string{}
	allStores := map[int][]string{}
	appendUnique := func(m map[int][]string, id int, name string) {
		for _, existing := range m[id] {
			if existing == name {
				return
			}
		}
		m[id] = append(m[id], name)
	}
	for rows.Next() {
		var orderID int
		var name string
		var isActive int
		if err := rows.Scan(&orderID, &name, &isActive); err != nil {
			return err
		}
		if isActive == 1 {
			appendUnique(activeStores, orderID, name)
		}
		appendUnique(allStores, orderID, name)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for id, idx := range indexByID {
		if names := activeStores[id]; len(names) > 0 {
			items[idx].StoreNames = names
		} else if names := allStores[id]; len(names) > 0 {
			items[idx].StoreNames = names
		}
	}
	return nil
}

func (r *Repository) orderDetail(ctx context.Context, id int) (OrderDetail, error) {
	detail := OrderDetail{Items: []OrderItem{}, SynergyItems: []SynergyItem{}, Events: []OrderEvent{}, Payments: []PaymentRecord{}, ServerNow: time.Now().Unix()}
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var err error
		detail.Order, err = scanOrder(tx.QueryRowContext(ctx, "SELECT "+orderColumns+" FROM "+ordersWithHandover+" WHERE o.id=?", id))
		if err != nil {
			return err
		}
		detail.Items, err = readOrderItems(ctx, tx, id)
		if err != nil {
			return err
		}
		detail.SynergyItems, err = readSynergyItems(ctx, tx, id)
		if err != nil {
			return err
		}
		detail.Payments, err = readPayments(ctx, tx, id)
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

// Gunakan label katalog terkini tanpa mengubah snapshot pesanan.
const hideOrderMotifName = `EXISTS (
        SELECT 1 FROM variants v JOIN motifs m ON m.id = v.motif_id
        WHERE v.id = i.variant_id AND m.archived_at IS NULL AND NOT EXISTS (
            SELECT 1 FROM motifs sibling
            WHERE sibling.product_id = m.product_id AND sibling.id <> m.id AND sibling.archived_at IS NULL
        )
    )`

func readOrderItems(ctx context.Context, tx *sql.Tx, id int) ([]OrderItem, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,variant_id,model_name,motif_name,size,quantity,prepared_quantity,created_at,unit_price,
		COALESCE('/api/photos/' || photo_id || '?thumbnail=1',legacy_photo), `+hideOrderMotifName+`
		FROM order_items i WHERE order_id=? ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []OrderItem{}
	for rows.Next() {
		var item OrderItem
		if err := rows.Scan(&item.ID, &item.VariantID, &item.ModelName, &item.MotifName, &item.Size, &item.Quantity, &item.PreparedQuantity, &item.CreatedAt, &item.UnitPrice, &item.PhotoURL, &item.HideMotifName); err != nil {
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
	CreatedAt     int64       `json:"created_at"`
	Items         []OrderItem `json:"items"`
}

type PreparationPage struct {
	Orders         []PreparationOrder `json:"orders"`
	Groups         []OrderGroup       `json:"groups"`
	Next           string             `json:"next"`
	TotalOrders    int                `json:"total_orders"`
	TotalPcs       int64              `json:"total_pcs"`
	PreparedOrders int                `json:"prepared_orders"`
	PreparedPcs    int64              `json:"prepared_pcs"`
	ServerNow      int64              `json:"server_now"`
}

func (r *Repository) preparation(ctx context.Context, channel string, pending bool, cursor string, now int64) (PreparationPage, error) {
	pendingFlag := 0
	if pending {
		pendingFlag = 1
	}
	// Total persiapan mencakup seluruh hasil filter dan tidak bergantung pada halaman.
	conn, release, err := r.readSnapshot(ctx)
	if err != nil {
		return PreparationPage{}, err
	}
	defer release()
	groupRows, err := conn.QueryContext(ctx, `SELECT
		CASE WHEN o.fulfillment_at=0 THEN 'unscheduled'
			ELSE 'date:' || date(o.fulfillment_at,'unixepoch','+7 hours') END AS group_key,
		COUNT(*),COALESCE(SUM(COALESCE((SELECT SUM(i.quantity) FROM order_items i WHERE i.order_id=o.id),0) +
			COALESCE((SELECT SUM(s.quantity) FROM synergy_items s WHERE s.order_id=o.id AND s.fulfillment_status NOT IN ('cancelled','returned')),0)),0),
		COALESCE(SUM(CASE WHEN o.status='prepared' THEN 1 ELSE 0 END),0),
		COALESCE(SUM(COALESCE((SELECT SUM(i.prepared_quantity) FROM order_items i WHERE i.order_id=o.id),0) +
			COALESCE((SELECT SUM(s.quantity) FROM synergy_items s WHERE s.order_id=o.id AND s.fulfillment_status IN ('picked_up','delivered')),0)),0)
		FROM orders o WHERE o.status IN ('keep','prepared') AND NOT `+RefundOnlySQL+` AND (?='' OR o.channel=?) AND (?=0 OR o.status='keep')
		GROUP BY group_key ORDER BY group_key`, channel, channel, pendingFlag)
	if err != nil {
		return PreparationPage{}, err
	}
	groups := []OrderGroup{}
	page := PreparationPage{Orders: []PreparationOrder{}, Groups: groups, ServerNow: now}
	for groupRows.Next() {
		var group OrderGroup
		var preparedCount, preparedPcs int64
		if err := groupRows.Scan(&group.Key, &group.Count, &group.Quantity, &preparedCount, &preparedPcs); err != nil {
			groupRows.Close()
			return PreparationPage{}, err
		}
		groups = append(groups, group)
		page.TotalOrders += group.Count
		page.TotalPcs += group.Quantity
		page.PreparedOrders += int(preparedCount)
		page.PreparedPcs += preparedPcs
	}
	if err := groupRows.Err(); err != nil {
		groupRows.Close()
		return PreparationPage{}, err
	}
	if err := groupRows.Close(); err != nil {
		return PreparationPage{}, err
	}
	page.Groups = groups

	effectiveNow := now
	pageTests := []string{"o.status IN ('keep','prepared')", "NOT " + RefundOnlySQL, "(?='' OR o.channel=?)", "(?=0 OR o.status='keep')"}
	pageArgs := []any{channel, channel, pendingFlag}
	var parsed orderPageCursor
	if cursor != "" {
		var err error
		parsed, err = parseOrderPageCursor(cursor)
		if err != nil {
			return PreparationPage{}, httpapi.InputError("Penanda halaman persiapan tidak valid.")
		}
		if parsed.Now > 0 {
			effectiveNow = parsed.Now
		}
	}
	dayStart, dayEnd := warehouseDay(effectiveNow)
	rankSQL := scheduleRankSQL(effectiveNow, dayStart, dayEnd)
	if cursor != "" {
		tierSQL := "CASE WHEN o.status='prepared' THEN 1 ELSE 0 END"
		pageTests = append(pageTests, "("+rankSQL+" > ? OR ("+rankSQL+" = ? AND "+tierSQL+" > ?) OR ("+
			rankSQL+" = ? AND "+tierSQL+" = ? AND "+scheduleSortSQL+" > ?) OR ("+
			rankSQL+" = ? AND "+tierSQL+" = ? AND "+scheduleSortSQL+" = ? AND -o.id > ?))")
		pageArgs = append(pageArgs, parsed.Rank, parsed.Rank, parsed.Tier,
			parsed.Rank, parsed.Tier, parsed.Sort,
			parsed.Rank, parsed.Tier, parsed.Sort, parsed.NegID)
	}
	// Batasi pesanan sebelum join agar satu query mencakup semua item pada halaman.
	query := `WITH selected AS (
		SELECT o.id,o.customer_name,o.channel,o.delivery_address,o.status,o.fulfillment_at,o.created_at,o.revision,` + rankSQL + ` AS rank_key,
			CASE WHEN o.status='prepared' THEN 1 ELSE 0 END AS tier_key,` + scheduleSortSQL + ` AS sort_key
		FROM orders o WHERE ` + strings.Join(pageTests, " AND ") + `
		ORDER BY rank_key,tier_key,sort_key,-o.id LIMIT 21
	) SELECT o.id,o.customer_name,o.channel,o.delivery_address,o.status,o.fulfillment_at,o.created_at,o.revision,
		i.id,i.variant_id,i.model_name,i.motif_name,i.size,i.quantity,i.prepared_quantity,i.created_at,i.unit_price,
		COALESCE('/api/photos/'||i.photo_id||'?thumbnail=1',i.legacy_photo), ` + hideOrderMotifName + `
		FROM selected o LEFT JOIN order_items i ON i.order_id=o.id ORDER BY o.rank_key,o.tier_key,o.sort_key,-o.id,i.id`
	rows, err := conn.QueryContext(ctx, query, pageArgs...)
	if err != nil {
		return PreparationPage{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var order PreparationOrder
		var item OrderItem
		// Pesanan Sinergi saja tidak punya baris stok; item kosong dilewati.
		var itemID, variantID, quantity, preparedQty sql.NullInt64
		var modelName, motifName, size, photo sql.NullString
		var itemCreated, unitPrice sql.NullInt64
		var hideMotif sql.NullBool
		if err := rows.Scan(&order.ID, &order.Customer, &order.Channel, &order.Address, &order.Status, &order.FulfillmentAt, &order.CreatedAt, &order.Revision,
			&itemID, &variantID, &modelName, &motifName, &size, &quantity, &preparedQty, &itemCreated, &unitPrice, &photo, &hideMotif); err != nil {
			return page, err
		}
		if itemID.Valid {
			item = OrderItem{ID: int(itemID.Int64), VariantID: int(variantID.Int64), ModelName: modelName.String,
				MotifName: motifName.String, Size: size.String, Quantity: int(quantity.Int64),
				PreparedQuantity: int(preparedQty.Int64), CreatedAt: itemCreated.Int64,
				UnitPrice: unitPrice.Int64, PhotoURL: photo.String, HideMotifName: hideMotif.Bool}
		}
		if len(page.Orders) == 0 || page.Orders[len(page.Orders)-1].ID != order.ID {
			if len(page.Orders) == 20 {
				last := page.Orders[19]
				tier := 0
				if last.Status == "prepared" {
					tier = 1
				}
				page.Next = orderPageCursor{
					Rank:  scheduleRank(last.Status, last.FulfillmentAt, effectiveNow, dayStart, dayEnd),
					Sort:  scheduleSort(last.Status, last.FulfillmentAt),
					NegID: -last.ID,
					Now:   effectiveNow,
					Tier:  tier,
				}.encode()
				break
			}
			order.Items = []OrderItem{}
			page.Orders = append(page.Orders, order)
		}
		current := &page.Orders[len(page.Orders)-1]
		if item.ID > 0 {
			current.Items = append(current.Items, item)
		}
	}
	return page, rows.Err()
}
