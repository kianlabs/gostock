package orders

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/inventory"
)

const (
	maxOrderItems = 200
	maxOrderTotal = int64(9_007_199_254_740_991)
)

var WIB = time.FixedZone("WIB", 7*60*60)

type OrderSelection struct {
	ExpectedSize      string `json:"expected_size,omitempty"`
	ExpectedUnitPrice *int64 `json:"expected_unit_price,omitempty"`
	VariantID         int    `json:"variant_id"`
	Quantity          int    `json:"quantity"`
}

type OrderInput struct {
	ConfirmedTotal *int64              `json:"confirmed_total,omitempty"`
	CustomerID     int                 `json:"customer_id"`
	Owner          string              `json:"owner"`
	Channel        string              `json:"channel"`
	Address        string              `json:"delivery_address"`
	ShippingFee    int                 `json:"shipping_fee"`
	Notes          string              `json:"notes"`
	PaymentStatus  string              `json:"payment_status"`
	PaymentMethod  string              `json:"payment_method"`
	Payments       []PaymentEntryInput `json:"payments,omitempty"`
	KeepUntil      int64               `json:"keep_until"`
	FulfillmentAt  int64               `json:"fulfillment_at"`
	Items          []OrderSelection    `json:"items"`
	SynergyItems   []SynergyInput      `json:"synergy_items,omitempty"`
	// SourceDeviceID berasal dari header X-Device-ID, bukan body, dan tidak
	// ikut sidik jari idempoten.
	SourceDeviceID string `json:"-"`
}

type OrderItem struct {
	ID            int    `json:"id"`
	VariantID     int    `json:"variant_id"`
	ModelName     string `json:"model_name"`
	MotifName     string `json:"motif_name"`
	HideMotifName bool   `json:"hide_motif_name,omitempty"`
	Size          string `json:"size"`
	Quantity      int    `json:"quantity"`
	// PreparedQuantity penuh berarti barang ini sudah disiapkan.
	PreparedQuantity int    `json:"prepared_quantity"`
	CreatedAt        int64  `json:"created_at"`
	UnitPrice        int64  `json:"unit_price"`
	PhotoURL         string `json:"photo_url"`
}

type Order struct {
	Revision          int64  `json:"revision"`
	ID                int    `json:"id"`
	CustomerID        int    `json:"customer_id"`
	CustomerName      string `json:"customer_name"`
	CustomerPhone     string `json:"customer_phone"`
	Owner             string `json:"owner"`
	Channel           string `json:"channel"`
	Address           string `json:"delivery_address"`
	ShippingFee       int64  `json:"shipping_fee"`
	Notes             string `json:"notes"`
	Status            string `json:"status"`
	PaymentStatus     string `json:"payment_status"`
	PaymentMethod     string `json:"payment_method"`
	Subtotal          int64  `json:"subtotal"`
	TotalAmount       int64  `json:"total_amount"`
	AmountPaid        int64  `json:"amount_paid"`
	AmountRefunded    int64  `json:"amount_refunded"`
	OutstandingAmount int64  `json:"outstanding_amount"`
	// CompensationAmount bagian refund yang tidak ditagih ulang karena barang
	// tetap di pelanggan. Selalu pilihan eksplisit, bukan tebakan nominal.
	CompensationAmount int64 `json:"compensation_amount,omitempty"`
	// RefundDue sisa kewajiban refund pada pesanan aktif tanpa barang.
	RefundDue       int64    `json:"refund_due,omitempty"`
	Quantity        int64    `json:"quantity"`
	SynergyQuantity int64    `json:"synergy_quantity"`
	StoreNames      []string `json:"store_names,omitempty"`
	// Harga share belum lengkap: total yang tampil belum final.
	HasUnknownPrice bool `json:"has_unknown_price"`
	// PreparedQuantity total pcs yang sudah disiapkan dari semua barang.
	PreparedQuantity int64  `json:"prepared_quantity"`
	PhotoURL         string `json:"photo_url"`
	KeepUntil        int64  `json:"keep_until"`
	// KeepInitialUntil batas awal; KeepUntil berubah setelah Pending.
	KeepInitialUntil   int64 `json:"keep_initial_until"`
	KeepExtendedAt     int64 `json:"keep_extended_at,omitempty"`
	KeepExtensionCount int   `json:"keep_extension_count"`
	FulfillmentAt      int64 `json:"fulfillment_at"`
	HandedOverAt       int64 `json:"handed_over_at,omitempty"`
	CreatedAt          int64 `json:"created_at"`
	UpdatedAt          int64 `json:"updated_at"`
}

type OrderDetail struct {
	Order
	Items        []OrderItem     `json:"items"`
	SynergyItems []SynergyItem   `json:"synergy_items"`
	Events       []OrderEvent    `json:"events"`
	Payments     []PaymentRecord `json:"payments"`
	ServerNow    int64           `json:"server_now"`
}

type OrderEvent struct {
	Detail    string `json:"detail,omitempty"`
	Kind      string `json:"kind"`
	CreatedAt int64  `json:"created_at"`
}

type OrderAction struct {
	Reason          string              `json:"reason,omitempty"`
	Action          string              `json:"action"`
	RefundConfirmed bool                `json:"refund_confirmed"`
	PaymentMethod   string              `json:"payment_method"`
	Items           []OrderSelection    `json:"items"`
	SynergyItems    []SynergyInput      `json:"synergy_items,omitempty"`
	PaidConfirmed   bool                `json:"paid_confirmed,omitempty"`
	Payments        []PaymentEntryInput `json:"payments,omitempty"`
	RefundReason    string              `json:"refund_reason,omitempty"`
	// RefundKind wajib untuk refund sebagian pada pesanan lunas yang sudah
	// diserahkan: compensation (tagihan tetap lunas) atau correction (sisa dibuka).
	RefundKind     string `json:"refund_kind,omitempty"`
	ItemID         int    `json:"item_id,omitempty"`
	RemoveQuantity int    `json:"remove_quantity,omitempty"`
	// Prepared wajib diisi pada set_item_prepared; pointer membedakan
	// nilai false dari field yang tidak dikirim.
	Prepared         *bool   `json:"prepared,omitempty"`
	Channel          string  `json:"channel,omitempty"`
	Address          *string `json:"delivery_address,omitempty"`
	ShippingFee      *int    `json:"shipping_fee,omitempty"`
	Notes            *string `json:"notes,omitempty"`
	FulfillmentAt    *int64  `json:"fulfillment_at,omitempty"`
	ExpectedRevision int64   `json:"expected_revision,omitempty"`
	ConfirmedTotal   *int64  `json:"confirmed_total,omitempty"`
	SourceDeviceID   string  `json:"-"`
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
		if entry.VariantID <= 0 || entry.Quantity <= 0 || entry.Quantity > inventory.MaxValue || seen[entry.VariantID] {
			return httpapi.InputError("Ukuran duplikat atau jumlah pesanan tidak valid.")
		}
		seen[entry.VariantID] = true
	}
	return nil
}

func validPaymentMethod(method string) bool { return method == "cash" || method == "transfer" }

func validShippingFee(fee int64) bool {
	return fee >= 0 && fee <= inventory.MaxValue
}

func validOrderText(address, notes string) bool {
	return utf8.RuneCountInString(address) <= 500 && utf8.RuneCountInString(notes) <= 500
}

// Saat edit, validasi ongkir yang dikirim sebelum mengosongkannya untuk ambil di toko.
// Saat membuat pesanan, ongkir awal divalidasi setelah cara penerimaan ditentukan.
func deliveryValues(channel, address string, fee int64, feeUpdate *int) (string, int64, error) {
	if channel != "btc" && channel != "courier" && channel != "direct" {
		return "", 0, httpapi.InputError("Pilih cara penerimaan.")
	}
	if feeUpdate != nil {
		fee = int64(*feeUpdate)
		if !validShippingFee(fee) {
			return "", 0, httpapi.InputError("Ongkir tidak valid.")
		}
	}
	if channel == "btc" {
		return "", 0, nil
	}
	if address == "" {
		return "", 0, httpapi.InputError("Alamat penerimaan wajib diisi.")
	}
	return address, fee, nil
}

func validateOrder(input *OrderInput) error {
	input.Address = strings.TrimSpace(input.Address)
	input.Notes = strings.TrimSpace(input.Notes)
	if input.CustomerID <= 0 || (input.Owner != "Kyan" && input.Owner != "Mama") {
		return httpapi.InputError("Pilih pelanggan dan pencatat pesanan.")
	}
	address, fee, err := deliveryValues(input.Channel, input.Address, int64(input.ShippingFee), nil)
	if err != nil {
		return err
	}
	input.Address, input.ShippingFee = address, int(fee)
	if !validShippingFee(fee) || !validOrderText(input.Address, input.Notes) {
		return httpapi.InputError("Ongkir, alamat, atau catatan tidak valid.")
	}
	if input.PaymentStatus != "paid" && input.PaymentStatus != "unpaid" {
		return httpapi.InputError("Pilih status pembayaran.")
	}
	if len(input.Payments) == 0 && !validPaymentMethod(input.PaymentMethod) {
		return httpapi.InputError("Pilih metode atau penerima pembayaran.")
	}
	if input.PaymentStatus == "unpaid" && len(input.Payments) > 0 {
		return httpapi.InputError("Pesanan belum lunas tidak dapat mencatat pembayaran sebagian.")
	}
	if len(input.Items)+len(input.SynergyItems) == 0 ||
		len(input.Items)+len(input.SynergyItems) > maxOrderItems {
		return httpapi.InputError("Pilih antara 1 dan 200 baris barang pesanan.")
	}
	if len(input.Items) > 0 {
		if err := validateOrderItems(input.Items); err != nil {
			return err
		}
	}
	if err := validateSynergyInputs(input.SynergyItems); err != nil {
		return err
	}
	_, unknown, err := synergyKnownTotal(input.SynergyItems)
	if err != nil {
		return err
	}
	if unknown && input.PaymentStatus == "paid" {
		return httpapi.InputError("Harga share barang Sinergi wajib dilengkapi sebelum pembayaran.")
	}
	return nil
}

// Cutoff Keep harian pukul 15.00 WIB: dicatat sebelum 15.00 jatuh tempo
// hari itu juga, mulai 15.00 tepat jatuh tempo besok 15.00.
func keepCutoff(now time.Time) int64 {
	local := now.In(WIB)
	cutoff := time.Date(local.Year(), local.Month(), local.Day(), 15, 0, 0, 0, WIB)
	if !cutoff.After(now) {
		cutoff = cutoff.AddDate(0, 0, 1)
	}
	return cutoff.Unix()
}

// Batas Keep mengikuti jadwal: pesanan untuk Senin jatuh tempo Senin 15.00,
// walau dicatat Minggu. Jadwal hari ini tetap memakai cutoff harian.
func keepDeadline(fulfillment int64, now time.Time) int64 {
	day := time.Unix(fulfillment, 0).In(WIB)
	scheduled := time.Date(day.Year(), day.Month(), day.Day(), 15, 0, 0, 0, WIB).Unix()
	return max(keepCutoff(now), scheduled)
}

// Pending satu kali sampai 15.00 WIB hari berikutnya setelah batas awal.
func pendingDeadline(initial int64) int64 {
	local := time.Unix(initial, 0).In(WIB)
	return time.Date(local.Year(), local.Month(), local.Day()+1, 15, 0, 0, 0, WIB).Unix()
}

func orderSchedule(input OrderInput, now time.Time) (int64, int64, error) {
	fulfillment := input.FulfillmentAt
	if fulfillment == 0 {
		fulfillment = keepCutoff(now)
	}
	keep := keepDeadline(fulfillment, now)
	// Batas khusus dari klien lama ditolak agar tidak ada dua aturan.
	if input.KeepUntil != 0 && input.KeepUntil != keep {
		return 0, 0, httpapi.InputError("Batas Keep dihitung otomatis pukul 15.00 WIB. Muat ulang formulir pesanan.")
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
	if fulfillment < now.Unix()-60 || fulfillment > now.In(WIB).AddDate(1, 0, 0).Unix() {
		return httpapi.InputError("Jadwal penerimaan tidak valid.")
	}
	return nil
}

// Jadwal berlaku sampai akhir hari WIB yang dipilih. Setelah itu pengguna harus memilih ulang.
func fulfillmentExpired(fulfillment, now int64) bool {
	return time.Unix(fulfillment, 0).In(WIB).Format("2006-01-02") <
		time.Unix(now, 0).In(WIB).Format("2006-01-02")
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

// Koreksi jam atau penyelarasan jadwal lama ke hari Pending bukan perpanjangan.
// Pindah ke tanggal lain tetap mengikuti aturan penjadwalan ulang.
func (order *Order) rescheduleKeep(next int64, now time.Time) {
	if order.KeepExtensionCount > 0 {
		start, end := warehouseDay(next)
		onDay := func(at int64) bool { return at >= start && at < end }
		if onDay(order.FulfillmentAt) || onDay(order.KeepInitialUntil) || onDay(order.KeepUntil) {
			return
		}
	}
	order.KeepInitialUntil = keepDeadline(next, now)
	order.KeepUntil = order.KeepInitialUntil
	if order.KeepExtensionCount > 0 {
		order.KeepUntil = pendingDeadline(order.KeepInitialUntil)
	}
}

// Validasi seluruh perubahan sebelum memperbarui pesanan dan menyusun rincian histori.
func (order *Order) editInfo(action OrderAction, now time.Time) (string, error) {
	nextChannel := order.Channel
	if action.Channel != "" {
		nextChannel = action.Channel
	}
	nextAddr := order.Address
	if action.Address != nil {
		nextAddr = strings.TrimSpace(*action.Address)
	}
	nextAddr, nextFee, err := deliveryValues(nextChannel, nextAddr, order.ShippingFee, action.ShippingFee)
	if err != nil {
		return "", err
	}
	nextNotes := order.Notes
	if action.Notes != nil {
		nextNotes = strings.TrimSpace(*action.Notes)
	}
	if !validOrderText(nextAddr, nextNotes) {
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
	if order.netPaid() > 0 && nextFee != order.ShippingFee {
		return "", orderConflict("Ongkir tidak dapat diubah setelah ada pembayaran karena mengubah total tagihan.")
	}
	var changes []string
	if nextChannel != order.Channel {
		changes = append(changes, "penerimaan")
	}
	if nextAddr != order.Address {
		changes = append(changes, "alamat")
	}
	if nextFee != order.ShippingFee {
		changes = append(changes, "ongkir")
	}
	if nextFulfillment != order.FulfillmentAt {
		changes = append(changes, "jadwal")
		order.rescheduleKeep(nextFulfillment, now)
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
