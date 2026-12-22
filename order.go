package main

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

const (
	maxOrderItems = 200
	maxOrderTotal = int64(9_007_199_254_740_991)
)

var warehouseTime = time.FixedZone("WIB", 7*60*60)

type OrderSelection struct {
	ExpectedSize      string `json:"expected_size,omitempty"`
	ExpectedUnitPrice *int64 `json:"expected_unit_price,omitempty"`
	VariantID         int    `json:"variant_id"`
	Quantity          int    `json:"quantity"`
}

type OrderInput struct {
	ConfirmedTotal *int64           `json:"confirmed_total,omitempty"`
	CustomerID     int              `json:"customer_id"`
	Owner          string           `json:"owner"`
	Channel        string           `json:"channel"`
	Address        string           `json:"delivery_address"`
	ShippingFee    int              `json:"shipping_fee"`
	Notes          string           `json:"notes"`
	PaymentStatus  string           `json:"payment_status"`
	PaymentMethod  string           `json:"payment_method"`
	KeepUntil      int64            `json:"keep_until"`
	FulfillmentAt  int64            `json:"fulfillment_at"`
	Items          []OrderSelection `json:"items"`
}

type OrderItem struct {
	ID            int    `json:"id"`
	VariantID     int    `json:"variant_id"`
	ModelName     string `json:"model_name"`
	MotifName     string `json:"motif_name"`
	HideMotifName bool   `json:"hide_motif_name,omitempty"`
	Size          string `json:"size"`
	Quantity      int    `json:"quantity"`
	UnitPrice     int64  `json:"unit_price"`
	PhotoURL      string `json:"photo_url"`
}

type Order struct {
	Revision      int64  `json:"revision"`
	ID            int    `json:"id"`
	CustomerID    int    `json:"customer_id"`
	CustomerName  string `json:"customer_name"`
	CustomerPhone string `json:"customer_phone"`
	Owner         string `json:"owner"`
	Channel       string `json:"channel"`
	Address       string `json:"delivery_address"`
	ShippingFee   int64  `json:"shipping_fee"`
	Notes         string `json:"notes"`
	Status        string `json:"status"`
	PaymentStatus string `json:"payment_status"`
	PaymentMethod string `json:"payment_method"`
	Subtotal      int64  `json:"subtotal"`
	Quantity      int64  `json:"quantity"`
	PhotoURL      string `json:"photo_url"`
	KeepUntil     int64  `json:"keep_until"`
	FulfillmentAt int64  `json:"fulfillment_at"`
	CreatedAt     int64  `json:"created_at"`
	UpdatedAt     int64  `json:"updated_at"`
}

type OrderDetail struct {
	Order
	Items     []OrderItem  `json:"items"`
	Events    []OrderEvent `json:"events"`
	ServerNow int64        `json:"server_now"`
}

type OrderEvent struct {
	Detail    string `json:"detail,omitempty"`
	Kind      string `json:"kind"`
	CreatedAt int64  `json:"created_at"`
}

type OrderAction struct {
	Reason           string           `json:"reason,omitempty"`
	Action           string           `json:"action"`
	RefundConfirmed  bool             `json:"refund_confirmed"`
	PaymentMethod    string           `json:"payment_method"`
	Items            []OrderSelection `json:"items"`
	PaidConfirmed    bool             `json:"paid_confirmed"`
	ItemID           int              `json:"item_id,omitempty"`
	RemoveQuantity   int              `json:"remove_quantity,omitempty"`
	Channel          string           `json:"channel,omitempty"`
	Address          *string          `json:"delivery_address,omitempty"`
	ShippingFee      *int             `json:"shipping_fee,omitempty"`
	Notes            *string          `json:"notes,omitempty"`
	FulfillmentAt    *int64           `json:"fulfillment_at,omitempty"`
	ExpectedRevision int64            `json:"expected_revision,omitempty"`
	ConfirmedTotal   *int64           `json:"confirmed_total,omitempty"`
}

type OrderReceipt struct {
	ID int `json:"id"`
}

func validateOrderItems(selections []OrderSelection) error {
	if len(selections) == 0 || len(selections) > maxOrderItems {
		return httpapi.InputError("Pilih antara 1 dan 200 ukuran pesanan.")
	}
	seen := make(map[int]bool, len(selections))
	for _, entry := range selections {
		if entry.VariantID <= 0 || entry.Quantity <= 0 || entry.Quantity > maxInventoryValue || seen[entry.VariantID] {
			return httpapi.InputError("Ukuran duplikat atau jumlah pesanan tidak valid.")
		}
		seen[entry.VariantID] = true
	}
	return nil
}

func validPaymentMethod(method string) bool { return method == "cash" || method == "transfer" }

func validateOrder(input *OrderInput) error {
	input.Address = strings.TrimSpace(input.Address)
	input.Notes = strings.TrimSpace(input.Notes)
	if input.CustomerID <= 0 || (input.Owner != "Kyan" && input.Owner != "Mama") {
		return httpapi.InputError("Pilih pelanggan dan pencatat pesanan.")
	}
	switch input.Channel {
	case "btc":
		input.Address, input.ShippingFee = "", 0
	case "courier", "direct":
		if input.Address == "" {
			return httpapi.InputError("Alamat penerimaan wajib diisi.")
		}
	default:
		return httpapi.InputError("Pilih cara penerimaan.")
	}
	if input.ShippingFee < 0 || input.ShippingFee > maxInventoryValue || utf8.RuneCountInString(input.Address) > 500 || utf8.RuneCountInString(input.Notes) > 500 {
		return httpapi.InputError("Ongkir, alamat, atau catatan tidak valid.")
	}
	if (input.PaymentStatus != "paid" && input.PaymentStatus != "unpaid") || !validPaymentMethod(input.PaymentMethod) {
		return httpapi.InputError("Pilih status dan metode pembayaran.")
	}
	return validateOrderItems(input.Items)
}

// Tinjau kembali pukul 15.00 WIB. Tenggat hanya mengubah tampilan, reservasi tetap aktif.
func orderSchedule(input OrderInput, now time.Time) (int64, int64, error) {
	keep, fulfillment := input.KeepUntil, input.FulfillmentAt
	local := now.In(warehouseTime)
	review := time.Date(local.Year(), local.Month(), local.Day(), 15, 0, 0, 0, warehouseTime)
	if !review.After(now) {
		review = review.AddDate(0, 0, 1)
	}
	if keep == 0 {
		keep = review.Unix()
	}
	if keep <= now.Unix() || keep > now.Add(24*time.Hour).Unix() {
		return 0, 0, httpapi.InputError("Batas keep harus dalam 24 jam ke depan.")
	}
	if fulfillment == 0 {
		fulfillment = keep
	}
	if err := validateFulfillment(fulfillment, now); err != nil {
		return 0, 0, err
	}
	return keep, fulfillment, nil
}

func validateFulfillment(fulfillment int64, now time.Time) error {
	if fulfillmentExpired(fulfillment, now.Unix()) {
		return httpapi.InputError("Jadwal penerimaan sudah kedaluwarsa. Pilih ulang tanggal.")
	}
	if fulfillment < now.Unix()-60 || fulfillment > now.In(warehouseTime).AddDate(1, 0, 0).Unix() {
		return httpapi.InputError("Jadwal penerimaan tidak valid.")
	}
	return nil
}

// Jadwal berlaku sampai akhir hari WIB yang dipilih. Setelah itu pengguna harus memilih ulang.
func fulfillmentExpired(fulfillment, now int64) bool {
	return time.Unix(fulfillment, 0).In(warehouseTime).Format("2006-01-02") <
		time.Unix(now, 0).In(warehouseTime).Format("2006-01-02")
}

func checkOrderTotal(confirmed *int64, actual int64, required bool) error {
	if confirmed == nil && !required {
		return nil
	}
	if confirmed == nil || *confirmed != actual {
		return orderConflict("Total belum dikonfirmasi atau berubah. Periksa kembali harga dan ongkir.")
	}
	return nil
}

func orderConflict(message string) error {
	return fmt.Errorf("%w: %s", database.ErrConflict, message)
}

// Validasi seluruh perubahan sebelum memperbarui pesanan dan menyusun rincian histori.
func (order *Order) editInfo(action OrderAction, now time.Time) (string, error) {
	nextChannel := order.Channel
	if action.Channel != "" {
		nextChannel = action.Channel
	}
	if nextChannel != "btc" && nextChannel != "courier" && nextChannel != "direct" {
		return "", httpapi.InputError("Pilih cara penerimaan.")
	}
	nextAddr := order.Address
	if action.Address != nil {
		nextAddr = strings.TrimSpace(*action.Address)
	}
	nextFee := order.ShippingFee
	if action.ShippingFee != nil {
		if *action.ShippingFee < 0 || *action.ShippingFee > maxInventoryValue {
			return "", httpapi.InputError("Ongkir tidak valid.")
		}
		nextFee = int64(*action.ShippingFee)
	}
	if nextChannel == "btc" {
		nextAddr, nextFee = "", 0
	} else if nextAddr == "" {
		return "", httpapi.InputError("Alamat penerimaan wajib diisi.")
	}
	nextNotes := order.Notes
	if action.Notes != nil {
		nextNotes = strings.TrimSpace(*action.Notes)
	}
	if utf8.RuneCountInString(nextAddr) > 500 || utf8.RuneCountInString(nextNotes) > 500 {
		return "", httpapi.InputError("Alamat atau catatan maksimal 500 karakter.")
	}
	if order.Subtotal > maxOrderTotal-nextFee {
		return "", httpapi.InputError("Total harga melebihi batas.")
	}
	nextFulfillment := order.FulfillmentAt
	if action.FulfillmentAt != nil && *action.FulfillmentAt != order.FulfillmentAt {
		candidate := *action.FulfillmentAt
		if err := validateFulfillment(candidate, now); err != nil {
			return "", err
		}
		nextFulfillment = candidate
	}
	if order.PaymentStatus == "paid" && nextFee != order.ShippingFee {
		return "", orderConflict("Ongkir tidak dapat diubah pada pesanan yang sudah lunas karena mengubah total tagihan.")
	}
	var changes []string
	if nextChannel != order.Channel {
		changes = append(changes, "penerimaan")
		if order.Status == "prepared" {
			order.Status = "keep"
		}
	}
	if nextAddr != order.Address {
		changes = append(changes, "alamat")
	}
	if nextFee != order.ShippingFee {
		changes = append(changes, "ongkir")
	}
	if nextFulfillment != order.FulfillmentAt {
		changes = append(changes, "jadwal")
	}
	if nextNotes != order.Notes {
		changes = append(changes, "catatan")
	}
	order.Channel, order.Address, order.ShippingFee, order.Notes, order.FulfillmentAt = nextChannel, nextAddr, nextFee, nextNotes, nextFulfillment
	if len(changes) == 0 {
		return "Tidak ada perubahan", nil
	}
	return "Diubah: " + strings.Join(changes, ", "), nil
}
