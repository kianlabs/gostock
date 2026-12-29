package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

func mvpOrderInput(customer int, selections ...orders.OrderSelection) orders.OrderInput {
	return orders.OrderInput{
		CustomerID: customer, Owner: "Mama", Channel: "btc", PaymentStatus: "unpaid", PaymentMethod: "transfer",
		Items: selections,
	}
}

func createMVPOrder(t *testing.T, f inventoryFixture, input orders.OrderInput, key string) orders.OrderReceipt {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, "/api/orders", key, input)
	requireInventoryStatus(t, response, http.StatusCreated)
	return decodeInventoryResponse[orders.OrderReceipt](t, response)
}

func mvpOrderDetail(t *testing.T, f inventoryFixture, id int) orders.OrderDetail {
	t.Helper()
	response := f.json(http.MethodGet, fmt.Sprintf("/api/orders/%d", id), "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[orders.OrderDetail](t, response)
}

func sendOrderAction(t *testing.T, f inventoryFixture, id int, key string, body orders.OrderAction, want int) {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/orders/%d/actions", id), key, body)
	requireInventoryStatus(t, response, want)
}

func assertMVPStock(t *testing.T, f inventoryFixture, modelPath string, physical, kept int) {
	t.Helper()
	variant := f.model(modelPath).Motifs[0].Variants[0]
	if variant.Stock != physical || variant.Reserved != kept || variant.Available != physical-kept {
		t.Fatalf("unexpected stock %+v, want physical %d, keep %d, ready %d", variant, physical, kept, physical-kept)
	}
}

func TestMVPOrderReservationsAcrossModelsAndHistoricalSnapshots(t *testing.T) {
	f := newInventoryFixture(t)
	left, right := f.createModel(), f.createModel()
	poster := testInventoryPoster(t, 120)
	created := f.multipart(http.MethodPost, left+"/motifs", `[{"name":"Poster awal","variants":[{"size":"M","stock":3}]}]`, "", poster)
	requireInventoryStatus(t, created, http.StatusCreated)
	first := f.model(left).Motifs[0]
	second := f.createMotif(right, `[{"size":"Jumbo","stock":2,"price":91000}]`)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Awal", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: first.Variants[0].ID, Quantity: 2},
		orders.OrderSelection{VariantID: second.Variants[0].ID, Quantity: 1})
	input.Channel, input.Address, input.ShippingFee = "courier", "Alamat kirim uji", 8000
	order := createMVPOrder(t, f, input, "same-order")
	if replay := createMVPOrder(t, f, input, "same-order"); replay != order {
		t.Fatalf("replay created %v, first order %v", replay, order)
	}
	changed := input
	changed.Notes = "Isi lain"
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/orders", "same-order", changed), http.StatusConflict)
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/orders", "", input), http.StatusBadRequest)
	assertMVPStock(t, f, left, 3, 2)
	assertMVPStock(t, f, right, 2, 1)

	requireInventoryStatus(t, f.json(http.MethodPatch, left, `{"name":"Model pengganti","price":81000}`, ""), http.StatusNoContent)
	motifPath := fmt.Sprintf("%s/motifs/%d", left, first.ID)
	requireInventoryStatus(t, f.multipart(http.MethodPatch, motifPath, `{"name":"Foto baru"}`, "", testInventoryPoster(t, 200)), http.StatusNoContent)
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/customers/%d", customer.ID), "",
		customers.CustomerInput{Name: "Nama baru", Phone: "081200001111"}), http.StatusOK)

	saved := mvpOrderDetail(t, f, order.ID)
	if len(saved.Items) != 2 || saved.Quantity != 3 || saved.Subtotal != 233000 || saved.ShippingFee != 8000 ||
		saved.CustomerName != "Pelanggan Awal" || saved.CustomerPhone != "6281234567890" ||
		saved.Items[0].ModelName != "Model uji" || saved.Items[0].MotifName != "Poster awal" ||
		saved.Items[0].UnitPrice != 71000 || saved.Items[1].UnitPrice != 91000 {
		t.Fatalf("order snapshot changed: %+v", saved)
	}
	original := f.json(http.MethodGet, first.ImageURL, "", "")
	requireInventoryStatus(t, original, http.StatusOK)
	if !bytes.Equal(original.Body.Bytes(), poster) {
		t.Fatal("historical order photo no longer points to original")
	}
	preparation := f.json(http.MethodGet, "/api/orders/preparation?channel=courier", "", "")
	requireInventoryStatus(t, preparation, http.StatusOK)
	work := decodeInventoryResponse[orders.PreparationPage](t, preparation)
	if len(work.Orders) != 1 || work.Orders[0].ID != order.ID || len(work.Orders[0].Items) != 2 ||
		work.Orders[0].Address != "Alamat kirim uji" || work.Orders[0].FulfillmentAt <= 0 {
		t.Fatalf("picking not grouped by order: %+v", work)
	}

	sendOrderAction(t, f, order.ID, "complete-too-soon", orders.OrderAction{ExpectedRevision: 1, Action: "complete"}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "paid", orders.OrderAction{ExpectedRevision: 1, ConfirmedTotal: new(int64(241000)), Action: "pay", PaymentMethod: "cash"}, http.StatusOK)
	assertMVPStock(t, f, left, 3, 2)
	sendOrderAction(t, f, order.ID, "prepared", orders.OrderAction{ExpectedRevision: 2, Action: "prepare"}, http.StatusOK)
	assertMVPStock(t, f, left, 3, 2)
	sendOrderAction(t, f, order.ID, "fulfilled", orders.OrderAction{ExpectedRevision: 3, Action: "complete"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "fulfilled", orders.OrderAction{ExpectedRevision: 3, Action: "complete"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "fulfill-again", orders.OrderAction{ExpectedRevision: 4, Action: "complete"}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "cancel-completed", orders.OrderAction{ExpectedRevision: 4, Action: "cancel", RefundConfirmed: true}, http.StatusConflict)
	assertMVPStock(t, f, left, 1, 0)
	assertMVPStock(t, f, right, 1, 0)
	saved = mvpOrderDetail(t, f, order.ID)
	if saved.Status != "completed" || saved.PaymentStatus != "paid" || saved.PaymentMethod != "cash" {
		t.Fatalf("unexpected fulfillment state: %+v", saved)
	}
	history := f.json(http.MethodGet, motifPath+"/history", "", "")
	requireInventoryStatus(t, history, http.StatusOK)
	movements := decodeInventoryResponse[inventory.StockHistory](t, history).Movements
	if len(movements) != 3 || movements[0].Reason != "serah_terima" || movements[1].Reason != "keep" ||
		movements[0].OrderID == nil || *movements[0].OrderID != order.ID ||
		movements[0].PhysicalBefore != 3 || movements[0].PhysicalAfter != 1 || movements[0].ReservedBefore != 2 || movements[0].ReservedAfter != 0 ||
		movements[1].PhysicalBefore != 3 || movements[1].PhysicalAfter != 3 || movements[1].ReservedBefore != 0 || movements[1].ReservedAfter != 2 {
		t.Fatalf("wrong stock history direction: %+v", movements)
	}
}

func TestMVPOrderPaidCancellationReleasesOnlyAfterRefundAndNeverExpiresAutomatically(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":4}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 3})
	input.PaymentStatus = "paid"
	input.Payments = []orders.PaymentEntryInput{{AccountID: 2, Amount: 213000, Reference: "TRX-UJI-1"}}
	input.ConfirmedTotal = new(int64(71000 * input.Items[0].Quantity))
	order := createMVPOrder(t, f, input, "paid-order")
	if _, err := f.db.Exec("UPDATE orders SET keep_until = ? WHERE id = ?", time.Now().Add(-time.Hour).Unix(), order.ID); err != nil {
		t.Fatal(err)
	}
	expiring := f.json(http.MethodGet, "/api/orders?status=expiring", "", "")
	requireInventoryStatus(t, expiring, http.StatusOK)
	if found := decodeInventoryResponse[orders.OrderPage](t, expiring).Orders; len(found) != 1 || found[0].ID != order.ID {
		t.Fatalf("expired reservation missing from review: %+v", found)
	}
	assertMVPStock(t, f, model, 4, 3)
	sendOrderAction(t, f, order.ID, "no-refund", orders.OrderAction{ExpectedRevision: 1, ConfirmedTotal: new(int64(213000)), Action: "cancel"}, http.StatusBadRequest)
	assertMVPStock(t, f, model, 4, 3)
	refundCancel := orders.OrderAction{ExpectedRevision: 1, ConfirmedTotal: new(int64(213000)), Action: "cancel",
		Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 213000, Reference: "REFUND-UJI-1"}}, RefundReason: "Pelanggan batal"}
	sendOrderAction(t, f, order.ID, "refund", refundCancel, http.StatusOK)
	sendOrderAction(t, f, order.ID, "refund", refundCancel, http.StatusOK)
	refundCancel.ExpectedRevision = 2
	sendOrderAction(t, f, order.ID, "refund-again", refundCancel, http.StatusConflict)
	assertMVPStock(t, f, model, 4, 0)
	saved := mvpOrderDetail(t, f, order.ID)
	if saved.Status != "cancelled" || saved.PaymentStatus != "refunded" {
		t.Fatalf("wrong refund result: %+v", saved)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='batalkan_keep' AND physical_before=physical_after AND reserved_before=3 AND reserved_after=0", 1)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='refund'", 1)

	filter := f.json(http.MethodGet, "/api/orders?payment=refunded", "", "")
	requireInventoryStatus(t, filter, http.StatusOK)
	if found := decodeInventoryResponse[orders.OrderPage](t, filter).Orders; len(found) != 1 || found[0].ID != order.ID {
		t.Fatalf("refund filter missing the refunded order: %+v", found)
	}
}

func TestMVPOrderRollbackLeavesNoReservationHistoryOrIdempotencyRecord(t *testing.T) {
	f := newInventoryFixture(t)
	left, right := f.createModel(), f.createModel()
	first := f.createMotif(left, `[{"size":"M","stock":3}]`).Variants[0]
	second := f.createMotif(right, `[{"size":"M","stock":1}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: first.ID, Quantity: 2},
		orders.OrderSelection{VariantID: second.ID, Quantity: 2})
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/orders", "rollback", input), http.StatusConflict)
	assertMVPStock(t, f, left, 3, 0)
	assertMVPStock(t, f, right, 1, 0)
	for _, table := range []string{"orders", "order_items", "inventory_requests", "order_events"} {
		f.count("SELECT COUNT(*) FROM "+table, 0)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 0)

	input.Items[1].Quantity = 1
	order := createMVPOrder(t, f, input, "rollback")
	sendOrderAction(t, f, order.ID, "prepared", orders.OrderAction{ExpectedRevision: 1, Action: "prepare"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "pay-before-complete", orders.OrderAction{ExpectedRevision: 2, ConfirmedTotal: new(int64(213000)), Action: "pay", PaymentMethod: "cash"}, http.StatusOK)
	if _, err := f.db.Exec(fmt.Sprintf(`CREATE TRIGGER fail_mvp_history BEFORE INSERT ON stock_movements
		WHEN NEW.reason='serah_terima' AND NEW.variant_id=%d
		BEGIN SELECT RAISE(ABORT, 'fixture abort'); END`, second.ID)); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, order.ID, "atomic-fulfillment", orders.OrderAction{ExpectedRevision: 3, Action: "complete"}, http.StatusInternalServerError)
	assertMVPStock(t, f, left, 3, 2)
	assertMVPStock(t, f, right, 1, 1)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Status != "prepared" {
		t.Fatalf("failed fulfillment changed status: %+v", saved)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='serah_terima'", 0)
	if _, err := f.db.Exec("DROP TRIGGER fail_mvp_history"); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, order.ID, "atomic-fulfillment", orders.OrderAction{ExpectedRevision: 3, Action: "complete"}, http.StatusOK)
	assertMVPStock(t, f, left, 1, 0)
	assertMVPStock(t, f, right, 0, 0)
}

func TestMVPOrderConcurrentRequestsCompeteForLastUnit(t *testing.T) {
	t.Run("shared", func(t *testing.T) { f := newInventoryFixture(t); competeForLastUnit(t, f, f) })
	for range 10 {
		t.Run("independent", func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "orders.db")
			competeForLastUnit(t, openInventoryFixture(t, path), openInventoryFixture(t, path))
		})
	}
}

func competeForLastUnit(t *testing.T, f, other inventoryFixture) {
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":1}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
	encoded, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}

	start := make(chan struct{})
	result := make(chan int, 2)
	var group sync.WaitGroup
	for i := 0; i < 2; i++ {
		group.Go(func() {
			<-start
			key := fmt.Sprintf("concurrent-order-%d", i)
			result <- sendInventoryRequest([]inventoryFixture{f, other}[i].router, http.MethodPost, "/api/orders", "application/json", key, bytes.NewReader(encoded)).Code
		})
	}
	close(start)
	group.Wait()
	close(result)
	statuses := map[int]int{}
	for status := range result {
		statuses[status]++
	}
	want := map[int]int{http.StatusCreated: 1, http.StatusConflict: 1}
	if !reflect.DeepEqual(statuses, want) {
		t.Fatalf("concurrent reservation results = %v, want %v", statuses, want)
	}
	assertMVPStock(t, f, model, 1, 1)
	f.count("SELECT COUNT(*) FROM orders", 1)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 1)
}

func TestMVPOrderConcurrentSameIdempotencyKey(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 2})
	encoded, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	result := make(chan int, 2)
	var group sync.WaitGroup
	for range 2 {
		group.Go(func() {
			<-start
			result <- sendInventoryRequest(f.router, http.MethodPost, "/api/orders", "application/json", "same-key-concurrent", bytes.NewReader(encoded)).Code
		})
	}
	close(start)
	group.Wait()
	close(result)
	for status := range result {
		if status != http.StatusCreated {
			t.Fatalf("status concurrent same-key = %d, seharusnya 201", status)
		}
	}
	assertMVPStock(t, f, model, 3, 2)
	f.count("SELECT COUNT(*) FROM orders", 1)
	f.count("SELECT COUNT(*) FROM notification_outbox WHERE event_type='order_created'", 1)
}

func TestMVPOrderAddPaidItemsAndCompleteOnlyTheRecordedQuantity(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":4}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000}}
	input.ConfirmedTotal = new(int64(71000 * input.Items[0].Quantity))
	order := createMVPOrder(t, f, input, "with-append")
	sendOrderAction(t, f, order.ID, "first-prepare", orders.OrderAction{ExpectedRevision: 1, Action: "prepare"}, http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodPatch, model, `{"name":"Model diperbarui","price":82000}`, ""), http.StatusNoContent)
	appendItems := orders.OrderAction{ExpectedRevision: 2, Action: "add_items", Items: []orders.OrderSelection{{VariantID: variant.ID, Quantity: 2}}}
	sendOrderAction(t, f, order.ID, "unconfirmed-append", appendItems, http.StatusConflict)
	assertMVPStock(t, f, model, 4, 1)
	appendItems.ConfirmedTotal = new(int64(235000))
	sendOrderAction(t, f, order.ID, "paid-append", appendItems, http.StatusOK)
	sendOrderAction(t, f, order.ID, "paid-append", appendItems, http.StatusOK)
	assertMVPStock(t, f, model, 4, 3)
	saved := mvpOrderDetail(t, f, order.ID)
	if saved.Status != "keep" || saved.Subtotal != 235000 || len(saved.Items) != 2 ||
		saved.Items[0].UnitPrice != 71000 || saved.Items[1].UnitPrice != 82000 ||
		saved.Items[0].PreparedQuantity != 1 || saved.Items[1].PreparedQuantity != 0 ||
		saved.PreparedQuantity != 1 || saved.Quantity != 3 {
		t.Fatalf("appending updated old item instead of preserving historical line: %+v", saved)
	}
	if len(saved.Events) == 0 || saved.Events[0].Kind != "add_items" || saved.Events[0].Detail == "" {
		t.Fatalf("add_items event detail kosong: %+v", saved.Events)
	}
	// Lunas 71rb + tambahan 164rb = sisa tagihan 164rb, belum bisa serah terima.
	if saved.PaymentStatus != "unpaid" || saved.OutstandingAmount != 164000 || saved.AmountPaid != 71000 {
		t.Fatalf("sisa tagihan tambahan salah: %+v", saved.Order)
	}
	sendOrderAction(t, f, order.ID, "second-prepare", orders.OrderAction{ExpectedRevision: 3, Action: "prepare"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "settle-unpaid", orders.OrderAction{ExpectedRevision: 4, Action: "complete"}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "pay-additional", orders.OrderAction{ExpectedRevision: 4, Action: "pay",
		ConfirmedTotal: new(int64(235000)),
		Payments:       []orders.PaymentEntryInput{{AccountID: 1, Amount: 64000}, {AccountID: 2, Amount: 100000, Reference: "TRX-TAMBAHAN"}}}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "settle-combined", orders.OrderAction{ExpectedRevision: 5, Action: "complete"}, http.StatusOK)
	assertMVPStock(t, f, model, 1, 0)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='serah_terima' AND physical_before=4 AND physical_after=1", 1)
}

func TestMVPOrderClientSuppliedPricesNeverBecomeSnapshots(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":2}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	body := fmt.Sprintf(`{
	  "customer_id":%d,"owner":"Kyan","channel":"btc","payment_status":"unpaid","payment_method":"cash",
	  "shipping_fee":500000,"subtotal":1,"items":[{"variant_id":%d,"quantity":1,"unit_price":1}]
	}`, customer.ID, variant.ID)
	// Tolak harga dari klien agar snapshot selalu berasal dari server.
	response := f.json(http.MethodPost, "/api/orders", body, "price-from-catalog")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM orders", 0)
}

func TestOrderContextualErrorsServerNowAndHistoryFilter(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":3}]`)
	variant := motif.Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Siti", Phone: "081234567899"})

	missingOrder := f.json(http.MethodGet, "/api/orders/99999", "", "")
	requireInventoryStatus(t, missingOrder, http.StatusNotFound)
	if !bytes.Contains(missingOrder.Body.Bytes(), []byte("Pesanan tidak ditemukan.")) {
		t.Fatalf("unexpected 404 message for order: %s", missingOrder.Body.String())
	}
	invalidOrder := f.json(http.MethodGet, "/api/orders/abc", "", "")
	requireInventoryStatus(t, invalidOrder, http.StatusBadRequest)
	if !bytes.Contains(invalidOrder.Body.Bytes(), []byte("ID pesanan tidak valid.")) {
		t.Fatalf("unexpected 400 message for order: %s", invalidOrder.Body.String())
	}
	missingCustomerOrder := sendMVP(t, f, http.MethodPost, "/api/orders", "missing-customer", mvpOrderInput(99999, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}))
	requireInventoryStatus(t, missingCustomerOrder, http.StatusNotFound)
	if !bytes.Contains(missingCustomerOrder.Body.Bytes(), []byte("Pelanggan tidak ditemukan.")) {
		t.Fatalf("unexpected 404 message for missing order customer: %s", missingCustomerOrder.Body.String())
	}

	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}), "server-now-order")
	listRes := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	if listRes.ServerNow <= 0 {
		t.Fatalf("missing server_now on GET /api/orders: %+v", listRes)
	}
	detailRes := decodeInventoryResponse[orders.OrderDetail](t, f.json(http.MethodGet, fmt.Sprintf("/api/orders/%d", order.ID), "", ""))
	if detailRes.ServerNow <= 0 {
		t.Fatalf("missing server_now on GET /api/orders/:order: %+v", detailRes)
	}
	prepRes := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if prepRes.ServerNow <= 0 {
		t.Fatalf("missing server_now on GET /api/orders/preparation: %+v", prepRes)
	}

	histRes := decodeInventoryResponse[inventory.StockHistory](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d/history?type=keep", model, motif.ID), "", ""))
	if len(histRes.Movements) != 1 || histRes.Movements[0].Reason != "keep" {
		t.Fatalf("expected 1 keep movement, got %+v", histRes.Movements)
	}
	badHist := f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d/history?type=unknown", model, motif.ID), "", "")
	requireInventoryStatus(t, badHist, http.StatusBadRequest)
}

func TestOrderStrictPaymentBeforeFulfillment(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Dewi", Phone: "081234560001"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 2}), "strict-pay-1")
	sendOrderAction(t, f, order.ID, "strict-prep", orders.OrderAction{ExpectedRevision: 1, Action: "prepare"}, http.StatusOK)

	sendOrderAction(t, f, order.ID, "strict-complete-unpaid", orders.OrderAction{ExpectedRevision: 2, Action: "complete"}, http.StatusConflict)
	assertMVPStock(t, f, model, 3, 2)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Status != "prepared" || saved.PaymentStatus != "unpaid" {
		t.Fatalf("unpaid complete mutated order: %+v", saved)
	}

	sendOrderAction(t, f, order.ID, "strict-pay", orders.OrderAction{ExpectedRevision: 2, ConfirmedTotal: new(int64(142000)), Action: "pay", PaymentMethod: "cash"}, http.StatusOK)
	assertMVPStock(t, f, model, 3, 2)
	sendOrderAction(t, f, order.ID, "strict-complete-paid", orders.OrderAction{ExpectedRevision: 3, Action: "complete"}, http.StatusOK)
	assertMVPStock(t, f, model, 1, 0)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Status != "completed" || saved.PaymentStatus != "paid" {
		t.Fatalf("paid complete failed: %+v", saved)
	}
}

func TestOrderReduceItemAndPartialRemoval(t *testing.T) {
	f := newInventoryFixture(t)
	left, right := f.createModel(), f.createModel()
	v1 := f.createMotif(left, `[{"size":"M","stock":5}]`).Variants[0]
	v2 := f.createMotif(right, `[{"size":"L","stock":4}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Rina", Phone: "081234560002"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		orders.OrderSelection{VariantID: v1.ID, Quantity: 3},
		orders.OrderSelection{VariantID: v2.ID, Quantity: 2},
	), "reduce-order")
	requireInventoryStatus(t, f.json(http.MethodPatch, left, `{"name":"Model Baru","price":99000}`, ""), http.StatusNoContent)

	detail := mvpOrderDetail(t, f, order.ID)
	sendOrderAction(t, f, order.ID, "reduce-prep", orders.OrderAction{ExpectedRevision: 1, Action: "prepare"}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)

	sendOrderAction(t, f, order.ID, "reduce-stale", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedRevision: detail.Revision - 1,
	}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "reduce-too-many", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 4, ExpectedRevision: detail.Revision,
	}, http.StatusBadRequest)

	sendOrderAction(t, f, order.ID, "reduce-one", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "reduce-one", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	assertMVPStock(t, f, left, 5, 2)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "prepared" || detail.Quantity != 4 || detail.Subtotal != 4*71000 ||
		detail.Items[0].Quantity != 2 || detail.Items[0].PreparedQuantity != 2 || detail.PreparedQuantity != 4 {
		t.Fatalf("unexpected state after partial reduce: %+v", detail)
	}

	sendOrderAction(t, f, order.ID, "remove-second", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[1].ID, RemoveQuantity: 2, ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	assertMVPStock(t, f, right, 4, 0)
	detail = mvpOrderDetail(t, f, order.ID)
	if len(detail.Items) != 1 || detail.Quantity != 2 || detail.Subtotal != 2*71000 {
		t.Fatalf("unexpected state after removing item line: %+v", detail)
	}

	sendOrderAction(t, f, order.ID, "remove-all", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 2, ExpectedRevision: detail.Revision,
	}, http.StatusConflict)
	assertMVPStock(t, f, left, 5, 2)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='kurangi_keep'", 2)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='reduce_item'", 2)

	sendOrderAction(t, f, order.ID, "pay-before-reduce", orders.OrderAction{ExpectedRevision: 4, ConfirmedTotal: new(int64(142000)), Action: "pay", Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 142000}}}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "reduce-paid", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedRevision: mvpOrderDetail(t, f, order.ID).Revision,
	}, http.StatusConflict)
}

func TestOrderEditInfoAndConcurrency(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Tia", Phone: "081234560003"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}), "edit-info-order")
	sendOrderAction(t, f, order.ID, "edit-prep", orders.OrderAction{ExpectedRevision: 1, Action: "prepare"}, http.StatusOK)
	detail := mvpOrderDetail(t, f, order.ID)

	addr := "Jl. Melati 10"
	fee := 15000
	note := "Kirim sore"
	sched := time.Now().Add(4 * time.Hour).Unix()

	sendOrderAction(t, f, order.ID, "edit-missing-ver", orders.OrderAction{
		Action: "edit_info", Channel: "courier", Address: &addr, ShippingFee: &fee,
	}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "edit-stale-ver", orders.OrderAction{
		Action: "edit_info", Channel: "courier", Address: &addr, ShippingFee: &fee, ExpectedRevision: detail.Revision - 1,
	}, http.StatusConflict)
	emptyAddr := "   "
	sendOrderAction(t, f, order.ID, "edit-no-addr", orders.OrderAction{
		Action: "edit_info", Channel: "courier", Address: &emptyAddr, ShippingFee: &fee, ExpectedRevision: detail.Revision,
	}, http.StatusBadRequest)

	sendOrderAction(t, f, order.ID, "edit-courier", orders.OrderAction{
		Action: "edit_info", Channel: "courier", Address: &addr, ShippingFee: &fee, Notes: &note, FulfillmentAt: &sched, ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	assertMVPStock(t, f, model, 3, 1)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "prepared" || detail.Channel != "courier" || detail.Address != addr || detail.ShippingFee != int64(fee) || detail.Notes != note ||
		len(detail.Items) != 1 || detail.Items[0].PreparedQuantity != 1 {
		t.Fatalf("unexpected edited order: %+v", detail)
	}

	sendOrderAction(t, f, order.ID, "edit-pay", orders.OrderAction{ExpectedRevision: 3, ConfirmedTotal: new(int64(86000)), Action: "pay", Payments: []orders.PaymentEntryInput{{AccountID: 3, Amount: 86000}}}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	newFee := 20000
	sendOrderAction(t, f, order.ID, "edit-paid-fee", orders.OrderAction{
		Action: "edit_info", ShippingFee: &newFee, ExpectedRevision: detail.Revision,
	}, http.StatusConflict)
	updatedNote := "Catatan baru"
	sendOrderAction(t, f, order.ID, "edit-paid-note", orders.OrderAction{
		Action: "edit_info", Notes: &updatedNote, ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Notes != updatedNote || saved.ShippingFee != int64(fee) {
		t.Fatalf("paid note edit failed: %+v", saved)
	}

	sendOrderAction(t, f, order.ID, "edit-complete", orders.OrderAction{ExpectedRevision: 5, Action: "complete"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "edit-after-complete", orders.OrderAction{
		Action: "edit_info", Notes: &note, ExpectedRevision: mvpOrderDetail(t, f, order.ID).Revision,
	}, http.StatusConflict)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='edit_info'", 2)
}

func TestOrderSameSecondEdits(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	v := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	repo := orders.New(f.db, notifications.NewEphemeral(f.db))
	now := time.Date(2026, 12, 20, 14, 59, 42, 0, orders.WIB)
	order, err := repo.Create(t.Context(), mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 2}), database.Operation{}, now)
	if err != nil {
		t.Fatal(err)
	}
	snapshot := mvpOrderDetail(t, f, order.ID)
	edit := func(note string) error {
		_, err := repo.Change(t.Context(), order.ID, orders.OrderAction{Action: "edit_info", Notes: &note, ExpectedRevision: snapshot.Revision}, database.Operation{}, now)
		return err
	}
	if err := edit("pertama"); err != nil {
		t.Fatal(err)
	}
	if err := edit("kedua"); !errors.Is(err, database.ErrConflict) {
		t.Fatalf("stale same-second edit: got %v, want conflict", err)
	}
	saved := mvpOrderDetail(t, f, order.ID)
	if saved.Revision != 2 || saved.Notes != "pertama" || saved.UpdatedAt != now.Unix() {
		t.Fatalf("unexpected order: %+v", saved)
	}
}

func TestOrderPaymentRequiresConfirmedSnapshot(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	v := f.createMotif(model, `[{"size":"M","stock":5,"price":70000}]`).Variants[0]
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	id := createMVPOrder(t, f, mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 2}), "create").ID
	old := mvpOrderDetail(t, f, id)
	sendOrderAction(t, f, id, "append", orders.OrderAction{ExpectedRevision: old.Revision, Action: "add_items", Items: []orders.OrderSelection{{VariantID: v.ID, Quantity: 1}}}, 200)
	pay := orders.OrderAction{Action: "pay", PaymentMethod: "cash", ExpectedRevision: old.Revision, ConfirmedTotal: new(old.Subtotal)}
	sendOrderAction(t, f, id, "stale", pay, 409)
	current := mvpOrderDetail(t, f, id)
	if current.Subtotal != 210000 || current.PaymentStatus != "unpaid" || current.Revision != 2 {
		t.Fatalf("bad payment state: %+v", current)
	}
	pay.ExpectedRevision = current.Revision
	sendOrderAction(t, f, id, "wrong-amount", pay, 409)
	pay.ConfirmedTotal = nil
	sendOrderAction(t, f, id, "missing-amount", pay, 409)
	pay.ConfirmedTotal = &current.Subtotal
	sendOrderAction(t, f, id, "correct", pay, 200)
	sendOrderAction(t, f, id, "correct", pay, 200)
	sendOrderAction(t, f, id, "duplicate", pay, 409)
	if saved := mvpOrderDetail(t, f, id); saved.Revision != 3 || saved.PaymentStatus != "paid" {
		t.Fatalf("payment replay: %+v", saved)
	}
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='pay'", 1)
}

func TestOrderActionRevisionRequired(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	v := f.createMotif(model, `[{"size":"M","stock":5}]`).Variants[0]
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	id := createMVPOrder(t, f, mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 2}), "create").ID
	sendOrderAction(t, f, id, "edit", orders.OrderAction{Action: "edit_info", ExpectedRevision: 1, Notes: new("awal")}, 200)
	before := mvpOrderDetail(t, f, id)
	for _, action := range []string{"pay", "prepare", "complete", "cancel", "add_items", "reduce_item", "edit_info"} {
		t.Run(action, func(t *testing.T) {
			for i, revision := range []any{nil, 0, -1, 1} {
				body := map[string]any{"action": action, "payment_method": "cash", "confirmed_total": 142000, "item_id": before.Items[0].ID, "remove_quantity": 1, "items": []orders.OrderSelection{{VariantID: v.ID, Quantity: 1}}}
				if revision != nil {
					body["expected_revision"] = revision
				}
				resp := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/orders/%d/actions", id), fmt.Sprintf("%s-%d", action, i), body)
				requireInventoryStatus(t, resp, 409)
				if !bytes.Contains(resp.Body.Bytes(), []byte("Versi pesanan")) {
					t.Fatal(resp.Body.String())
				}
			}
		})
	}
	after := mvpOrderDetail(t, f, id)
	after.ServerNow = before.ServerNow
	if !reflect.DeepEqual(before, after) {
		t.Fatal("rejected actions changed order")
	}
	assertMVPStock(t, f, model, 5, 2)
	if page := decodeInventoryResponse[orders.OrderPage](t, f.json("GET", "/api/orders?q=%23001", "", "")); len(page.Orders) != 1 || page.Orders[0].Revision != 2 {
		t.Fatalf("search by displayed ID: %+v", page)
	}
	if page := decodeInventoryResponse[orders.PreparationPage](t, f.json("GET", "/api/orders/preparation", "", "")); len(page.Orders) != 1 || page.Orders[0].Revision != 2 {
		t.Fatalf("picking revision: %+v", page)
	}
}

func TestOrderCompetingDevices(t *testing.T) {
	path := filepath.Join(t.TempDir(), "orders.db")
	a, b := openInventoryFixture(t, path), openInventoryFixture(t, path)
	model := a.createModel()
	v := a.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	c := createMVPCustomer(t, a, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	id := createMVPOrder(t, a, mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 2}), "create").ID
	race := func(first, second orders.OrderAction) {
		t.Helper()
		ready := make(chan struct{})
		result := make(chan int, 2)
		for i, act := range []orders.OrderAction{first, second} {
			send := prepareMVP(t, []inventoryFixture{a, b}[i], "POST", fmt.Sprintf("/api/orders/%d/actions", id), fmt.Sprintf("device-%d-%d", i, act.ExpectedRevision), act)
			go func() { <-ready; result <- send().Code }()
		}
		close(ready)
		x, y := <-result, <-result
		if !(x == 200 && y == 409 || x == 409 && y == 200) {
			t.Fatalf("concurrent statuses %d and %d", x, y)
		}
	}
	race(orders.OrderAction{Action: "edit_info", ExpectedRevision: 1, Notes: new("A")}, orders.OrderAction{Action: "edit_info", ExpectedRevision: 1, Notes: new("B")})
	sendOrderAction(t, a, id, "prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: 2}, 200)
	race(orders.OrderAction{Action: "pay", PaymentMethod: "cash", ConfirmedTotal: new(int64(142000)), ExpectedRevision: 3}, orders.OrderAction{Action: "complete", ExpectedRevision: 3})
	if got := mvpOrderDetail(t, b, id); got.Status != "prepared" || got.PaymentStatus != "paid" || got.Revision != 4 {
		t.Fatalf("premature settlement: %+v", got)
	}
	assertMVPStock(t, a, model, 3, 2)
	race(orders.OrderAction{Action: "cancel", RefundConfirmed: true, ConfirmedTotal: new(int64(142000)), ExpectedRevision: 4}, orders.OrderAction{Action: "complete", ExpectedRevision: 4})
	got := mvpOrderDetail(t, a, id)
	if got.Revision != 5 {
		t.Fatal(got.Revision)
	}
	switch got.Status {
	case "cancelled":
		assertMVPStock(t, b, model, 3, 0)
	case "completed":
		assertMVPStock(t, b, model, 1, 0)
	default:
		t.Fatal(got.Status)
	}
	a.count("SELECT count(*) FROM stock_movements WHERE reason IN ('serah_terima','batalkan_keep')", 1)
}

func TestOrderConfirmedTotalsRollback(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	v := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	input := mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.PaymentMethod = "cash"
	input.Channel, input.Address, input.ShippingFee = "direct", "Uji", 10000
	for _, amount := range []*int64{nil, new(int64(71000))} {
		input.ConfirmedTotal = amount
		requireInventoryStatus(t, sendMVP(t, f, "POST", "/api/orders", "create", input), 409)
	}
	assertMVPStock(t, f, model, 3, 0)
	input.ConfirmedTotal = new(int64(81000))
	id := createMVPOrder(t, f, input, "create").ID
	for _, action := range []orders.OrderAction{
		{Action: "add_items", ExpectedRevision: 1, Items: input.Items},
		{Action: "cancel", ExpectedRevision: 1, RefundConfirmed: true},
	} {
		sendOrderAction(t, f, id, "missing", action, 409)
		action.ConfirmedTotal = new(int64(71000))
		sendOrderAction(t, f, id, "incorrect", action, 409)
	}
	assertMVPStock(t, f, model, 3, 1)
	f.count("SELECT COUNT(*) FROM order_items", 1)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 1)
	f.count("SELECT COUNT(*) FROM inventory_requests WHERE scope LIKE 'orders:action:%'", 0)
	sendOrderAction(t, f, id, "refund", orders.OrderAction{Action: "cancel", ExpectedRevision: 1, RefundConfirmed: true, ConfirmedTotal: input.ConfirmedTotal}, 200)
	assertMVPStock(t, f, model, 3, 0)
}

func TestOrderRevisionMigrationAndPastSchedule(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "v5.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, s := range database.Migrations[:5] {
		if _, err := db.Exec(s); err != nil {
			t.Fatal(err)
		}
	}
	_, err = db.Exec(`PRAGMA user_version=5;
	INSERT INTO customers(id,name,phone) VALUES(1,'Uji','6281234567890');
	INSERT INTO products(id,name,price) VALUES(1,'Uji',70000);
	INSERT INTO motifs(id,product_id,name,image_url) VALUES(1,1,'Uji','');
	INSERT INTO variants(id,motif_id,size,price,stock,reserved) VALUES(1,1,'M',70000,3,2);
	INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
	VALUES(1,1,'Uji','6281234567890','Mama','btc','keep','unpaid','cash',140000,1700000123,1700000000,1700000123,1700000001);
	INSERT INTO order_items(order_id,variant_id,model_name,motif_name,size,quantity,unit_price) VALUES(1,1,'Uji','Uji','M',2,70000);`)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := database.Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	f := inventoryFixture{t: t, db: db, router: newRouter(db)}
	f.count("PRAGMA user_version", len(database.Migrations))
	f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)
	f.count("SELECT COUNT(*) FROM pragma_integrity_check WHERE integrity_check<>'ok'", 0)
	f.count("SELECT COUNT(*) FROM orders WHERE revision=1 AND updated_at=1700000001", 1)
	if _, err := db.Exec("UPDATE orders SET revision=0"); err == nil {
		t.Fatal("accepted invalid revision")
	}
	sendOrderAction(t, f, 1, "past", orders.OrderAction{Action: "edit_info", ExpectedRevision: 1, FulfillmentAt: new(int64(1700000000))}, 400)
	sendOrderAction(t, f, 1, "note", orders.OrderAction{Action: "edit_info", ExpectedRevision: 1, Notes: new("tetap")}, 200)
	got := mvpOrderDetail(t, f, 1)
	if got.Revision != 2 || got.FulfillmentAt != 1700000123 || got.Subtotal != 140000 || got.Quantity != 2 || got.Notes != "tetap" {
		t.Fatalf("migration or schedule lost: %+v", got)
	}
	f.count("SELECT COUNT(*) FROM variants WHERE reserved=2 AND stock=3", 1)
}

func TestOrderChecksSelectedSizeBeforeReservation(t *testing.T) {
	f := newInventoryFixture(t)
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	model := f.createModel()
	f.createMotif(model, `[{"size":"L","stock":3}]`)
	resp := f.json("POST", "/api/orders", fmt.Sprintf(`{"customer_id":%d,"owner":"Mama","channel":"btc","payment_status":"unpaid","payment_method":"cash","confirmed_total":71000,"items":[{"variant_id":1,"quantity":1,"expected_size":"M"}]}`, c.ID), "size-changed")
	requireInventoryStatus(t, resp, 409)
	assertMVPStock(t, f, model, 3, 0)
}

func TestOrderPriceReviewDetectsOffsettingCatalogChanges(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	defer func() { f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0) }()
	motif := f.createMotif(model, `[
		{"size":"M","stock":5},
		{"size":"L","stock":3,"price":75000},
		{"size":"XL","stock":3,"price":80000}
	]`)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	existing := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: motif.Variants[0].ID, Quantity: 1})
	id := createMVPOrder(t, f, existing, "existing").ID
	selections := []orders.OrderSelection{
		{VariantID: motif.Variants[0].ID, Quantity: 1, ExpectedUnitPrice: new(int64(71000))},
		{VariantID: motif.Variants[1].ID, Quantity: 1, ExpectedUnitPrice: new(int64(75000))},
		{VariantID: motif.Variants[2].ID, Quantity: 1, ExpectedUnitPrice: new(int64(80000))},
	}
	if _, err := f.db.Exec(`UPDATE variants SET price = CASE size WHEN 'L' THEN 85000 ELSE 70000 END
		WHERE id IN (?,?)`, selections[1].VariantID, selections[2].VariantID); err != nil {
		t.Fatal(err)
	}
	input := mvpOrderInput(customer.ID, selections...)
	input.ConfirmedTotal = new(int64(226000))
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/orders", "review-create", input), http.StatusConflict)
	action := orders.OrderAction{
		Action: "add_items", ExpectedRevision: 1, Items: selections, ConfirmedTotal: new(int64(297000)),
	}
	sendOrderAction(t, f, id, "review-add", action, http.StatusConflict)
	f.count("SELECT COUNT(*) FROM orders WHERE revision=1", 1)
	f.count("SELECT COUNT(*) FROM order_items", 1)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 1)
	f.count("SELECT COUNT(*) FROM inventory_requests WHERE scope LIKE 'orders:%'", 1)
	assertMVPStock(t, f, model, 5, 1)

	selections[1].ExpectedUnitPrice = new(int64(85000))
	selections[2].ExpectedUnitPrice = new(int64(70000))
	created := createMVPOrder(t, f, input, "review-create")
	if _, err := f.db.Exec("UPDATE variants SET price=90000 WHERE id=?", selections[1].VariantID); err != nil {
		t.Fatal(err)
	}
	if replay := createMVPOrder(t, f, input, "review-create"); replay != created {
		t.Fatalf("idempotent replay after price change created %v, want %v", replay, created)
	}
	got := mvpOrderDetail(t, f, created.ID)
	if got.Subtotal != *input.ConfirmedTotal || got.Items[1].UnitPrice != 85000 || got.Items[2].UnitPrice != 70000 {
		t.Fatalf("reviewed catalog prices were not snapshotted: %+v", got)
	}
}

func TestMVPOrderMotifLabelAdaptsWithoutChangingSnapshot(t *testing.T) {
	f := newInventoryFixture(t)
	path := f.createModel()
	first := f.createMotif(path, `[{"size":"M","stock":3}]`)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan uji", Phone: "081234567890"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{
		VariantID: first.Variants[0].ID, Quantity: 1,
	}), "adaptive-motif-order")

	checkLabel := func(hide bool) {
		t.Helper()
		detail := mvpOrderDetail(t, f, order.ID)
		response := f.json(http.MethodGet, "/api/orders/preparation", "", "")
		requireInventoryStatus(t, response, http.StatusOK)
		page := decodeInventoryResponse[orders.PreparationPage](t, response)
		if len(page.Orders) != 1 || len(page.Orders[0].Items) != 1 || len(detail.Items) != 1 {
			t.Fatalf("expected one order item in detail and picking: %+v, %+v", detail.Items, page.Orders)
		}
		for _, item := range []orders.OrderItem{detail.Items[0], page.Orders[0].Items[0]} {
			if item.HideMotifName != hide || item.MotifName != first.Name || item.VariantID != first.Variants[0].ID {
				t.Fatalf("hide motif=%t, unexpected snapshot: %+v", hide, item)
			}
		}
	}
	checkLabel(true)

	f.createMotif(path, `[{"size":"L","stock":2}]`)
	firstPath := fmt.Sprintf("%s/motifs/%d", path, first.ID)
	requireInventoryStatus(t, f.json(http.MethodPatch, firstPath, `{"name":"Nama katalog baru"}`, ""), http.StatusNoContent)
	checkLabel(false)
}

func TestCancelUnpaidOrderKeepsUnpaidPaymentStatus(t *testing.T) {
	f := newInventoryFixture(t)
	path := f.createModel()
	motif := f.createMotif(path, `[{"size":"M","stock":3,"price":70000}]`)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan batal", Phone: "081234567891"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: motif.Variants[0].ID, Quantity: 1})
	input.PaymentStatus = "unpaid"
	order := createMVPOrder(t, f, input, "cancel-unpaid-create")

	sendOrderAction(t, f, order.ID, "cancel-unpaid-act", orders.OrderAction{
		Action:           "cancel",
		ExpectedRevision: 1,
	}, http.StatusOK)

	detail := mvpOrderDetail(t, f, order.ID)
	if detail.Status != "cancelled" {
		t.Fatalf("status = %q, want cancelled", detail.Status)
	}
	if detail.PaymentStatus != "unpaid" {
		t.Fatalf("cancelled unpaid order payment_status = %q, want unpaid", detail.PaymentStatus)
	}
	if detail.AmountPaid != 0 || detail.AmountRefunded != 0 {
		t.Fatalf("unexpected ledger totals on unpaid cancelled order: paid=%d refunded=%d", detail.AmountPaid, detail.AmountRefunded)
	}
}
