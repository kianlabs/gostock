package orders

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/inventory"
)

// Barang Sinergi tidak masuk katalog dan tidak menyentuh stok sendiri.
type SynergyInput struct {
	StoreID         int    `json:"store_id"`
	ItemName        string `json:"item_name"`
	VariantLabel    string `json:"variant_label,omitempty"`
	Quantity        int    `json:"quantity"`
	SharePrice      *int64 `json:"share_price,omitempty"`
	DeductionPerPcs *int64 `json:"deduction_per_pcs,omitempty"`
}

type SynergyItem struct {
	ID                   int    `json:"id"`
	OrderID              int    `json:"order_id"`
	StoreID              int    `json:"store_id"`
	StoreName            string `json:"store_name"`
	ItemName             string `json:"item_name"`
	VariantLabel         string `json:"variant_label,omitempty"`
	Quantity             int    `json:"quantity"`
	SharePrice           *int64 `json:"share_price,omitempty"`
	DeductionPerPcs      *int64 `json:"deduction_per_pcs,omitempty"`
	FulfillmentStatus    string `json:"fulfillment_status"`
	PhysicalStatus       string `json:"physical_status"`
	PaymentStatus        string `json:"payment_status"`
	SettlementStatus     string `json:"settlement_status"`
	ShareTotal           *int64 `json:"share_total,omitempty"`
	DeductionTotal       *int64 `json:"deduction_total,omitempty"`
	SettlementDue        *int64 `json:"settlement_due,omitempty"`
	CustomerName         string `json:"customer_name,omitempty"`
	OrderStatus          string `json:"order_status,omitempty"`
	KeepUntil            int64  `json:"keep_until,omitempty"`
	KeepExtended         bool   `json:"keep_extended,omitempty"`
	OrderTotalAmount     int64  `json:"order_total_amount,omitempty"`
	OrderNetPaid         int64  `json:"order_net_paid,omitempty"`
	CancelRefundRequired int64  `json:"cancel_refund_required,omitempty"`
	CreatedAt            int64  `json:"created_at"`
	UpdatedAt            int64  `json:"updated_at"`
}

func validateSynergyInputs(inputs []SynergyInput) error {
	for i := range inputs {
		input := &inputs[i]
		input.ItemName = strings.Join(strings.Fields(input.ItemName), " ")
		input.VariantLabel = strings.TrimSpace(input.VariantLabel)
		if input.StoreID <= 0 || input.ItemName == "" || utf8.RuneCountInString(input.ItemName) > 120 ||
			utf8.RuneCountInString(input.VariantLabel) > 80 ||
			input.Quantity <= 0 || input.Quantity > inventory.MaxValue {
			return httpapi.InputError("Toko asal, nama barang, dan jumlah pcs Sinergi wajib valid.")
		}
		if input.SharePrice != nil && (*input.SharePrice <= 0 || *input.SharePrice > maxOrderTotal/int64(input.Quantity)) {
			return httpapi.InputError("Harga share per pcs tidak valid.")
		}
		if input.DeductionPerPcs != nil && (*input.DeductionPerPcs < 0 || *input.DeductionPerPcs > maxOrderTotal/int64(input.Quantity)) {
			return httpapi.InputError("Potongan per pcs tidak valid.")
		}
		if input.SharePrice != nil && input.DeductionPerPcs != nil && *input.DeductionPerPcs > *input.SharePrice {
			return httpapi.InputError("Potongan tidak boleh melebihi harga share.")
		}
	}
	return nil
}

func synergyKnownTotal(inputs []SynergyInput) (total int64, unknown bool, err error) {
	for _, input := range inputs {
		if input.SharePrice == nil {
			unknown = true
			continue
		}
		if *input.SharePrice > (maxOrderTotal-total)/int64(input.Quantity) {
			return 0, unknown, httpapi.InputError("Total harga melebihi batas.")
		}
		total += *input.SharePrice * int64(input.Quantity)
	}
	return total, unknown, nil
}

// insertSynergyItems menyimpan snapshot nama toko dan harga apa adanya.
func insertSynergyItems(ctx context.Context, tx *sql.Tx, orderID int, inputs []SynergyInput, now time.Time) (string, error) {
	var details []string
	for _, input := range inputs {
		var storeName string
		var archived sql.NullInt64
		err := tx.QueryRowContext(ctx, "SELECT name,archived_at FROM partner_stores WHERE id=?", input.StoreID).
			Scan(&storeName, &archived)
		if errors.Is(err, sql.ErrNoRows) {
			return "", orderConflict("Toko asal tidak ditemukan.")
		}
		if err != nil {
			return "", err
		}
		if archived.Valid {
			return "", orderConflict(fmt.Sprintf("Toko %s sudah diarsipkan. Aktifkan kembali untuk mencatat barang baru.", storeName))
		}
		var itemID int64
		err = tx.QueryRowContext(ctx, `INSERT INTO synergy_items(order_id,store_id,store_name,item_name,variant_label,
			quantity,share_price,deduction_per_pcs,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id`,
			orderID, input.StoreID, storeName, input.ItemName, input.VariantLabel, input.Quantity,
			input.SharePrice, input.DeductionPerPcs, now.Unix(), now.Unix()).Scan(&itemID)
		if err != nil {
			return "", err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO synergy_events(synergy_item_id,kind,detail,created_at) VALUES(?,'created',?,?)",
			itemID, storeName, now.Unix()); err != nil {
			return "", err
		}
		details = append(details, fmt.Sprintf("%s · %s +%d pcs (Sinergi)", storeName, input.ItemName, input.Quantity))
	}
	return strings.Join(details, "; "), nil
}

const synergyColumns = `s.id,s.order_id,s.store_id,s.store_name,s.item_name,s.variant_label,s.quantity,
	s.share_price,s.deduction_per_pcs,s.fulfillment_status,s.physical_status,s.settlement_status,
	s.created_at,s.updated_at,o.customer_name,o.status,o.payment_status,o.keep_until,o.keep_extension_count,
	o.subtotal+o.shipping_fee,
	COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
		- COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)`

func scanSynergyItem(row rowScanner) (SynergyItem, error) {
	var item SynergyItem
	var share, deduction sql.NullInt64
	var extended int
	err := row.Scan(&item.ID, &item.OrderID, &item.StoreID, &item.StoreName, &item.ItemName,
		&item.VariantLabel, &item.Quantity, &share, &deduction, &item.FulfillmentStatus,
		&item.PhysicalStatus, &item.SettlementStatus, &item.CreatedAt, &item.UpdatedAt,
		&item.CustomerName, &item.OrderStatus, &item.PaymentStatus, &item.KeepUntil, &extended,
		&item.OrderTotalAmount, &item.OrderNetPaid)
	if err != nil {
		return item, err
	}
	item.KeepExtended = extended == 1
	if share.Valid {
		value := share.Int64
		item.SharePrice = &value
		total := value * int64(item.Quantity)
		item.ShareTotal = &total
		// Perhitungan otoritatif refund bila barang ini dibatalkan/diretur:
		// kelebihan bayar bersih dibanding sisa tagihan setelah barang keluar.
		req := item.OrderNetPaid - (item.OrderTotalAmount - total)
		if req > 0 {
			item.CancelRefundRequired = req
		}
	}
	if deduction.Valid {
		value := deduction.Int64
		item.DeductionPerPcs = &value
		total := value * int64(item.Quantity)
		item.DeductionTotal = &total
	}
	if item.ShareTotal != nil && item.DeductionTotal != nil {
		due := *item.ShareTotal - *item.DeductionTotal
		item.SettlementDue = &due
	}
	return item, nil
}

func readSynergyItems(ctx context.Context, tx *sql.Tx, orderID int) ([]SynergyItem, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+synergyColumns+
		" FROM synergy_items s JOIN orders o ON o.id=s.order_id WHERE s.order_id=? ORDER BY s.id", orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []SynergyItem{}
	for rows.Next() {
		item, err := scanSynergyItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// Subtotal selalu dihitung dari snapshot barang sendiri + share yang
// sudah diketahui; barang batal/retur tidak lagi ditagihkan.
func orderSubtotalTx(ctx context.Context, tx *sql.Tx, orderID int) (subtotal int64, unknownPrice bool, err error) {
	err = tx.QueryRowContext(ctx, `SELECT
		COALESCE((SELECT SUM(quantity*unit_price) FROM order_items WHERE order_id=?),0) +
		COALESCE((SELECT SUM(quantity*share_price) FROM synergy_items
			WHERE order_id=? AND share_price IS NOT NULL
			AND fulfillment_status NOT IN ('cancelled','returned')),0),
		EXISTS(SELECT 1 FROM synergy_items WHERE order_id=? AND share_price IS NULL
			AND fulfillment_status NOT IN ('cancelled','returned'))`,
		orderID, orderID, orderID).Scan(&subtotal, &unknownPrice)
	return subtotal, unknownPrice, err
}

func requireKnownSynergyPrice(ctx context.Context, tx *sql.Tx, orderID int) error {
	var unknown bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM synergy_items
		WHERE order_id=? AND share_price IS NULL AND fulfillment_status NOT IN ('cancelled','returned'))`,
		orderID).Scan(&unknown); err != nil {
		return err
	}
	if unknown {
		return orderConflict("Harga share barang Sinergi belum dilengkapi. Isi harga dulu sebelum totalan atau pembayaran.")
	}
	return nil
}

// Barang Sinergi yang belum diambil menahan status siap pesanan.
func synergyBlocksPrepared(ctx context.Context, tx *sql.Tx, orderID int) (bool, error) {
	var blocked bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM synergy_items WHERE order_id=?
		AND fulfillment_status IN ('keep','reserved','return_pending'))`, orderID).Scan(&blocked)
	return blocked, err
}

// Pembungkus untuk paket Sinergi agar aturan pesanan tetap satu tempat.
func SynergyColumnsForList() string { return synergyColumns }

func ScanSynergyItem(row rowScanner) (SynergyItem, error) { return scanSynergyItem(row) }

func OrderSubtotalTx(ctx context.Context, tx *sql.Tx, orderID int) (int64, bool, error) {
	return orderSubtotalTx(ctx, tx, orderID)
}

func RefreshPreparedStatus(ctx context.Context, tx *sql.Tx, orderID int) (string, error) {
	return refreshPreparedStatus(ctx, tx, orderID)
}

// RecordRefundEntries mencatat refund pelanggan dari aksi Sinergi ke
// ledger yang sama dengan refund pesanan biasa.
func RecordRefundEntries(ctx context.Context, tx *sql.Tx, orderID int, entries []PaymentEntryInput, reason string, now time.Time) error {
	detail, _, err := recordPaymentEntries(ctx, tx, orderID, "refund", entries, reason, now)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO order_events(order_id,kind,detail,created_at) VALUES(?,?,?,?)",
		orderID, "refund", detail+" · "+reason, now.Unix())
	return err
}
