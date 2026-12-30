package server

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestUndoMistakenHandoverRestoresReadyUnpaidWithoutCashMutation(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":3,"price":90000}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Sintetis", Phone: "081234567890"})
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
	order := createMVPOrder(t, f, input, "handover-create")
	sendOrderAction(t, f, order.ID, "handover-pay", orders.OrderAction{Action: "pay", ExpectedRevision: 1, ConfirmedTotal: new(int64(90000)), PaymentMethod: "cash"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "handover-prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: 2}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "handover-complete", orders.OrderAction{Action: "complete", ExpectedRevision: 3}, http.StatusOK)
	assertMVPStock(t, f, model, 2, 0)
	// Simulate a device clock ahead of the eventual corrected handover.
	const firstHandover = 4102444800
	if _, err := f.db.Exec("UPDATE order_events SET created_at=? WHERE order_id=? AND kind='complete'", firstHandover, order.ID); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, order.ID, "handover-refund", orders.OrderAction{Action: "refund", ExpectedRevision: 4, Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000, Reference: "refund-sintetis"}}, RefundReason: "belum dibayar"}, http.StatusOK)
	before := mvpOrderDetail(t, f, order.ID)
	if before.HandedOverAt != firstHandover || before.Status != "completed" || before.PaymentStatus != "refunded" || before.OutstandingAmount != 0 {
		t.Fatalf("failed to reproduce: %+v", before)
	}
	action := orders.OrderAction{Action: "undo_handover", ExpectedRevision: before.Revision, ConfirmedTotal: new(int64(90000)), Reason: "Barang belum diserahkan"}
	missingReason := action
	missingReason.Reason = ""
	sendOrderAction(t, f, order.ID, "missing-reason", missingReason, http.StatusBadRequest)
	stale := action
	stale.ExpectedRevision--
	sendOrderAction(t, f, order.ID, "stale", stale, http.StatusConflict)
	wrongTotal := action
	wrongTotal.ConfirmedTotal = new(int64(91000))
	sendOrderAction(t, f, order.ID, "wrong-total", wrongTotal, http.StatusConflict)
	// Reject correction when a subsequent stock event exists, even if balances match.
	if _, err := f.db.Exec(`INSERT INTO stock_movements(variant_id,size,reason,physical_before,physical_after,reserved_before,reserved_after) VALUES(?,'M','koreksi',2,2,0,0)`, variant.ID); err != nil {
		t.Fatal(err)
	}
	sendOrderAction(t, f, order.ID, "later-stock", action, http.StatusConflict)
	assertMVPStock(t, f, model, 2, 0)
	// Remove only the synthetic injected event to return the fixture to its original state.
	if _, err := f.db.Exec(`DELETE FROM stock_movements WHERE variant_id=? AND reason='koreksi'`, variant.ID); err != nil {
		t.Fatal(err)
	}
	f.count("SELECT COUNT(*) FROM order_payments", 2)
	f.count("SELECT COUNT(*) FROM finance_entries", 2)
	f.count("SELECT COUNT(*) FROM report_item_events WHERE qty=1", 1)
	sendOrderAction(t, f, order.ID, "undo-handover", action, http.StatusOK)
	sendOrderAction(t, f, order.ID, "undo-handover", action, http.StatusOK)
	after := mvpOrderDetail(t, f, order.ID)
	if after.HandedOverAt != 0 || after.Status != "prepared" || after.PaymentStatus != "unpaid" || after.OutstandingAmount != 90000 ||
		after.AmountPaid != 90000 || after.AmountRefunded != 90000 || after.Revision != before.Revision+1 ||
		after.FulfillmentAt != before.FulfillmentAt || after.KeepUntil != before.KeepUntil || after.Items[0].PreparedQuantity != 1 {
		t.Fatalf("unexpected corrected state: %+v", after)
	}
	assertMVPStock(t, f, model, 3, 1)
	f.count("SELECT COUNT(*) FROM order_payments", 2)
	f.count("SELECT COUNT(*) FROM finance_entries", 2)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='undo_handover'", 1)
	f.count("SELECT COUNT(*) FROM report_item_events WHERE qty=0 AND cause='reconcile'", 1)
	f.count("SELECT COUNT(*) FROM order_items WHERE report_key IS NULL", 1)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='koreksi_serah_terima' AND physical_before=2 AND physical_after=3 AND reserved_before=0 AND reserved_after=1", 1)
	action.ExpectedRevision = after.Revision
	sendOrderAction(t, f, order.ID, "duplicate-new-key", action, http.StatusConflict)
	sendOrderAction(t, f, order.ID, "complete-unpaid", orders.OrderAction{Action: "complete", ExpectedRevision: after.Revision}, http.StatusConflict)
	// Actual payment and fulfillment work afterwards; own stock deducts only once.
	sendOrderAction(t, f, order.ID, "actual-payment", orders.OrderAction{Action: "pay", ExpectedRevision: after.Revision, ConfirmedTotal: new(int64(90000)), PaymentMethod: "cash"}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "actual-complete", orders.OrderAction{Action: "complete", ExpectedRevision: after.Revision + 1}, http.StatusOK)
	assertMVPStock(t, f, model, 2, 0)
	final := mvpOrderDetail(t, f, order.ID)
	if final.HandedOverAt <= 0 || final.HandedOverAt == firstHandover || final.Status != "completed" || final.PaymentStatus != "paid" || final.OutstandingAmount != 0 ||
		final.AmountPaid-final.AmountRefunded != 90000 {
		t.Fatalf("unexpected final state: %+v", final)
	}
	f.count("SELECT COUNT(*) FROM report_item_keys", 2)
	f.count("SELECT COUNT(*) FROM report_item_events WHERE qty=1", 2)
	f.count("SELECT COUNT(*) FROM report_item_events WHERE qty=0", 1)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM stock_movements WHERE order_id=%d AND reason='serah_terima'", order.ID), 2)
}

func TestUndoMistakenHandoverDailyReportLockedAndRepaid(t *testing.T) {
	e := newReportEnv(t)
	clockAt(t, dayD, 12, 0, 0)
	id := e.ownOrder(t, 1, true)
	sendOrderAction(t, e.f, id, nextKey("prepare"), orders.OrderAction{Action: "prepare", ExpectedRevision: mvpOrderDetail(t, e.f, id).Revision}, http.StatusOK)
	sendOrderAction(t, e.f, id, nextKey("complete"), orders.OrderAction{Action: "complete", ExpectedRevision: mvpOrderDetail(t, e.f, id).Revision}, http.StatusOK)
	clockAt(t, dayD, 17, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	if locked.OwnNewPcs != 1 {
		t.Fatalf("first report: %+v", locked)
	}
	sendOrderAction(t, e.f, id, nextKey("refund"), orders.OrderAction{Action: "refund", ExpectedRevision: mvpOrderDetail(t, e.f, id).Revision,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "test-refund"}}, RefundReason: "Salah input"}, http.StatusOK)
	sendOrderAction(t, e.f, id, nextKey("undo-handover"), orders.OrderAction{Action: "undo_handover", ExpectedRevision: mvpOrderDetail(t, e.f, id).Revision,
		ConfirmedTotal: i64(71000), Reason: "Barang belum diserahkan"}, http.StatusOK)
	if again := e.report(t, dayD); again.MessageText != locked.MessageText {
		t.Fatal("locked report changed")
	}
	next := e.report(t, dayD1)
	if next.OwnNewPcs != 0 || next.OwnCorrPcs != -1 {
		t.Fatalf("next-period correction: %+v", next)
	}
	clockAt(t, dayD1, 10, 0, 0)
	e.pay(t, id)
	next = e.report(t, dayD1)
	if next.OwnNewPcs != 1 || next.OwnCorrPcs != -1 || next.Totals.OwnPcs != 0 {
		t.Fatalf("actual payment should count exactly once: %+v", next)
	}
}
