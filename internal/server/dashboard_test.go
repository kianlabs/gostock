package server

import (
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestMVPDashboardSummariesFollowOrderTransitions(t *testing.T) {
	f := newInventoryFixture(t)
	left, right, archived := f.createModel(), f.createModel(), f.createModel()
	first := f.createMotif(left, `[{"size":"M","stock":5}]`).Variants[0]
	second := f.createMotif(right, `[{"size":"All Size","stock":2}]`).Variants[0]
	requireInventoryStatus(t, f.json(http.MethodDelete, archived, "", ""), http.StatusNoContent)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: first.ID, Quantity: 2})
	input.Channel, input.Address, input.ShippingFee = "direct", "Alamat uji", 4000
	waiting := createMVPOrder(t, f, input, "dashboard-unpaid")
	input = mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: second.ID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.Payments = []orders.PaymentEntryInput{{AccountID: 2, Amount: 71000}}
	input.ConfirmedTotal = new(int64(71000 * input.Items[0].Quantity))
	paid := createMVPOrder(t, f, input, "dashboard-paid")
	now := time.Now()
	if _, err := f.db.Exec("UPDATE orders SET keep_until = CASE id WHEN ? THEN ? ELSE ? END",
		waiting.ID, now.Add(-time.Hour).Unix(), now.Add(3*time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, paid.ID, "dashboard-prepare", orders.OrderAction{ExpectedRevision: 1, Action: "prepare"}, http.StatusOK)

	check := func(expected map[string]int64) {
		t.Helper()
		response := f.json(http.MethodGet, "/api/dashboard", "", "")
		requireInventoryStatus(t, response, http.StatusOK)
		result := decodeInventoryResponse[map[string]int64](t, response)
		for key, want := range expected {
			if got, ok := result[key]; !ok || got != want {
				t.Errorf("dashboard.%s = %d (present %t), want %d; all values %+v", key, got, ok, want, result)
			}
		}
	}

	check(map[string]int64{"models": 2, "motifs": 2, "physical": 7, "keep": 3, "ready": 4,
		"active": 2, "unpaid": 1, "unpaid_amount": 146000, "prepared": 1, "expiring": 1})
	sendOrderAction(t, f, paid.ID, "dashboard-complete", orders.OrderAction{ExpectedRevision: 2, Action: "complete"}, http.StatusOK)
	check(map[string]int64{"physical": 6, "keep": 2, "ready": 4,
		"active": 1, "unpaid": 1, "unpaid_amount": 146000, "prepared": 0, "expiring": 1})
	sendOrderAction(t, f, waiting.ID, "dashboard-cancel", orders.OrderAction{ExpectedRevision: 1, Action: "cancel"}, http.StatusOK)
	check(map[string]int64{"physical": 6, "keep": 0, "ready": 6,
		"active": 0, "unpaid": 0, "unpaid_amount": 0, "prepared": 0, "expiring": 0})
}
