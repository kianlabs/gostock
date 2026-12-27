package synergy

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/reportlog"
)

const maxAmount = int64(9_007_199_254_740_991)

func conflict(message string) error {
	return fmt.Errorf("%w: %s", database.ErrConflict, message)
}

type Store struct {
	ID            int    `json:"id"`
	Name          string `json:"name"`
	Archived      bool   `json:"archived"`
	ActiveItems   int    `json:"active_items"`
	EligibleDue   int64  `json:"eligible_due"`
	EligibleItems int    `json:"eligible_items"`
	EligibleOver  bool   `json:"eligible_overflow,omitempty"`
	CreditBalance int64  `json:"credit_balance"`
	CreditOver    bool   `json:"credit_overflow,omitempty"`
	CreatedAt     int64  `json:"created_at"`
	UpdatedAt     int64  `json:"updated_at"`
}

type StoreInput struct {
	Name     string `json:"name"`
	Archived *bool  `json:"archived,omitempty"`
}

func validateStoreName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" || utf8.RuneCountInString(name) > 80 {
		return "", httpapi.InputError("Nama toko wajib diisi, maksimal 80 karakter.")
	}
	return name, nil
}

// Eligible: lunas, sudah diserahkan, belum disetor, harga dan potongan
// lengkap, bukan batal/retur. Pending dan belum serah tidak masuk.
const eligibleWhere = `s.store_id=? AND s.fulfillment_status='delivered'
	AND s.physical_status='with_customer' AND s.settlement_status='unsettled'
	AND s.share_price IS NOT NULL AND s.deduction_per_pcs IS NOT NULL
	AND o.status='completed' AND o.payment_status='paid'
	AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
		- COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
		+ o.compensation_amount >= o.subtotal + o.shipping_fee`

func listStores(ctx context.Context, db *sql.DB, includeArchived bool) ([]Store, error) {
	conn, release, err := database.ReadSnapshot(ctx, db)
	if err != nil {
		return nil, err
	}
	defer release()
	query := `SELECT st.id,st.name,st.archived_at IS NOT NULL,st.created_at,st.updated_at,
		(SELECT COUNT(*) FROM synergy_items s WHERE s.store_id=st.id
			AND (s.fulfillment_status IN ('keep','reserved','picked_up','return_pending')
				OR s.physical_status IN ('awaiting_return_pickup','picked_up_for_return')))
		FROM partner_stores st`
	if !includeArchived {
		query += " WHERE st.archived_at IS NULL"
	}
	query += " ORDER BY st.archived_at IS NOT NULL, lower(st.name), st.id"
	rows, err := conn.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	stores := []Store{}
	byID := map[int]int{}
	for rows.Next() {
		var store Store
		var archived int
		if err := rows.Scan(&store.ID, &store.Name, &archived, &store.CreatedAt, &store.UpdatedAt, &store.ActiveItems); err != nil {
			rows.Close()
			return nil, err
		}
		store.Archived = archived == 1
		byID[store.ID] = len(stores)
		stores = append(stores, store)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	if len(stores) == 0 {
		return stores, nil
	}
	// Agregasi setoran dan kredit di Go dengan checked arithmetic agar
	// melampaui maxAmount tidak memicu overflow SQLite diam-diam (R01).
	eligRows, err := conn.QueryContext(ctx, `SELECT s.store_id,s.quantity,s.share_price,s.deduction_per_pcs
		FROM synergy_items s JOIN orders o ON o.id=s.order_id WHERE `+
		strings.Replace(eligibleWhere, "s.store_id=? AND ", "", 1))
	if err != nil {
		return nil, err
	}
	for eligRows.Next() {
		var storeID, qty int
		var share, deduction int64
		if err := eligRows.Scan(&storeID, &qty, &share, &deduction); err != nil {
			eligRows.Close()
			return nil, err
		}
		idx, ok := byID[storeID]
		if !ok {
			continue
		}
		stores[idx].EligibleItems++
		if stores[idx].EligibleOver {
			continue
		}
		unitDue := share - deduction
		if unitDue < 0 || qty <= 0 || unitDue > maxAmount/int64(qty) {
			stores[idx].EligibleOver = true
			stores[idx].EligibleDue = 0
			continue
		}
		lineDue := unitDue * int64(qty)
		if lineDue > maxAmount-stores[idx].EligibleDue {
			stores[idx].EligibleOver = true
			stores[idx].EligibleDue = 0
			continue
		}
		stores[idx].EligibleDue += lineDue
	}
	if err := eligRows.Err(); err != nil {
		eligRows.Close()
		return nil, err
	}
	eligRows.Close()

	creditRows, err := conn.QueryContext(ctx, "SELECT store_id,remaining FROM store_credits WHERE remaining>0")
	if err != nil {
		return nil, err
	}
	for creditRows.Next() {
		var storeID int
		var remaining int64
		if err := creditRows.Scan(&storeID, &remaining); err != nil {
			creditRows.Close()
			return nil, err
		}
		idx, ok := byID[storeID]
		if !ok || stores[idx].CreditOver {
			continue
		}
		if remaining < 0 || remaining > maxAmount-stores[idx].CreditBalance {
			stores[idx].CreditOver = true
			stores[idx].CreditBalance = 0
			continue
		}
		stores[idx].CreditBalance += remaining
	}
	if err := creditRows.Err(); err != nil {
		creditRows.Close()
		return nil, err
	}
	creditRows.Close()
	return stores, nil
}

func createStore(ctx context.Context, db *sql.DB, input StoreInput, op database.Operation, now time.Time) (Store, error) {
	name, err := validateStoreName(input.Name)
	if err != nil {
		return Store{}, err
	}
	var store Store
	err = database.Transact(ctx, db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &store)
		if err != nil || replayed {
			return err
		}
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM partner_stores WHERE lower(name)=lower(?))", name).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return conflict("Toko dengan nama itu sudah ada. Aktifkan kembali bila diarsipkan.")
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO partner_stores(name,created_at,updated_at)
			VALUES(?,?,?) RETURNING id,name,created_at,updated_at`, name, now.Unix(), now.Unix()).
			Scan(&store.ID, &store.Name, &store.CreatedAt, &store.UpdatedAt); err != nil {
			return err
		}
		return op.Save(ctx, tx, store)
	})
	return store, err
}

func updateStore(ctx context.Context, db *sql.DB, id int, input StoreInput, now time.Time) (Store, error) {
	var store Store
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		var archivedAt sql.NullInt64
		err := tx.QueryRowContext(ctx, "SELECT id,name,archived_at,created_at FROM partner_stores WHERE id=?", id).
			Scan(&store.ID, &store.Name, &archivedAt, &store.CreatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return httpapi.NotFoundError("Toko tidak ditemukan.")
		}
		if err != nil {
			return err
		}
		if strings.TrimSpace(input.Name) != "" {
			name, err := validateStoreName(input.Name)
			if err != nil {
				return err
			}
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM partner_stores WHERE lower(name)=lower(?) AND id<>?)", name, id).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return conflict("Toko dengan nama itu sudah ada.")
			}
			store.Name = name
		}
		archived := archivedAt.Valid
		if input.Archived != nil {
			archived = *input.Archived
		}
		var archivedValue any
		if archived {
			if archivedAt.Valid {
				archivedValue = archivedAt.Int64
			} else {
				archivedValue = now.Unix()
			}
		}
		store.Archived = archived
		store.UpdatedAt = now.Unix()
		// Snapshot nama toko pada barang lama tidak diubah.
		_, err = tx.ExecContext(ctx, "UPDATE partner_stores SET name=?,archived_at=?,updated_at=? WHERE id=?",
			store.Name, archivedValue, now.Unix(), id)
		return err
	})
	return store, err
}

type ItemPage struct {
	Items      []orders.SynergyItem `json:"items"`
	NextCursor string               `json:"next_cursor,omitempty"`
	Total      int                  `json:"total"`
}

// Cursor keyset memakai kolom imutabel (store_id, id) agar perpanjangan
// keep_until atau rename toko di tengah paging tidak menggandakan atau
// melewatkan baris (R02).
type itemCursor struct {
	StoreID int `json:"sid"`
	ID      int `json:"i"`
}

func encodeItemCursor(item orders.SynergyItem) string {
	body, _ := json.Marshal(itemCursor{StoreID: item.StoreID, ID: item.ID})
	return base64.RawURLEncoding.EncodeToString(body)
}

func parseItemCursor(raw string) (itemCursor, error) {
	body, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return itemCursor{}, httpapi.InputError("Posisi halaman Sinergi tidak valid.")
	}
	var cursor itemCursor
	if err := json.Unmarshal(body, &cursor); err != nil || cursor.StoreID <= 0 || cursor.ID <= 0 {
		return itemCursor{}, httpapi.InputError("Posisi halaman Sinergi tidak valid.")
	}
	return cursor, nil
}

func listItems(ctx context.Context, db *sql.DB, view string, storeID int, cursorRaw string, limit int, now time.Time) (ItemPage, error) {
	tests := []string{"1=1"}
	var args []any
	switch view {
	case "active":
		// Kewajiban ambil/retur fisik dari barang batal tetap terlihat sampai kembali ke toko.
		tests = append(tests, "(s.fulfillment_status IN ('keep','reserved','picked_up','return_pending') OR s.physical_status IN ('awaiting_return_pickup','picked_up_for_return'))")
	case "pickup":
		// Checklist ambil: menunggu diambil dari toko, plus batal yang tetap harus diambil.
		tests = append(tests, "(s.fulfillment_status IN ('keep','reserved') OR s.physical_status='awaiting_return_pickup')")
	case "pending":
		tests = append(tests, "s.fulfillment_status IN ('keep','reserved','picked_up') AND o.status IN ('keep','prepared') AND (o.keep_extension_count=1 OR o.keep_until<=?)")
		args = append(args, now.Unix())
	case "returns":
		tests = append(tests, "(s.fulfillment_status='return_pending' OR s.physical_status IN ('awaiting_return_pickup','picked_up_for_return'))")
	case "history":
		tests = append(tests, "s.fulfillment_status IN ('delivered','cancelled','returned')")
	case "all":
	default:
		return ItemPage{}, httpapi.InputError("Tampilan Sinergi tidak valid.")
	}
	if storeID > 0 {
		tests = append(tests, "s.store_id=?")
		args = append(args, storeID)
	}
	where := strings.Join(tests, " AND ")
	// Total dan halaman dari snapshot sama agar indikator sisa jujur.
	conn, release, err := database.ReadSnapshot(ctx, db)
	if err != nil {
		return ItemPage{}, err
	}
	defer release()
	page := ItemPage{Items: []orders.SynergyItem{}}
	if err := conn.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM synergy_items s JOIN orders o ON o.id=s.order_id WHERE "+where,
		args...).Scan(&page.Total); err != nil {
		return ItemPage{}, err
	}
	pageTests := append([]string{}, tests...)
	pageArgs := append([]any{}, args...)
	if cursorRaw != "" {
		cursor, err := parseItemCursor(cursorRaw)
		if err != nil {
			return ItemPage{}, err
		}
		pageTests = append(pageTests, "(s.store_id>? OR (s.store_id=? AND s.id>?))")
		pageArgs = append(pageArgs, cursor.StoreID, cursor.StoreID, cursor.ID)
	}
	pageArgs = append(pageArgs, limit+1)
	rows, err := conn.QueryContext(ctx, "SELECT "+orders.SynergyColumnsForList()+
		" FROM synergy_items s JOIN orders o ON o.id=s.order_id WHERE "+
		strings.Join(pageTests, " AND ")+" ORDER BY s.store_id, s.id LIMIT ?", pageArgs...)
	if err != nil {
		return ItemPage{}, err
	}
	defer rows.Close()
	for rows.Next() {
		item, err := orders.ScanSynergyItem(rows)
		if err != nil {
			return ItemPage{}, err
		}
		page.Items = append(page.Items, item)
	}
	if err := rows.Err(); err != nil {
		return ItemPage{}, err
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		page.NextCursor = encodeItemCursor(page.Items[len(page.Items)-1])
	}
	return page, nil
}

type ItemAction struct {
	Action          string `json:"action"`
	SharePrice      *int64 `json:"share_price,omitempty"`
	DeductionPerPcs *int64 `json:"deduction_per_pcs,omitempty"`
	ClearDeduction  bool   `json:"clear_deduction,omitempty"`
	// Expected adalah nilai yang dilihat pengguna saat mulai mengubah. Kosong
	// hanya dari aplikasi versi lama.
	Expected     *PriceExpectation          `json:"expected,omitempty"`
	Reason       string                     `json:"reason,omitempty"`
	ReturnMethod string                     `json:"return_method,omitempty"`
	Payments     []orders.PaymentEntryInput `json:"payments,omitempty"`
	// StorePayments pengembalian uang aktual dari toko, terpisah dari refund pelanggan.
	StorePayments []orders.PaymentEntryInput `json:"store_payments,omitempty"`
}

type PriceExpectation struct {
	SharePrice      *int64 `json:"share_price,omitempty"`
	DeductionPerPcs *int64 `json:"deduction_per_pcs,omitempty"`
}

func sameAmount(a, b *int64) bool {
	return (a == nil) == (b == nil) && (a == nil || *a == *b)
}

func amountLabel(v *int64) string {
	if v == nil {
		return "kosong"
	}
	return fmt.Sprintf("Rp%d", *v)
}

type ItemReceipt struct {
	ID int `json:"id"`
}

type itemState struct {
	orders.SynergyItem
	OrderPaymentStatus string
	NetPaid            int64
	OrderTotal         int64
	OrderRevision      int64
}

func loadItem(ctx context.Context, tx *sql.Tx, id int) (itemState, error) {
	var state itemState
	var share, deduction sql.NullInt64
	var extended int
	err := tx.QueryRowContext(ctx, `SELECT s.id,s.order_id,s.store_id,s.store_name,s.item_name,s.variant_label,
		s.quantity,s.share_price,s.deduction_per_pcs,s.fulfillment_status,s.physical_status,s.settlement_status,
		s.created_at,s.updated_at,o.customer_name,o.status,o.payment_status,o.keep_until,o.keep_extension_count,
		o.revision,o.subtotal+o.shipping_fee,
		COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
		- COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
		FROM synergy_items s JOIN orders o ON o.id=s.order_id WHERE s.id=?`, id).Scan(
		&state.ID, &state.OrderID, &state.StoreID, &state.StoreName, &state.ItemName, &state.VariantLabel,
		&state.Quantity, &share, &deduction, &state.FulfillmentStatus, &state.PhysicalStatus,
		&state.SettlementStatus, &state.CreatedAt, &state.UpdatedAt, &state.CustomerName,
		&state.OrderStatus, &state.PaymentStatus, &state.KeepUntil, &extended,
		&state.OrderRevision, &state.OrderTotal, &state.NetPaid)
	if errors.Is(err, sql.ErrNoRows) {
		return state, httpapi.NotFoundError("Barang Sinergi tidak ditemukan.")
	}
	if err != nil {
		return state, err
	}
	state.OrderPaymentStatus = state.PaymentStatus
	if share.Valid {
		state.SharePrice = &share.Int64
	}
	if deduction.Valid {
		state.DeductionPerPcs = &deduction.Int64
	}
	return state, nil
}

func addEvent(ctx context.Context, tx *sql.Tx, itemID int, kind, detail string, now time.Time) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO synergy_events(synergy_item_id,kind,detail,created_at) VALUES(?,?,?,?)",
		itemID, kind, detail, now.Unix())
	return err
}

// Setelah aksi Sinergi, kesiapan dan subtotal pesanan diselaraskan dan
// revisi naik agar tampilan lama tidak menimpa perubahan.
func syncOrder(ctx context.Context, tx *sql.Tx, orderID int, now time.Time) error {
	var status string
	if err := tx.QueryRowContext(ctx, "SELECT status FROM orders WHERE id=?", orderID).Scan(&status); err != nil {
		return err
	}
	subtotal, _, err := orders.OrderSubtotalTx(ctx, tx, orderID)
	if err != nil {
		return err
	}
	var shippingFee, paid, refunded, compensation int64
	if err := tx.QueryRowContext(ctx, `SELECT shipping_fee,
		COALESCE((SELECT SUM(amount) FROM order_payments WHERE order_id=? AND kind='payment'),0),
		COALESCE((SELECT SUM(amount) FROM order_payments WHERE order_id=? AND kind='refund'),0),
		compensation_amount
		FROM orders WHERE id=?`, orderID, orderID, orderID).Scan(&shippingFee, &paid, &refunded, &compensation); err != nil {
		return err
	}
	if status == "keep" || status == "prepared" {
		var activeItems int
		if err := tx.QueryRowContext(ctx, `SELECT
			COALESCE((SELECT SUM(quantity) FROM order_items WHERE order_id=?),0) +
			COALESCE((SELECT SUM(quantity) FROM synergy_items WHERE order_id=?
				AND fulfillment_status NOT IN ('cancelled','returned')),0)`, orderID, orderID).Scan(&activeItems); err != nil {
			return err
		}
		if activeItems == 0 {
			// Jangan tutup pesanan menjadi cancelled secara ireversibel bila masih
			// ada dana bersih (mis. ongkir pesanan belum dikirim) yang belum
			// diselesaikan; pertahankan status keep agar refund/batal lanjutan
			// tetap dapat dicatat (NEW05A).
			if paid-refunded == 0 {
				status = "cancelled"
			} else {
				status = "keep"
			}
		} else {
			status, err = orders.RefreshPreparedStatus(ctx, tx, orderID)
			if err != nil {
				return err
			}
		}
	}
	compensation = orders.ClampCompensation(compensation, subtotal+shippingFee, paid-refunded)
	paymentStatus := "unpaid"
	switch {
	case (status == "cancelled" || status == "completed") && refunded > 0 && paid-refunded == 0:
		paymentStatus = "refunded"
	case subtotal+shippingFee > 0 && paid-refunded+compensation >= subtotal+shippingFee:
		paymentStatus = "paid"
	}
	_, err = tx.ExecContext(ctx, `UPDATE orders SET subtotal=?,status=?,payment_status=?,compensation_amount=?,updated_at=?,revision=revision+1 WHERE id=?`,
		subtotal, status, paymentStatus, compensation, now.Unix(), orderID)
	return err
}

func validateEntries(entries []orders.PaymentEntryInput, requireReference bool) (int64, error) {
	if len(entries) == 0 || len(entries) > 10 {
		return 0, httpapi.InputError("Pilih antara 1 dan 10 sumber dana.")
	}
	seen := map[int]bool{}
	var total int64
	for i := range entries {
		entry := &entries[i]
		entry.Reference = strings.TrimSpace(entry.Reference)
		if entry.AccountID <= 0 || entry.Amount <= 0 || entry.Amount > maxAmount || seen[entry.AccountID] {
			return 0, httpapi.InputError("Sumber atau nominal dana tidak valid.")
		}
		if utf8.RuneCountInString(entry.Reference) > 100 || (requireReference && entry.Reference == "") {
			return 0, httpapi.InputError("Referensi wajib diisi, maksimal 100 karakter.")
		}
		if total > maxAmount-entry.Amount {
			return 0, httpapi.InputError("Total dana melebihi batas.")
		}
		seen[entry.AccountID] = true
		total += entry.Amount
	}
	return total, nil
}

func itemAction(ctx context.Context, db *sql.DB, id int, action ItemAction, op database.Operation, now time.Time) (ItemReceipt, error) {
	reason := strings.TrimSpace(action.Reason)
	if utf8.RuneCountInString(reason) > 300 {
		return ItemReceipt{}, httpapi.InputError("Alasan maksimal 300 karakter.")
	}
	receipt := ItemReceipt{ID: id}
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		state, err := loadItem(ctx, tx, id)
		if err != nil {
			return err
		}
		reportTracker, err := reportlog.Begin(ctx, tx, state.OrderID)
		if err != nil {
			return fmt.Errorf("report log begin: %w", err)
		}
		detail := reason
		switch action.Action {
		case "set_price":
			if state.SettlementStatus != "unsettled" || state.FulfillmentStatus == "cancelled" || state.FulfillmentStatus == "returned" {
				return conflict("Harga barang yang sudah disetor, batal, atau retur tidak dapat diubah.")
			}
			if action.Expected != nil && !sameAmount(action.Expected.SharePrice, state.SharePrice) {
				return conflict(fmt.Sprintf("Harga share sudah diubah menjadi %s. Buka ulang Harga & potongan sebelum menyimpan.", amountLabel(state.SharePrice)))
			}
			if action.SharePrice == nil || *action.SharePrice <= 0 || *action.SharePrice > maxAmount/int64(state.Quantity) {
				return httpapi.InputError("Harga share per pcs wajib lebih dari Rp0.")
			}
			if state.DeductionPerPcs != nil && *state.DeductionPerPcs > *action.SharePrice {
				return httpapi.InputError("Harga share tidak boleh di bawah potongan yang sudah tercatat.")
			}
			// Harga tidak boleh berubah setelah ada pembayaran agar tagihan
			// yang sudah dibayar tidak bergeser diam-diam.
			if state.NetPaid > 0 && (state.SharePrice == nil || *state.SharePrice != *action.SharePrice) {
				return conflict("Harga share tidak dapat diubah setelah ada pembayaran. Gunakan refund koreksi bila perlu.")
			}
			if _, err := tx.ExecContext(ctx, "UPDATE synergy_items SET share_price=?,updated_at=? WHERE id=?",
				*action.SharePrice, now.Unix(), id); err != nil {
				return err
			}
			detail = fmt.Sprintf("Harga share Rp%d/pcs", *action.SharePrice)
		case "set_deduction":
			if state.SettlementStatus != "unsettled" || state.FulfillmentStatus == "cancelled" || state.FulfillmentStatus == "returned" {
				return conflict("Potongan barang yang sudah disetor, batal, atau retur tidak dapat diubah.")
			}
			if action.Expected != nil && !sameAmount(action.Expected.DeductionPerPcs, state.DeductionPerPcs) {
				return conflict(fmt.Sprintf("Potongan sudah diubah menjadi %s. Buka ulang Harga & potongan sebelum menyimpan.", amountLabel(state.DeductionPerPcs)))
			}
			if action.ClearDeduction {
				if _, err := tx.ExecContext(ctx, "UPDATE synergy_items SET deduction_per_pcs=NULL,updated_at=? WHERE id=?", now.Unix(), id); err != nil {
					return err
				}
				detail = "Potongan dikosongkan"
				break
			}
			if action.DeductionPerPcs == nil || *action.DeductionPerPcs < 0 || *action.DeductionPerPcs > maxAmount/int64(state.Quantity) {
				return httpapi.InputError("Potongan per pcs tidak valid.")
			}
			if state.SharePrice != nil && *action.DeductionPerPcs > *state.SharePrice {
				return httpapi.InputError("Potongan tidak boleh melebihi harga share.")
			}
			if _, err := tx.ExecContext(ctx, "UPDATE synergy_items SET deduction_per_pcs=?,updated_at=? WHERE id=?",
				*action.DeductionPerPcs, now.Unix(), id); err != nil {
				return err
			}
			detail = fmt.Sprintf("Potongan Rp%d/pcs", *action.DeductionPerPcs)
		case "reserve":
			if state.FulfillmentStatus != "keep" {
				return conflict("Barang sudah disisihkan atau tidak lagi aktif.")
			}
			if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET fulfillment_status='reserved',
				physical_status='set_aside',updated_at=? WHERE id=? AND fulfillment_status='keep'`, now.Unix(), id); err != nil {
				return err
			}
			detail = "Disisihkan toko asal"
		case "pickup":
			if state.FulfillmentStatus != "keep" && state.FulfillmentStatus != "reserved" {
				return conflict("Barang ini tidak sedang menunggu diambil.")
			}
			if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET fulfillment_status='picked_up',
				physical_status='picked_up',picked_at=?,updated_at=? WHERE id=? AND fulfillment_status IN ('keep','reserved')`,
				now.Unix(), now.Unix(), id); err != nil {
				return err
			}
			detail = "Sudah diambil dari toko asal"
		case "deliver":
			// Serah terima normal lewat selesai pesanan; aksi ini untuk
			// barang tambahan pada pesanan yang sudah selesai.
			if state.FulfillmentStatus != "picked_up" || state.OrderStatus != "completed" {
				return conflict("Barang diserahkan lewat serah terima pesanan.")
			}
			if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET fulfillment_status='delivered',
				physical_status='with_customer',delivered_at=?,updated_at=? WHERE id=?`,
				now.Unix(), now.Unix(), id); err != nil {
				return err
			}
			detail = "Diserahkan ke pelanggan"
		case "cancel":
			if state.SettlementStatus != "unsettled" {
				return conflict("Barang yang sudah disetor tidak dibatalkan; gunakan retur.")
			}
			if state.FulfillmentStatus != "keep" && state.FulfillmentStatus != "reserved" && state.FulfillmentStatus != "picked_up" {
				return conflict("Barang ini tidak dapat dibatalkan pada status sekarang.")
			}
			// Kelebihan bayar setelah barang keluar dari tagihan wajib
			// direfund dalam transaksi yang sama.
			var shareTotal int64
			if state.SharePrice != nil {
				shareTotal = *state.SharePrice * int64(state.Quantity)
			}
			requiredRefund := state.NetPaid - (state.OrderTotal - shareTotal)
			if requiredRefund < 0 {
				requiredRefund = 0
			}
			if requiredRefund > 0 {
				sum, err := validateEntries(action.Payments, true)
				if err != nil {
					return err
				}
				if sum != requiredRefund {
					return conflict(fmt.Sprintf("Pembatalan ini wajib refund Rp%d ke pelanggan.", requiredRefund))
				}
				refundReason := reason
				if refundReason == "" {
					refundReason = "Pembatalan barang Sinergi"
				}
				if err := orders.RecordRefundEntries(ctx, tx, state.OrderID, action.Payments, refundReason, now); err != nil {
					return err
				}
			} else if len(action.Payments) > 0 {
				return conflict("Tidak ada kelebihan bayar untuk direfund.")
			}
			physical := state.PhysicalStatus
			if physical == "set_aside" {
				// Batal setelah disisihkan di toko tetap diambil lalu dikembalikan.
				physical = "awaiting_return_pickup"
			} else if physical == "picked_up" {
				// Barang sudah diambil dari toko: langsung masuk antrean pengembalian.
				physical = "picked_up_for_return"
			}
			if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET fulfillment_status='cancelled',
				physical_status=?,cancelled_at=?,updated_at=? WHERE id=?`, physical, now.Unix(), now.Unix(), id); err != nil {
				return err
			}
			if detail == "" {
				detail = "Dibatalkan"
			}
		case "return_pickup":
			if state.PhysicalStatus != "awaiting_return_pickup" {
				return conflict("Barang ini tidak menunggu diambil untuk dikembalikan.")
			}
			if _, err := tx.ExecContext(ctx, "UPDATE synergy_items SET physical_status='picked_up_for_return',updated_at=? WHERE id=?",
				now.Unix(), id); err != nil {
				return err
			}
			detail = "Diambil untuk dikembalikan ke toko asal"
		case "return_to_store":
			if state.PhysicalStatus != "picked_up_for_return" && state.FulfillmentStatus != "return_pending" {
				return conflict("Barang belum siap dikembalikan ke toko asal.")
			}
			if state.FulfillmentStatus == "return_pending" {
				return conflict("Retur pelanggan dikonfirmasi lewat aksi retur agar setoran/kredit tercatat.")
			}
			if _, err := tx.ExecContext(ctx, `UPDATE synergy_items SET physical_status='returned_to_store',
				returned_at=?,updated_at=? WHERE id=?`, now.Unix(), now.Unix(), id); err != nil {
				return err
			}
			detail = "Sudah dikembalikan ke toko asal"
		case "return_request":
			if state.FulfillmentStatus != "delivered" {
				return conflict("Retur hanya untuk barang yang sudah diserahkan.")
			}
			if _, err := tx.ExecContext(ctx, "UPDATE synergy_items SET fulfillment_status='return_pending',updated_at=? WHERE id=?",
				now.Unix(), id); err != nil {
				return err
			}
			detail = "Retur diajukan"
		case "return_confirm":
			if state.FulfillmentStatus != "return_pending" && state.FulfillmentStatus != "delivered" {
				return conflict("Retur hanya untuk barang yang sudah diserahkan.")
			}
			if err := confirmReturn(ctx, tx, state, action, reason, now); err != nil {
				return err
			}
			detail = "Retur terkonfirmasi"
			if reason != "" {
				detail += " · " + reason
			}
		default:
			return httpapi.InputError("Aksi barang Sinergi tidak valid.")
		}
		if err := addEvent(ctx, tx, id, action.Action, detail, now); err != nil {
			return err
		}
		if err := syncOrder(ctx, tx, state.OrderID, now); err != nil {
			return err
		}
		if err := reportTracker.Commit(ctx, tx); err != nil {
			return fmt.Errorf("report log commit: %w", err)
		}
		return op.Save(ctx, tx, receipt)
	})
	return receipt, err
}

// Retur terkonfirmasi mengeluarkan barang dari tagihan. Setelah settlement
// toko memilih kembalikan uang aktual atau kredit settlement berikutnya.
func confirmReturn(ctx context.Context, tx *sql.Tx, state itemState, action ItemAction, reason string, now time.Time) error {
	if state.SharePrice == nil {
		return conflict("Harga share belum lengkap; lengkapi dulu sebelum retur.")
	}
	shareTotal := *state.SharePrice * int64(state.Quantity)
	requiredRefund := state.NetPaid - (state.OrderTotal - shareTotal)
	if requiredRefund < 0 {
		requiredRefund = 0
	}
	if requiredRefund > 0 {
		sum, err := validateEntries(action.Payments, true)
		if err != nil {
			return err
		}
		if sum != requiredRefund {
			return conflict(fmt.Sprintf("Retur ini wajib refund Rp%d ke pelanggan.", requiredRefund))
		}
		refundReason := reason
		if refundReason == "" {
			refundReason = "Retur barang Sinergi"
		}
		if err := orders.RecordRefundEntries(ctx, tx, state.OrderID, action.Payments, refundReason, now); err != nil {
			return err
		}
	} else if len(action.Payments) > 0 {
		return conflict("Tidak ada kelebihan bayar untuk direfund.")
	}

	settlementStatus := state.SettlementStatus
	if state.SettlementStatus == "settled" {
		var due int64
		err := tx.QueryRowContext(ctx, "SELECT due_amount FROM settlement_items WHERE synergy_item_id=?", state.ID).Scan(&due)
		if err != nil {
			return err
		}
		switch {
		case due == 0:
			// Setoran Rp0 tidak menghasilkan uang/kredit; retur tetap
			// harus bisa selesai tanpa catatan kas palsu.
			if len(action.StorePayments) > 0 {
				return conflict("Setoran barang ini Rp0; tidak ada pengembalian uang toko yang dicatat.")
			}
			if action.ReturnMethod != "" && action.ReturnMethod != "cash" && action.ReturnMethod != "credit" {
				return httpapi.InputError("Pilih cara pengembalian toko: uang kembali atau kredit berikutnya.")
			}
		case action.ReturnMethod == "credit":
			if _, err := tx.ExecContext(ctx, `INSERT INTO store_credits(store_id,synergy_item_id,amount,remaining,reason,created_at)
				VALUES(?,?,?,?,?,?)`, state.StoreID, state.ID, due, due, reason, now.Unix()); err != nil {
				return err
			}
			settlementStatus = "credit"
		case action.ReturnMethod == "cash":
			// Uang aktual dari toko masuk buku kas; bukan kredit.
			entries := action.StorePayments
			sum, err := validateEntries(entries, true)
			if err != nil {
				return err
			}
			if sum != due {
				return conflict(fmt.Sprintf("Pengembalian uang toko harus sama dengan setoran barang Rp%d.", due))
			}
			for _, entry := range entries {
				label, method, err := finance.AccountTx(ctx, tx, entry.AccountID)
				if err != nil {
					return err
				}
				var entryID int
				err = tx.QueryRowContext(ctx, `INSERT INTO finance_entries(direction,category,amount,account_id,
					account_label,method,occurred_at,note,source_kind,source_id,source_key,created_at)
					VALUES('in','store_refund',?,?,?,?,?,?, 'store_refund',?,?,?) RETURNING id`,
					entry.Amount, entry.AccountID, label, method, now.Unix(),
					"Pengembalian toko "+state.StoreName+" · "+state.ItemName,
					state.ID, "store_refund:"+strconv.Itoa(state.ID)+":"+strconv.Itoa(entry.AccountID), now.Unix()).Scan(&entryID)
				if err != nil {
					return err
				}
			}
			settlementStatus = "cash_refunded"
		default:
			return httpapi.InputError("Pilih cara pengembalian toko: uang kembali atau kredit berikutnya.")
		}
	} else if action.ReturnMethod != "" {
		return conflict("Barang belum disetor; tidak ada pengembalian toko yang dicatat.")
	}
	_, err := tx.ExecContext(ctx, `UPDATE synergy_items SET fulfillment_status='returned',
		physical_status='returned_to_store',settlement_status=?,returned_at=?,updated_at=? WHERE id=?`,
		settlementStatus, now.Unix(), now.Unix(), state.ID)
	return err
}

type BulkDeductionInput struct {
	ItemIDs         []int `json:"item_ids"`
	DeductionPerPcs int64 `json:"deduction_per_pcs"`
	// Urut sesuai ItemIDs; null berarti potongan belum diisi.
	ExpectedDeductions []*int64 `json:"expected_deductions,omitempty"`
}

func bulkDeduction(ctx context.Context, db *sql.DB, input BulkDeductionInput, op database.Operation, now time.Time) (ItemReceipt, error) {
	if len(input.ItemIDs) == 0 || len(input.ItemIDs) > 200 || input.DeductionPerPcs < 0 || input.DeductionPerPcs > maxAmount {
		return ItemReceipt{}, httpapi.InputError("Pilih barang dan potongan per pcs yang valid.")
	}
	if len(input.ExpectedDeductions) > 0 && len(input.ExpectedDeductions) != len(input.ItemIDs) {
		return ItemReceipt{}, httpapi.InputError("Daftar potongan yang ditinjau tidak lengkap.")
	}
	receipt := ItemReceipt{ID: len(input.ItemIDs)}
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		ordersTouched := map[int]bool{}
		reportTrackers := map[int]*reportlog.Tracker{}
		seen := map[int]bool{}
		for i, id := range input.ItemIDs {
			if seen[id] {
				return httpapi.InputError("Barang yang sama dipilih dua kali.")
			}
			seen[id] = true
			state, err := loadItem(ctx, tx, id)
			if err != nil {
				return err
			}
			if state.SettlementStatus != "unsettled" || state.FulfillmentStatus == "cancelled" || state.FulfillmentStatus == "returned" {
				return conflict(fmt.Sprintf("Potongan %s tidak dapat diubah pada status sekarang.", state.ItemName))
			}
			if len(input.ExpectedDeductions) > 0 && !sameAmount(input.ExpectedDeductions[i], state.DeductionPerPcs) {
				return conflict(fmt.Sprintf("Potongan %s sudah diubah menjadi %s. Periksa daftar terbaru sebelum menerapkan.", state.ItemName, amountLabel(state.DeductionPerPcs)))
			}
			if reportTrackers[state.OrderID] == nil {
				tracker, err := reportlog.Begin(ctx, tx, state.OrderID)
				if err != nil {
					return fmt.Errorf("report log begin: %w", err)
				}
				reportTrackers[state.OrderID] = tracker
			}
			if input.DeductionPerPcs > maxAmount/int64(state.Quantity) {
				return httpapi.InputError(fmt.Sprintf("Potongan %s terlalu besar.", state.ItemName))
			}
			if state.SharePrice != nil && input.DeductionPerPcs > *state.SharePrice {
				return httpapi.InputError(fmt.Sprintf("Potongan melebihi harga share %s.", state.ItemName))
			}
			if _, err := tx.ExecContext(ctx, "UPDATE synergy_items SET deduction_per_pcs=?,updated_at=? WHERE id=?",
				input.DeductionPerPcs, now.Unix(), id); err != nil {
				return err
			}
			if err := addEvent(ctx, tx, id, "set_deduction", fmt.Sprintf("Potongan massal Rp%d/pcs", input.DeductionPerPcs), now); err != nil {
				return err
			}
			ordersTouched[state.OrderID] = true
		}
		for orderID := range ordersTouched {
			if err := syncOrder(ctx, tx, orderID, now); err != nil {
				return err
			}
			if err := reportTrackers[orderID].Commit(ctx, tx); err != nil {
				return fmt.Errorf("report log commit: %w", err)
			}
		}
		return op.Save(ctx, tx, receipt)
	})
	return receipt, err
}

func Register(router *gin.Engine, db *sql.DB) {
	stores := router.Group("/api/synergy/stores")
	stores.GET("", func(c *gin.Context) {
		includeArchived := c.Query("archived") == "1"
		if !httpapi.OneOf(c.Query("archived"), "", "0", "1") {
			httpapi.WriteError(c, httpapi.InputError("Filter toko tidak valid."))
			return
		}
		result, err := listStores(c.Request.Context(), db, includeArchived)
		httpapi.Respond(c, http.StatusOK, gin.H{"stores": result}, err)
	})
	stores.POST("", func(c *gin.Context) {
		var input StoreInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		op, err := optionalOperation(c, "synergy:store:create", input)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := createStore(c.Request.Context(), db, input, op, time.Now())
		httpapi.Respond(c, http.StatusCreated, result, err)
	})
	stores.PATCH("/:store", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "store", "toko")
		if !ok {
			return
		}
		var input StoreInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := updateStore(c.Request.Context(), db, id, input, time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	stores.GET("/:store/settlement-preview", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "store", "toko")
		if !ok {
			return
		}
		result, err := settlementPreview(c.Request.Context(), db, id)
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	stores.GET("/:store/settlements", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "store", "toko")
		if !ok {
			return
		}
		cursor, limit, ok := pageParams(c, 50)
		if !ok {
			return
		}
		result, err := listSettlements(c.Request.Context(), db, id, cursor, limit)
		httpapi.Respond(c, http.StatusOK, result, err)
	})

	items := router.Group("/api/synergy/items")
	items.GET("", func(c *gin.Context) {
		view := c.DefaultQuery("view", "active")
		storeID := 0
		if raw := c.Query("store_id"); raw != "" {
			id, err := strconv.Atoi(raw)
			if err != nil || id <= 0 {
				httpapi.WriteError(c, httpapi.InputError("Filter toko tidak valid."))
				return
			}
			storeID = id
		}
		limit := 100
		if raw := c.Query("limit"); raw != "" {
			parsed, err := strconv.Atoi(raw)
			if err != nil || parsed < 1 || parsed > 500 {
				httpapi.WriteError(c, httpapi.InputError("Batas daftar Sinergi tidak valid."))
				return
			}
			limit = parsed
		}
		result, err := listItems(c.Request.Context(), db, view, storeID, c.Query("cursor"), limit, time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	items.POST("/bulk-deduction", func(c *gin.Context) {
		var input BulkDeductionInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		op, err := requiredOperation(c, "synergy:bulk-deduction", input)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := bulkDeduction(c.Request.Context(), db, input, op, time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	items.POST("/:item/actions", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "item", "barang Sinergi")
		if !ok {
			return
		}
		var input ItemAction
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		op, err := requiredOperation(c, fmt.Sprintf("synergy:item:%d", id), input)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := itemAction(c.Request.Context(), db, id, input, op, time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	})

	router.POST("/api/synergy/settlements", func(c *gin.Context) {
		var input SettlementInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		op, err := requiredOperation(c, "synergy:settlement", input)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := createSettlement(c.Request.Context(), db, input, op, time.Now())
		httpapi.Respond(c, http.StatusCreated, result, err)
	})
}

func requiredOperation(c *gin.Context, scope string, input any) (database.Operation, error) {
	if c.GetHeader("Idempotency-Key") == "" {
		return database.Operation{}, httpapi.InputError("Kunci pengiriman wajib diisi.")
	}
	return httpapi.Operation(c, scope, input, map[int]string{})
}

// Kunci opsional untuk buat toko/rekening: klien lama tanpa kunci tetap
// jalan, retry berkunci yang sama memutar ulang hasil pertama.
func optionalOperation(c *gin.Context, scope string, input any) (database.Operation, error) {
	if c.GetHeader("Idempotency-Key") == "" {
		return database.Operation{}, nil
	}
	return httpapi.Operation(c, scope, input, map[int]string{})
}

// Cursor id menurun untuk riwayat settlement.
func pageParams(c *gin.Context, defaultLimit int) (int, int, bool) {
	cursor := 0
	if raw := c.Query("cursor"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			httpapi.WriteError(c, httpapi.InputError("Posisi halaman tidak valid."))
			return 0, 0, false
		}
		cursor = parsed
	}
	limit := defaultLimit
	if raw := c.Query("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 500 {
			httpapi.WriteError(c, httpapi.InputError("Batas daftar tidak valid."))
			return 0, 0, false
		}
		limit = parsed
	}
	return cursor, limit, true
}
