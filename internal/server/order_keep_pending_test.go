package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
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
	before := mvpOrderDetail(t, a, id)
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
	if got := mvpOrderDetail(t, a, id); got.KeepExtensionCount != 1 || got.Revision != 2 || got.FulfillmentAt != before.FulfillmentAt+86400 {
		t.Fatalf("concurrent extension applied twice: %+v", got.Order)
	}
	a.count("SELECT COUNT(*) FROM order_events WHERE kind='extend_keep'", 1)
}

func TestPendingMovesOrderAndPreparationToWednesday(t *testing.T) {
	e := newReportEnv(t)
	f := e.f
	now := time.Now().In(orders.WIB)
	tue := time.Date(now.Year(), now.Month(), now.Day()+7+int(time.Tuesday-now.Weekday()), 18, 30, 0, 0, orders.WIB)
	wed := tue.AddDate(0, 0, 1)
	input := mvpOrderInput(e.customer, orders.OrderSelection{VariantID: e.variantID, Quantity: 1})
	input.FulfillmentAt = tue.Unix()
	id := createMVPOrder(t, f, input, "tuesday").ID
	e.pay(t, id)
	before := mvpOrderDetail(t, f, id)
	report := e.report(t, dayD)
	if report.ReviewFingerprint == "" || report.Totals.OwnPcs != 1 {
		t.Fatal("expected a non-empty report before Pending")
	}
	f.count("SELECT COUNT(*) FROM finance_entries WHERE direction='in' AND amount=71000", 1)
	checkDay := func(day time.Time, count int) {
		t.Helper()
		date := day.Format(time.DateOnly)
		response := f.json(http.MethodGet, "/api/orders?channel=btc&payment=paid&date="+date, "", "")
		requireInventoryStatus(t, response, http.StatusOK)
		page := decodeInventoryResponse[orders.OrderPage](t, response)
		if len(page.Orders) != count || len(page.Groups) != count {
			t.Fatalf("%s: %d orders, %d groups, want %d", date, len(page.Orders), len(page.Groups), count)
		}
		if count == 1 && (page.Groups[0].Key != "date:"+date || page.Orders[0].ID != id) {
			t.Fatalf("%s groups: %+v", date, page.Groups)
		}
	}
	checkDay(tue, 1)
	action := orders.OrderAction{Action: "extend_keep", ExpectedRevision: before.Revision}
	sendOrderAction(t, f, id, "pending-wed", action, http.StatusOK)
	sendOrderAction(t, f, id, "pending-wed", action, http.StatusOK)
	after := mvpOrderDetail(t, f, id)
	if after.FulfillmentAt != wed.Unix() || after.KeepUntil != before.KeepUntil+86400 || after.Revision != before.Revision+1 {
		t.Fatalf("after replay schedule=%s deadline=%s revision=%d", time.Unix(after.FulfillmentAt, 0).In(orders.WIB), time.Unix(after.KeepUntil, 0).In(orders.WIB), after.Revision)
	}
	if !reflect.DeepEqual(before.Payments, after.Payments) || after.OutstandingAmount != 0 || after.AmountPaid != 71000 || after.PaymentStatus != "paid" {
		t.Fatal("payment changed")
	}
	f.count("SELECT COUNT(*) FROM variants WHERE stock=10 AND reserved=1", 1)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='extend_keep'", 1)
	f.count("SELECT COUNT(*) FROM finance_entries", 1)
	if len(after.Events) == 0 || !strings.Contains(after.Events[0].Detail, wed.Format("02 Jan 2006 15.04")) {
		t.Fatalf("history: %+v", after.Events)
	}
	if e.report(t, dayD).ReviewFingerprint != report.ReviewFingerprint {
		t.Fatal("daily report changed")
	}
	checkDay(tue, 0)
	checkDay(wed, 1)
	r := f.json(http.MethodGet, "/api/orders/preparation?channel=btc&pending=1", "", "")
	requireInventoryStatus(t, r, http.StatusOK)
	prep := decodeInventoryResponse[orders.PreparationPage](t, r)
	if len(prep.Groups) != 1 || prep.Groups[0].Key != "date:"+wed.Format(time.DateOnly) || len(prep.Orders) != 1 || prep.Orders[0].FulfillmentAt != wed.Unix() {
		t.Fatalf("preparation: %+v", prep.Groups)
	}
}
