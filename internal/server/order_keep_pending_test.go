package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestExtendKeepPendingOnceAndHistory(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":5}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	id := createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}), "keep-create").ID
	before := mvpOrderDetail(t, f, id)
	if before.KeepInitialUntil != before.KeepUntil || before.KeepExtensionCount != 0 {
		t.Fatalf("initial keep = %+v", before.Order)
	}
	// Cutoff awal harus pukul 15.00 WIB.
	if got := time.Unix(before.KeepUntil, 0).In(orders.WIB); got.Hour() != 15 || got.Minute() != 0 {
		t.Fatalf("cutoff not 15.00 WIB: %s", got)
	}
	sendOrderAction(t, f, id, "extend-1", orders.OrderAction{Action: "extend_keep", ExpectedRevision: before.Revision}, http.StatusOK)
	after := mvpOrderDetail(t, f, id)
	want := time.Unix(before.KeepInitialUntil, 0).In(orders.WIB).AddDate(0, 0, 1).Unix()
	if after.KeepUntil != want || after.KeepExtensionCount != 1 || after.KeepExtendedAt <= 0 || after.KeepInitialUntil != before.KeepInitialUntil {
		t.Fatalf("pending = %+v, want until %d", after.Order, want)
	}
	found := false
	for _, event := range after.Events {
		if event.Kind == "extend_keep" && event.Detail != "" {
			found = true
		}
	}
	if !found {
		t.Fatalf("extension history missing: %+v", after.Events)
	}
	// Retry kunci yang sama tidak menggandakan; permintaan baru kedua ditolak.
	sendOrderAction(t, f, id, "extend-1", orders.OrderAction{Action: "extend_keep", ExpectedRevision: before.Revision}, http.StatusOK)
	sendOrderAction(t, f, id, "extend-2", orders.OrderAction{Action: "extend_keep", ExpectedRevision: after.Revision}, http.StatusConflict)
	if got := mvpOrderDetail(t, f, id); got.Revision != after.Revision || got.KeepExtensionCount != 1 {
		t.Fatalf("second extension changed order: %+v", got.Order)
	}
	assertMVPStock(t, f, model, 5, 1)
}

func TestExtendKeepPaidProtectedAndExpiredPendingRejected(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":5}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.PaymentMethod = "cash"
	input.ConfirmedTotal = new(int64(71000))
	paidID := createMVPOrder(t, f, input, "keep-paid").ID
	paid := mvpOrderDetail(t, f, paidID)
	// Lunas tetap boleh Pending dan stok tetap direservasi.
	sendOrderAction(t, f, paidID, "extend-paid", orders.OrderAction{Action: "extend_keep", ExpectedRevision: paid.Revision}, http.StatusOK)
	assertMVPStock(t, f, model, 5, 1)

	// Cutoff awal sudah lama lewat sehingga target Pending pun terlewat.
	oldID := createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}), "keep-old").ID
	past := time.Now().AddDate(0, 0, -3).Unix()
	if _, err := f.db.Exec("UPDATE orders SET keep_until=?,keep_initial_until=? WHERE id=?", past, past, oldID); err != nil {
		t.Fatal(err)
	}
	old := mvpOrderDetail(t, f, oldID)
	sendOrderAction(t, f, oldID, "extend-old", orders.OrderAction{Action: "extend_keep", ExpectedRevision: old.Revision}, http.StatusConflict)
	// Lewat batas tidak membatalkan atau melepas stok.
	if got := mvpOrderDetail(t, f, oldID); got.Status != "keep" {
		t.Fatalf("overdue order auto-changed: %+v", got.Order)
	}
	assertMVPStock(t, f, model, 5, 2)
}

func TestExtendKeepConcurrentOnlyOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "orders.db")
	a, b := openInventoryFixture(t, path), openInventoryFixture(t, path)
	model := a.createModel()
	variant := a.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	customer := createMVPCustomer(t, a, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	id := createMVPOrder(t, a, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}), "keep-race-create").ID
	ready := make(chan struct{})
	result := make(chan int, 2)
	for i, fixture := range []inventoryFixture{a, b} {
		send := prepareMVP(t, fixture, http.MethodPost, fmt.Sprintf("/api/orders/%d/actions", id),
			fmt.Sprintf("extend-race-%d", i), orders.OrderAction{Action: "extend_keep", ExpectedRevision: 1})
		go func() { <-ready; result <- send().Code }()
	}
	close(ready)
	x, y := <-result, <-result
	if !(x == 200 && y == 409 || x == 409 && y == 200) {
		t.Fatalf("concurrent extension statuses %d and %d", x, y)
	}
	if got := mvpOrderDetail(t, a, id); got.KeepExtensionCount != 1 || got.Revision != 2 {
		t.Fatalf("concurrent extension applied twice: %+v", got.Order)
	}
	a.count("SELECT COUNT(*) FROM order_events WHERE kind='extend_keep'", 1)
}
