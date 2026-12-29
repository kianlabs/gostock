package server

import (
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/payments"
	"github.com/kianlabs/gostock/internal/synergy"
)

// Regresi audit hardening Wave 4-6: overflow uang, jenis penerima,
// refund melewati retur, dan tanggal kas masa depan.
func TestHardeningMoneyGuards(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Hardening")
	huge := int64(9_007_199_254_740_991)

	// Harga share raksasa x 2 pcs ditolak sejak pembuatan pesanan.
	response := sendMVP(t, f, http.MethodPost, "/api/orders", "hard-overflow",
		synergyOrder(customerID, orders.SynergyInput{StoreID: store.ID, ItemName: "Raksasa", Quantity: 2, SharePrice: &huge}))
	requireInventoryStatus(t, response, http.StatusBadRequest)

	share, deduction := int64(100000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Barang hardening", Quantity: 2,
	}), "hard-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	// set_price / set_deduction juga dibatasi per total barang.
	synergyAction(t, f, item.ID, "hard-price-huge", synergy.ItemAction{Action: "set_price", SharePrice: &huge}, http.StatusBadRequest)
	synergyAction(t, f, item.ID, "hard-price", synergy.ItemAction{Action: "set_price", SharePrice: &share}, http.StatusOK)
	synergyAction(t, f, item.ID, "hard-deduction", synergy.ItemAction{Action: "set_deduction", DeductionPerPcs: &deduction}, http.StatusOK)
	// Potongan massal dengan ID dobel ditolak.
	response = sendMVP(t, f, http.MethodPost, "/api/synergy/items/bulk-deduction", "hard-bulk-dup",
		synergy.BulkDeductionInput{ItemIDs: []int{item.ID, item.ID}, DeductionPerPcs: 5000})
	requireInventoryStatus(t, response, http.StatusBadRequest)

	deliverSynergy(t, f, orderID, item.ID, 200000, "hard")
	createSettlement(t, f, "hard-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 180000}}}, http.StatusCreated)

	// Refund manual setelah settlement ditolak: wajib lewat retur.
	detail := mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "hard-refund-bypass", orders.OrderAction{Action: "refund",
		ExpectedRevision: detail.Revision, RefundReason: "Coba bypass",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 200000, Reference: "HARD-BYPASS"}}}, http.StatusConflict)
	f.count("SELECT COUNT(*) FROM order_payments WHERE kind='refund'", 0)

	// Retur kredit yang benar tetap jalan.
	synergyAction(t, f, item.ID, "hard-return", synergy.ItemAction{Action: "return_confirm", ReturnMethod: "credit",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 200000, Reference: "HARD-RET"}}}, http.StatusOK)
	if preview := settlementPreview(t, f, store.ID); preview.CreditBalance != 180000 {
		t.Fatalf("kredit retur = %+v", preview)
	}

	// Jenis penerima tidak dapat diubah.
	response = sendMVP(t, f, http.MethodPatch, "/api/payment-accounts/1", "",
		payments.AccountInput{Label: "Kas tunai", Kind: "bank"})
	requireInventoryStatus(t, response, http.StatusConflict)
	response = sendMVP(t, f, http.MethodPatch, "/api/payment-accounts/2", "",
		payments.AccountInput{Kind: "cash"})
	requireInventoryStatus(t, response, http.StatusConflict)

	// Pengeluaran kas bertanggal jauh di masa depan ditolak.
	response = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "hard-future",
		finance.ManualInput{Category: "salary", Amount: 1000, AccountID: 1,
			OccurredAt: time.Now().AddDate(0, 0, 30).Unix()})
	requireInventoryStatus(t, response, http.StatusBadRequest)
}
