package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

// SELF04-FIN01: the refund-only parent is a liability, never a collectible
// receivable or active preparation task. Ordinary unpaid and unknown-price
// orders continue to appear in their previous views.
func TestRemediation05RefundOnlyLiabilityAndActionGuard(t *testing.T) {
	f, _, variantID, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Refund Only")
	share, deduction, total := int64(90000), int64(10000), int64(100000)
	input := synergyOrder(customerID, orders.SynergyInput{StoreID: store.ID, ItemName: "Batal", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction})
	input.Channel, input.Address, input.ShippingFee = "courier", "Jl Uji", 10000
	input.PaymentStatus, input.ConfirmedTotal = "paid", &total
	input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: total}}
	id := createMVPOrder(t, f, input, "rem05-create").ID
	itemID := mvpOrderDetail(t, f, id).SynergyItems[0].ID
	synergyAction(t, f, itemID, "rem05-reserve", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, itemID, "rem05-item-cancel", synergy.ItemAction{
		Action: "cancel", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000, Reference: "REM05-R1"}},
	}, http.StatusOK)
	d := mvpOrderDetail(t, f, id)
	sendOrderAction(t, f, id, "rem05-partial-shipping", orders.OrderAction{Action: "refund", ExpectedRevision: d.Revision,
		RefundReason: "Refund ongkir sebagian", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 5000, Reference: "REM05-R2"}}}, http.StatusOK)
	d = mvpOrderDetail(t, f, id)
	if d.Status != "keep" || d.Quantity != 0 || d.OutstandingAmount != 0 || d.RefundDue != 5000 || d.AmountPaid-d.AmountRefunded != 5000 {
		t.Fatalf("refund-only parent %+v", d.Order)
	}
	// Ordinary and unknown-price active orders must still appear and count.
	ordinary := createMVPOrder(t, f, mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1}), "rem05-ordinary").ID
	unknown := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{StoreID: store.ID, ItemName: "Unknown share", Quantity: 1}), "rem05-unknown").ID
	if _, err := f.db.Exec("UPDATE orders SET keep_until=?", time.Now().Add(-time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	readDashboard := func() map[string]int64 {
		r := f.json(http.MethodGet, "/api/dashboard", "", "")
		requireInventoryStatus(t, r, http.StatusOK)
		return decodeInventoryResponse[map[string]int64](t, r)
	}
	dash := readDashboard()
	for key, want := range map[string]int64{"refund_due": 1, "refund_due_amount": 5000, "unpaid": 2, "unpaid_amount": 71000, "active": 2, "expiring": 2, "prepared": 0, "keep": 1} {
		if dash[key] != want {
			t.Fatalf("dashboard %s=%d want %d, all=%+v", key, dash[key], want, dash)
		}
	}
	checkList := func(path string, wantIDs ...int) {
		t.Helper()
		r := f.json(http.MethodGet, path, "", "")
		requireInventoryStatus(t, r, http.StatusOK)
		page := decodeInventoryResponse[orders.OrderPage](t, r)
		got := map[int]bool{}
		for _, o := range page.Orders {
			got[o.ID] = true
			if o.ID == id && (o.RefundDue != 5000 || o.OutstandingAmount != 0) {
				t.Fatalf("bad list liability %+v", o)
			}
		}
		if len(got) != len(wantIDs) {
			t.Fatalf("%s ids=%v want %v", path, got, wantIDs)
		}
		for _, wantID := range wantIDs {
			if !got[wantID] {
				t.Fatalf("%s missing %d", path, wantID)
			}
		}
		n := 0
		for _, g := range page.Groups {
			n += g.Count
		}
		if n != len(wantIDs) {
			t.Fatalf("%s groups=%d want %d", path, n, len(wantIDs))
		}
	}
	checkList("/api/orders", id, ordinary, unknown)
	checkList("/api/orders?payment=refund_due", id)
	checkList("/api/orders?payment=unpaid", ordinary, unknown)
	checkList("/api/orders?status=active", ordinary, unknown)
	checkList("/api/orders?status=keep", ordinary, unknown)
	checkList("/api/orders?status=overdue", ordinary, unknown)
	checkList("/api/orders?status=expiring", ordinary, unknown)
	checkList("/api/orders?payment=paid")
	prep := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if prep.TotalOrders != 2 || len(prep.Orders) != 2 || prep.TotalPcs != 2 {
		t.Fatalf("preparation count %+v", prep)
	}
	for _, o := range prep.Orders {
		if o.ID == id {
			t.Fatal("refund-only in preparation")
		}
	}
	before := mvpOrderDetail(t, f, id)
	for index, action := range []orders.OrderAction{
		{Action: "pay", ConfirmedTotal: new(int64(10000)), PaymentMethod: "cash"},
		{Action: "prepare"}, {Action: "complete"}, {Action: "extend_keep"},
		{Action: "edit_info", Notes: new("ubah")},
		{Action: "add_items", Items: []orders.OrderSelection{{VariantID: variantID, Quantity: 1}}},
		{Action: "add_items", SynergyItems: []orders.SynergyInput{{StoreID: store.ID, ItemName: "Tambah", Quantity: 1, SharePrice: &share}}},
		{Action: "reduce_item", ItemID: 999, RemoveQuantity: 1}, {Action: "set_item_prepared", ItemID: 999, Prepared: new(true)},
	} {
		action.ExpectedRevision = before.Revision
		sendOrderAction(t, f, id, fmt.Sprintf("rem05-block-%d", index), action, http.StatusConflict)
	}
	after := mvpOrderDetail(t, f, id)
	if before.Revision != after.Revision || after.RefundDue != 5000 || after.Quantity != 0 || after.AmountRefunded != 95000 {
		t.Fatalf("blocked mutations changed order %+v", after.Order)
	}
	f.count(fmt.Sprintf("SELECT reserved FROM variants WHERE id=%d", variantID), 1)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM order_payments WHERE order_id=%d", id), 3)
	// Physical obligations survive parent financial lock and subsequent cancellation.
	synergyAction(t, f, itemID, "rem05-return-pickup", synergy.ItemAction{Action: "return_pickup"}, http.StatusOK)
	after = mvpOrderDetail(t, f, id)
	if after.SynergyItems[0].PhysicalStatus != "picked_up_for_return" || after.RefundDue != 5000 {
		t.Fatalf("physical return or liability changed %+v", after)
	}
	sendOrderAction(t, f, id, "rem05-final-shipping", orders.OrderAction{Action: "refund", ExpectedRevision: after.Revision, RefundReason: "Sisa ongkir", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 5000, Reference: "REM05-R3"}}}, http.StatusOK)
	closed := mvpOrderDetail(t, f, id)
	if closed.Status != "cancelled" || closed.PaymentStatus != "refunded" || closed.RefundDue != 0 || closed.OutstandingAmount != 0 || closed.AmountRefunded != 100000 {
		t.Fatalf("auto-close %+v", closed.Order)
	}
	synergyAction(t, f, itemID, "rem05-return-to-store", synergy.ItemAction{Action: "return_to_store"}, http.StatusOK)
	closed = mvpOrderDetail(t, f, id)
	if closed.SynergyItems[0].PhysicalStatus != "returned_to_store" || closed.Status != "cancelled" || closed.RefundDue != 0 {
		t.Fatalf("post-close return %+v", closed)
	}
	checkList("/api/orders?payment=refund_due")
	checkList("/api/orders?payment=unpaid", ordinary, unknown)
	dash = readDashboard()
	if dash["refund_due"] != 0 || dash["refund_due_amount"] != 0 || dash["unpaid"] != 2 || dash["unpaid_amount"] != 71000 {
		t.Fatalf("closed dashboard %+v", dash)
	}
}
