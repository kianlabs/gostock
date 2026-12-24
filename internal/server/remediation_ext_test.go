package server

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

const extMaxAmount = int64(9_007_199_254_740_991)

func synergyItemsView(t *testing.T, f inventoryFixture, query string) []orders.SynergyItem {
	t.Helper()
	response := f.json(http.MethodGet, "/api/synergy/items?"+query, "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[struct {
		Items []orders.SynergyItem `json:"items"`
	}](t, response).Items
}

// EXT-001: overflow lintas barang ditolak di preview dan konfirmasi,
// tanpa settlement/status/kredit/kas yang ter-commit.
func TestSettlementOverflowRejectedAtomically(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Overflow")
	share := extMaxAmount/2 + 1
	deduction := int64(0)
	for i := range 2 {
		orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
			StoreID: store.ID, ItemName: fmt.Sprintf("Besar %d", i), Quantity: 1,
			SharePrice: &share, DeductionPerPcs: &deduction,
		}), fmt.Sprintf("overflow-create-%d", i)).ID
		item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
		deliverSynergy(t, f, orderID, item.ID, share, fmt.Sprintf("overflow-%d", i))
	}
	response := f.json(http.MethodGet, fmt.Sprintf("/api/synergy/stores/%d/settlement-preview", store.ID), "", "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	createSettlement(t, f, "overflow-settle", synergy.SettlementInput{StoreID: store.ID}, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM settlements", 0)
	f.count("SELECT COUNT(*) FROM settlement_items", 0)
	f.count("SELECT COUNT(*) FROM synergy_items WHERE settlement_status<>'unsettled'", 0)
	f.count("SELECT COUNT(*) FROM store_credits", 0)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='settlement'", 0)
}

// EXT-001: total tepat batas aman tetap lolos preview dan settlement.
func TestSettlementExactlyMaxAmount(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Tepat Batas")
	share, deduction := extMaxAmount, int64(0)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Tepat batas", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "exact-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, share, "exact")
	preview := settlementPreview(t, f, store.ID)
	if preview.GrossShare != extMaxAmount || preview.TotalDue != extMaxAmount || preview.CashDue != extMaxAmount {
		t.Fatalf("preview tepat batas = %+v", preview)
	}
	settled := createSettlement(t, f, "exact-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: extMaxAmount}}}, http.StatusCreated)
	if settled.CashPaid != extMaxAmount {
		t.Fatalf("settlement tepat batas = %+v", settled)
	}
}

// EXT-002: barang sudah diambil tetap muncul di Pending sampai serah terima.
func TestPendingIncludesPickedUpUntilDelivered(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Pending")
	share, deduction := int64(80000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Pending diambil", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "pending-pickup-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	synergyAction(t, f, item.ID, "pending-reserve", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, item.ID, "pending-pickup", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	detail := mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "pending-extend", orders.OrderAction{
		Action: "extend_keep", ExpectedRevision: detail.Revision}, http.StatusOK)
	pending := synergyItemsView(t, f, "view=pending")
	if len(pending) != 1 || pending[0].ID != item.ID || pending[0].FulfillmentStatus != "picked_up" {
		t.Fatalf("pending setelah diambil = %+v", pending)
	}
	// Lewat batas Keep pun tetap pending selama belum diserahkan.
	if _, err := f.db.Exec("UPDATE orders SET keep_until=1 WHERE id=?", orderID); err != nil {
		t.Fatal(err)
	}
	if pending = synergyItemsView(t, f, "view=pending"); len(pending) != 1 {
		t.Fatalf("pending lewat batas = %+v", pending)
	}
	detail = mvpOrderDetail(t, f, orderID)
	if detail.Status == "keep" {
		sendOrderAction(t, f, orderID, "pending-prepare", orders.OrderAction{
			Action: "prepare", ExpectedRevision: detail.Revision}, http.StatusOK)
		detail = mvpOrderDetail(t, f, orderID)
	}
	sendOrderAction(t, f, orderID, "pending-pay", orders.OrderAction{Action: "pay",
		ExpectedRevision: detail.Revision, ConfirmedTotal: &share,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: share}}}, http.StatusOK)
	detail = mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "pending-complete", orders.OrderAction{
		Action: "complete", ExpectedRevision: detail.Revision}, http.StatusOK)
	if pending = synergyItemsView(t, f, "view=pending"); len(pending) != 0 {
		t.Fatalf("pending setelah serah terima = %+v", pending)
	}
	// Retur selesai juga tidak kembali ke Pending.
	synergyAction(t, f, item.ID, "pending-return", synergy.ItemAction{Action: "return_confirm",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: share, Reference: "RET-PENDING"}}}, http.StatusOK)
	if pending = synergyItemsView(t, f, "view=pending"); len(pending) != 0 {
		t.Fatalf("pending setelah retur = %+v", pending)
	}
}

// EXT-005: cash refund toko eksplisit — nominal, rekening sumber, entri kas,
// status barang, retry idempoten, dan tidak membuat kredit.
func TestStoreCashRefundExplicitAndIdempotent(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Cash Refund")
	share, deduction := int64(100000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Cash refund", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "cash-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, share, "cash")
	createSettlement(t, f, "cash-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000}}}, http.StatusCreated)

	action := synergy.ItemAction{Action: "return_confirm", ReturnMethod: "cash", Reason: "Cacat",
		Payments:      []orders.PaymentEntryInput{{AccountID: 1, Amount: share, Reference: "RET-CASH"}},
		StorePayments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 90000, Reference: "TOKO-CASH"}}}
	synergyAction(t, f, item.ID, "cash-return", action, http.StatusOK)
	// Retry kunci+payload sama replay, bukan entri kedua.
	synergyAction(t, f, item.ID, "cash-return", action, http.StatusOK)

	summary := financeSummary(t, f, "period=all&category=store_refund")
	if summary.TotalIn != 90000 || summary.TotalOut != 0 || len(summary.Entries) != 1 {
		t.Fatalf("kas cash refund = %+v", summary)
	}
	entry := summary.Entries[0]
	if entry.AccountID != 2 || entry.Amount != 90000 || entry.Direction != "in" || entry.SourceKind != "store_refund" {
		t.Fatalf("entri cash refund = %+v", entry)
	}
	detail := mvpOrderDetail(t, f, orderID)
	got := detail.SynergyItems[0]
	if got.FulfillmentStatus != "returned" || got.PhysicalStatus != "returned_to_store" ||
		got.SettlementStatus != "cash_refunded" {
		t.Fatalf("status setelah cash refund = %+v", got)
	}
	f.count("SELECT COUNT(*) FROM store_credits", 0)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='store_refund'", 1)
}

// EXT-005: retur settled due Rp0 selesai tanpa kas/kredit, kedua metode.
func TestSettledZeroDueReturnCompletes(t *testing.T) {
	for _, method := range []string{"credit", "cash", ""} {
		t.Run("method_"+method, func(t *testing.T) {
			f, _, _, customerID := paymentFixture(t)
			store := createStore(t, f, "Toko Nol")
			share, deduction := int64(50000), int64(50000)
			orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
				StoreID: store.ID, ItemName: "Due nol", Quantity: 1,
				SharePrice: &share, DeductionPerPcs: &deduction,
			}), "zero-create").ID
			item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
			deliverSynergy(t, f, orderID, item.ID, share, "zero")
			createSettlement(t, f, "zero-settle", synergy.SettlementInput{StoreID: store.ID}, http.StatusCreated)
			synergyAction(t, f, item.ID, "zero-return", synergy.ItemAction{Action: "return_confirm",
				ReturnMethod: method,
				Payments:     []orders.PaymentEntryInput{{AccountID: 1, Amount: share, Reference: "RET-NOL"}}},
				http.StatusOK)
			got := mvpOrderDetail(t, f, orderID).SynergyItems[0]
			if got.FulfillmentStatus != "returned" || got.PhysicalStatus != "returned_to_store" {
				t.Fatalf("retur due nol = %+v", got)
			}
			f.count("SELECT COUNT(*) FROM store_credits", 0)
			f.count("SELECT COUNT(*) FROM finance_entries WHERE category='store_refund'", 0)
		})
	}
}
