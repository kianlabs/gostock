package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"sync"
	"testing"
	"time"
)

func mvpOrderInput(customer int, selections ...OrderSelection) OrderInput {
	return OrderInput{
		CustomerID: customer, Owner: "Mama", Channel: "btc", PaymentStatus: "unpaid", PaymentMethod: "transfer",
		Items: selections,
	}
}

func createMVPOrder(t *testing.T, f inventoryFixture, input OrderInput, key string) OrderReceipt {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, "/api/orders", key, input)
	requireInventoryStatus(t, response, http.StatusCreated)
	return decodeInventoryResponse[OrderReceipt](t, response)
}

func mvpOrderDetail(t *testing.T, f inventoryFixture, id int) OrderDetail {
	t.Helper()
	response := f.json(http.MethodGet, fmt.Sprintf("/api/orders/%d", id), "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[OrderDetail](t, response)
}

func sendOrderAction(t *testing.T, f inventoryFixture, id int, key string, body OrderAction, want int) {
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
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Awal", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, OrderSelection{VariantID: first.Variants[0].ID, Quantity: 2},
		OrderSelection{VariantID: second.Variants[0].ID, Quantity: 1})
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
		CustomerInput{Name: "Nama baru", Phone: "081200001111"}), http.StatusOK)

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
	work := decodeInventoryResponse[PreparationPage](t, preparation)
	if len(work.Orders) != 1 || work.Orders[0].ID != order.ID || len(work.Orders[0].Items) != 2 ||
		work.Orders[0].Address != "Alamat kirim uji" || work.Orders[0].FulfillmentAt <= 0 {
		t.Fatalf("picking not grouped by order: %+v", work)
	}

	sendOrderAction(t, f, order.ID, "complete-too-soon", OrderAction{Action: "complete"}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "paid", OrderAction{Action: "pay", PaymentMethod: "cash"}, http.StatusOK)
	assertMVPStock(t, f, left, 3, 2)
	sendOrderAction(t, f, order.ID, "prepared", OrderAction{Action: "prepare"}, http.StatusOK)
	assertMVPStock(t, f, left, 3, 2)
	sendOrderAction(t, f, order.ID, "fulfilled", OrderAction{Action: "complete"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "fulfilled", OrderAction{Action: "complete"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "fulfill-again", OrderAction{Action: "complete"}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "cancel-completed", OrderAction{Action: "cancel", RefundConfirmed: true}, http.StatusConflict)
	assertMVPStock(t, f, left, 1, 0)
	assertMVPStock(t, f, right, 1, 0)
	saved = mvpOrderDetail(t, f, order.ID)
	if saved.Status != "completed" || saved.PaymentStatus != "paid" || saved.PaymentMethod != "cash" {
		t.Fatalf("unexpected fulfillment state: %+v", saved)
	}
	history := f.json(http.MethodGet, motifPath+"/history", "", "")
	requireInventoryStatus(t, history, http.StatusOK)
	movements := decodeInventoryResponse[StockHistory](t, history).Movements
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
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 3})
	input.PaymentStatus = "paid"
	order := createMVPOrder(t, f, input, "paid-order")
	if _, err := f.db.Exec("UPDATE orders SET keep_until = ? WHERE id = ?", time.Now().Add(-time.Hour).Unix(), order.ID); err != nil {
		t.Fatal(err)
	}
	expiring := f.json(http.MethodGet, "/api/orders?status=expiring", "", "")
	requireInventoryStatus(t, expiring, http.StatusOK)
	if found := decodeInventoryResponse[OrderPage](t, expiring).Orders; len(found) != 1 || found[0].ID != order.ID {
		t.Fatalf("expired reservation missing from review: %+v", found)
	}
	assertMVPStock(t, f, model, 4, 3)
	sendOrderAction(t, f, order.ID, "no-refund", OrderAction{Action: "cancel"}, http.StatusConflict)
	assertMVPStock(t, f, model, 4, 3)
	sendOrderAction(t, f, order.ID, "refund", OrderAction{Action: "cancel", RefundConfirmed: true}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "refund", OrderAction{Action: "cancel", RefundConfirmed: true}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "refund-again", OrderAction{Action: "cancel", RefundConfirmed: true}, http.StatusConflict)
	assertMVPStock(t, f, model, 4, 0)
	saved := mvpOrderDetail(t, f, order.ID)
	if saved.Status != "cancelled" || saved.PaymentStatus != "refunded" {
		t.Fatalf("wrong refund result: %+v", saved)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='batalkan_keep' AND physical_before=physical_after AND reserved_before=3 AND reserved_after=0", 1)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='refund'", 1)

	filter := f.json(http.MethodGet, "/api/orders?payment=refunded", "", "")
	requireInventoryStatus(t, filter, http.StatusOK)
	if found := decodeInventoryResponse[OrderPage](t, filter).Orders; len(found) != 1 || found[0].ID != order.ID {
		t.Fatalf("refund filter missing the refunded order: %+v", found)
	}
}

func TestMVPOrderRollbackLeavesNoReservationHistoryOrIdempotencyRecord(t *testing.T) {
	f := newInventoryFixture(t)
	left, right := f.createModel(), f.createModel()
	first := f.createMotif(left, `[{"size":"M","stock":3}]`).Variants[0]
	second := f.createMotif(right, `[{"size":"M","stock":1}]`).Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, OrderSelection{VariantID: first.ID, Quantity: 2},
		OrderSelection{VariantID: second.ID, Quantity: 2})
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/orders", "rollback", input), http.StatusConflict)
	assertMVPStock(t, f, left, 3, 0)
	assertMVPStock(t, f, right, 1, 0)
	for _, table := range []string{"orders", "order_items", "inventory_requests", "order_events"} {
		f.count("SELECT COUNT(*) FROM "+table, 0)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 0)

	input.Items[1].Quantity = 1
	order := createMVPOrder(t, f, input, "rollback")
	sendOrderAction(t, f, order.ID, "prepared", OrderAction{Action: "prepare"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "pay-before-complete", OrderAction{Action: "pay", PaymentMethod: "cash"}, http.StatusOK)
	if _, err := f.db.Exec(fmt.Sprintf(`CREATE TRIGGER fail_mvp_history BEFORE INSERT ON stock_movements
		WHEN NEW.reason='serah_terima' AND NEW.variant_id=%d
		BEGIN SELECT RAISE(ABORT, 'fixture abort'); END`, second.ID)); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, order.ID, "atomic-fulfillment", OrderAction{Action: "complete"}, http.StatusInternalServerError)
	assertMVPStock(t, f, left, 3, 2)
	assertMVPStock(t, f, right, 1, 1)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Status != "prepared" {
		t.Fatalf("failed fulfillment changed status: %+v", saved)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='serah_terima'", 0)
	if _, err := f.db.Exec("DROP TRIGGER fail_mvp_history"); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, order.ID, "atomic-fulfillment", OrderAction{Action: "complete"}, http.StatusOK)
	assertMVPStock(t, f, left, 1, 0)
	assertMVPStock(t, f, right, 0, 0)
}

func TestMVPOrderConcurrentRequestsCompeteForLastUnit(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":1}]`).Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 1})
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
			result <- sendInventoryRequest(f.router, http.MethodPost, "/api/orders", "application/json", key, bytes.NewReader(encoded)).Code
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

func TestMVPOrderAddPaidItemsAndCompleteOnlyTheRecordedQuantity(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":4}]`).Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 1})
	input.PaymentStatus = "paid"
	order := createMVPOrder(t, f, input, "with-append")
	sendOrderAction(t, f, order.ID, "first-prepare", OrderAction{Action: "prepare"}, http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodPatch, model, `{"name":"Model diperbarui","price":82000}`, ""), http.StatusNoContent)
	appendItems := OrderAction{Action: "add_items", Items: []OrderSelection{{VariantID: variant.ID, Quantity: 2}}}
	sendOrderAction(t, f, order.ID, "unconfirmed-append", appendItems, http.StatusConflict)
	assertMVPStock(t, f, model, 4, 1)
	appendItems.PaidConfirmed = true
	sendOrderAction(t, f, order.ID, "paid-append", appendItems, http.StatusOK)
	sendOrderAction(t, f, order.ID, "paid-append", appendItems, http.StatusOK)
	assertMVPStock(t, f, model, 4, 3)
	saved := mvpOrderDetail(t, f, order.ID)
	if saved.Status != "keep" || saved.Subtotal != 235000 || len(saved.Items) != 2 ||
		saved.Items[0].UnitPrice != 71000 || saved.Items[1].UnitPrice != 82000 {
		t.Fatalf("appending updated old item instead of preserving historical line: %+v", saved)
	}
	sendOrderAction(t, f, order.ID, "second-prepare", OrderAction{Action: "prepare"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "settle-combined", OrderAction{Action: "complete"}, http.StatusOK)
	assertMVPStock(t, f, model, 1, 0)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='serah_terima' AND physical_before=4 AND physical_after=1", 1)
}

func TestMVPOrderClientSuppliedPricesNeverBecomeSnapshots(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":2}]`).Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	body := fmt.Sprintf(`{
	  "customer_id":%d,"owner":"Kyan","channel":"btc","payment_status":"unpaid","payment_method":"cash",
	  "shipping_fee":500000,"subtotal":1,"items":[{"variant_id":%d,"quantity":1,"unit_price":1}]
	}`, customer.ID, variant.ID)
	response := f.json(http.MethodPost, "/api/orders", body, "price-from-catalog")
	requireInventoryStatus(t, response, http.StatusCreated)
	result := decodeInventoryResponse[OrderReceipt](t, response)
	saved := mvpOrderDetail(t, f, result.ID)
	if saved.Subtotal != 71000 || saved.ShippingFee != 0 || len(saved.Items) != 1 || saved.Items[0].UnitPrice != 71000 {
		t.Fatalf("catalog price and BTC shipping fee were overridden by input: %+v", saved)
	}
}

func TestMVPOrderDefaultKeepDeadlineUsesNextWarehouseReview(t *testing.T) {
	for _, test := range []struct {
		name string
		hour int
		day  int
	}{
		{name: "before review", hour: 14, day: 19},
		{name: "after review", hour: 15, day: 20},
	} {
		t.Run(test.name, func(t *testing.T) {
			now := time.Date(2026, time.December, 19, test.hour, 17, 0, 0, warehouseTime)
			keep, delivery, err := orderSchedule(OrderInput{}, now)
			expected := time.Date(2026, time.December, test.day, 15, 0, 0, 0, warehouseTime).Unix()
			if err != nil || keep != expected || delivery != expected {
				t.Fatalf("default schedule = %d/%d, %v, want both at %d", keep, delivery, err, expected)
			}
			if _, _, err := orderSchedule(OrderInput{KeepUntil: now.Add(24*time.Hour + time.Minute).Unix()}, now); err == nil {
				t.Fatal("deadline more than 24 hours was accepted")
			}
		})
	}
}

func TestOrderContextualErrorsServerNowAndHistoryFilter(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":3}]`)
	variant := motif.Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Siti", Phone: "081234567899"})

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
	missingCustomerOrder := sendMVP(t, f, http.MethodPost, "/api/orders", "missing-customer", mvpOrderInput(99999, OrderSelection{VariantID: variant.ID, Quantity: 1}))
	requireInventoryStatus(t, missingCustomerOrder, http.StatusNotFound)
	if !bytes.Contains(missingCustomerOrder.Body.Bytes(), []byte("Pelanggan tidak ditemukan.")) {
		t.Fatalf("unexpected 404 message for missing order customer: %s", missingCustomerOrder.Body.String())
	}

	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 1}), "server-now-order")
	listRes := decodeInventoryResponse[OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	if listRes.ServerNow <= 0 {
		t.Fatalf("missing server_now on GET /api/orders: %+v", listRes)
	}
	detailRes := decodeInventoryResponse[OrderDetail](t, f.json(http.MethodGet, fmt.Sprintf("/api/orders/%d", order.ID), "", ""))
	if detailRes.ServerNow <= 0 {
		t.Fatalf("missing server_now on GET /api/orders/:order: %+v", detailRes)
	}
	prepRes := decodeInventoryResponse[PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if prepRes.ServerNow <= 0 {
		t.Fatalf("missing server_now on GET /api/orders/preparation: %+v", prepRes)
	}

	// Verify server-side stock history type filter.
	histRes := decodeInventoryResponse[StockHistory](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d/history?type=keep", model, motif.ID), "", ""))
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
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Dewi", Phone: "081234560001"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 2}), "strict-pay-1")
	sendOrderAction(t, f, order.ID, "strict-prep", OrderAction{Action: "prepare"}, http.StatusOK)

	sendOrderAction(t, f, order.ID, "strict-complete-unpaid", OrderAction{Action: "complete"}, http.StatusConflict)
	assertMVPStock(t, f, model, 3, 2)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Status != "prepared" || saved.PaymentStatus != "unpaid" {
		t.Fatalf("unpaid complete mutated order: %+v", saved)
	}

	sendOrderAction(t, f, order.ID, "strict-pay", OrderAction{Action: "pay", PaymentMethod: "cash"}, http.StatusOK)
	assertMVPStock(t, f, model, 3, 2)
	sendOrderAction(t, f, order.ID, "strict-complete-paid", OrderAction{Action: "complete"}, http.StatusOK)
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
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Rina", Phone: "081234560002"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		OrderSelection{VariantID: v1.ID, Quantity: 3},
		OrderSelection{VariantID: v2.ID, Quantity: 2},
	), "reduce-order")
	requireInventoryStatus(t, f.json(http.MethodPatch, left, `{"name":"Model Baru","price":99000}`, ""), http.StatusNoContent)

	detail := mvpOrderDetail(t, f, order.ID)
	sendOrderAction(t, f, order.ID, "reduce-prep", OrderAction{Action: "prepare"}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)

	sendOrderAction(t, f, order.ID, "reduce-stale", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedUpdatedAt: detail.UpdatedAt - 1,
	}, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "reduce-too-many", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 4, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusBadRequest)

	sendOrderAction(t, f, order.ID, "reduce-one", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "reduce-one", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusOK)
	assertMVPStock(t, f, left, 5, 2)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "keep" || detail.Quantity != 4 || detail.Subtotal != 4*71000 {
		t.Fatalf("unexpected state after partial reduce: %+v", detail)
	}

	sendOrderAction(t, f, order.ID, "remove-second", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[1].ID, RemoveQuantity: 2, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusOK)
	assertMVPStock(t, f, right, 4, 0)
	detail = mvpOrderDetail(t, f, order.ID)
	if len(detail.Items) != 1 || detail.Quantity != 2 || detail.Subtotal != 2*71000 {
		t.Fatalf("unexpected state after removing item line: %+v", detail)
	}

	sendOrderAction(t, f, order.ID, "remove-all", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 2, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusConflict)
	assertMVPStock(t, f, left, 5, 2)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='kurangi_keep'", 2)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='reduce_item'", 2)

	sendOrderAction(t, f, order.ID, "pay-before-reduce", OrderAction{Action: "pay", PaymentMethod: "transfer"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "reduce-paid", OrderAction{
		Action: "reduce_item", ItemID: detail.Items[0].ID, RemoveQuantity: 1, ExpectedUpdatedAt: mvpOrderDetail(t, f, order.ID).UpdatedAt,
	}, http.StatusConflict)
}

func TestOrderEditInfoAndConcurrency(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Tia", Phone: "081234560003"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 1}), "edit-info-order")
	sendOrderAction(t, f, order.ID, "edit-prep", OrderAction{Action: "prepare"}, http.StatusOK)
	detail := mvpOrderDetail(t, f, order.ID)

	addr := "Jl. Melati 10"
	fee := 15000
	note := "Kirim sore"
	sched := time.Now().Add(4 * time.Hour).Unix()

	sendOrderAction(t, f, order.ID, "edit-missing-ver", OrderAction{
		Action: "edit_info", Channel: "courier", Address: &addr, ShippingFee: &fee,
	}, http.StatusBadRequest)
	sendOrderAction(t, f, order.ID, "edit-stale-ver", OrderAction{
		Action: "edit_info", Channel: "courier", Address: &addr, ShippingFee: &fee, ExpectedUpdatedAt: detail.UpdatedAt - 1,
	}, http.StatusConflict)
	emptyAddr := "   "
	sendOrderAction(t, f, order.ID, "edit-no-addr", OrderAction{
		Action: "edit_info", Channel: "courier", Address: &emptyAddr, ShippingFee: &fee, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusBadRequest)

	sendOrderAction(t, f, order.ID, "edit-courier", OrderAction{
		Action: "edit_info", Channel: "courier", Address: &addr, ShippingFee: &fee, Notes: &note, FulfillmentAt: &sched, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusOK)
	assertMVPStock(t, f, model, 3, 1)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "keep" || detail.Channel != "courier" || detail.Address != addr || detail.ShippingFee != int64(fee) || detail.Notes != note {
		t.Fatalf("unexpected edited order: %+v", detail)
	}

	sendOrderAction(t, f, order.ID, "edit-pay", OrderAction{Action: "pay", PaymentMethod: "transfer"}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	newFee := 20000
	sendOrderAction(t, f, order.ID, "edit-paid-fee", OrderAction{
		Action: "edit_info", ShippingFee: &newFee, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusConflict)
	updatedNote := "Catatan baru"
	sendOrderAction(t, f, order.ID, "edit-paid-note", OrderAction{
		Action: "edit_info", Notes: &updatedNote, ExpectedUpdatedAt: detail.UpdatedAt,
	}, http.StatusOK)
	if saved := mvpOrderDetail(t, f, order.ID); saved.Notes != updatedNote || saved.ShippingFee != int64(fee) {
		t.Fatalf("paid note edit failed: %+v", saved)
	}

	sendOrderAction(t, f, order.ID, "edit-reprep", OrderAction{Action: "prepare"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "edit-complete", OrderAction{Action: "complete"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "edit-after-complete", OrderAction{
		Action: "edit_info", Notes: &note, ExpectedUpdatedAt: mvpOrderDetail(t, f, order.ID).UpdatedAt,
	}, http.StatusConflict)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='edit_info'", 2)
}
