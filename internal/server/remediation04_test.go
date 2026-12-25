package server

import (
	"net/http"
	"testing"

	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

// EXT006-A: atomic cancellation fence menolak late-arrival POST lama setelah
// rekonsiliasi menyatakan operasi dibatalkan.
func TestRemediation04ReconcileCancellationFence(t *testing.T) {
	f, _, _, _ := paymentFixture(t)
	inst := decodeInventoryResponse[struct {
		DBInstanceID string `json:"db_instance_id"`
	}](t, f.json(http.MethodGet, "/api/operations/instance", "", ""))

	// Reconcile mismatch DB tidak boleh menulis tombstone ke DB yang salah.
	mismatch := decodeInventoryResponse[struct {
		Status string `json:"status"`
	}](t, sendMVP(t, f, http.MethodPost, "/api/operations/reconcile", "", map[string]any{
		"scope": "finance:manual", "key": "fence-mismatch-1", "db_instance_id": "00000000000000000000000000000000",
	}))
	if mismatch.Status != "db_mismatch" {
		t.Fatalf("mismatch status = %s, want db_mismatch", mismatch.Status)
	}
	f.count("SELECT COUNT(*) FROM aborted_operations WHERE key='fence-mismatch-1'", 0)

	// Reconcile operasi belum masuk -> aborted + tombstone terpasang.
	aborted := decodeInventoryResponse[struct {
		Status string `json:"status"`
	}](t, sendMVP(t, f, http.MethodPost, "/api/operations/reconcile", "", map[string]any{
		"scope": "finance:manual", "key": "fence-delayed-1", "db_instance_id": inst.DBInstanceID,
	}))
	if aborted.Status != "aborted" {
		t.Fatalf("reconcile status = %s, want aborted", aborted.Status)
	}
	f.count("SELECT COUNT(*) FROM aborted_operations WHERE scope='finance:manual' AND key='fence-delayed-1'", 1)

	// Late arrival dengan kunci yang sudah di-fence wajib ditolak 409 tanpa write!
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/finance/manual", "fence-delayed-1",
		finance.ManualInput{Category: "packing", Amount: 5000, AccountID: 1}), http.StatusConflict)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE source_kind='manual'", 0)

	// Operasi yang sudah commit tetap mengembalikan committed saat direconcile.
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/finance/manual", "fence-committed-1",
		finance.ManualInput{Category: "packing", Amount: 7000, AccountID: 1}), http.StatusCreated)
	committed := decodeInventoryResponse[struct {
		Status string `json:"status"`
	}](t, sendMVP(t, f, http.MethodPost, "/api/operations/reconcile", "", map[string]any{
		"scope": "finance:manual", "key": "fence-committed-1", "db_instance_id": inst.DBInstanceID,
	}))
	if committed.Status != "committed" {
		t.Fatalf("committed reconcile = %s, want committed", committed.Status)
	}
}

// NEW03-FIN01: seluruh skenario A–E kebijakan final ongkir pesanan kosong.
func TestRemediation04EmptyOrderShippingScenarios(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko FIN01")
	share, deduction := int64(90000), int64(10000)

	// Skenario A: Pembayaran penuh 100k (90k barang + 10k ongkir), cancel penuh -> cancelled/refunded/0.
	total100 := int64(100000)
	inA := synergyOrder(customerID, orders.SynergyInput{StoreID: store.ID, ItemName: "A", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction})
	inA.Channel, inA.Address, inA.ShippingFee = "courier", "Jl A", 10000
	inA.PaymentStatus, inA.ConfirmedTotal = "paid", &total100
	inA.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: total100}}
	idA := createMVPOrder(t, f, inA, "fin01-a-create").ID
	dA := mvpOrderDetail(t, f, idA)
	sendOrderAction(t, f, idA, "fin01-a-cancel", orders.OrderAction{
		Action: "cancel", ExpectedRevision: dA.Revision, ConfirmedTotal: &total100,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: total100, Reference: "FIN01-A"}},
	}, http.StatusOK)
	dA = mvpOrderDetail(t, f, idA)
	if dA.Status != "cancelled" || dA.PaymentStatus != "refunded" || dA.OutstandingAmount != 0 || dA.RefundDue != 0 {
		t.Fatalf("Scenario A = status:%s pay:%s out:%d refDue:%d", dA.Status, dA.PaymentStatus, dA.OutstandingAmount, dA.RefundDue)
	}

	// Skenario B: Refund bertahap (90k barang -> keep, out=0, refDue=10k, pay ditolak -> refund 10k -> auto cancelled!).
	idB := createMVPOrder(t, f, inA, "fin01-b-create").ID
	itemB := mvpOrderDetail(t, f, idB).SynergyItems[0]
	synergyAction(t, f, itemB.ID, "fin01-b-cancel-item", synergy.ItemAction{
		Action: "cancel", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000, Reference: "FIN01-B1"}},
	}, http.StatusOK)
	dB := mvpOrderDetail(t, f, idB)
	if dB.Status != "keep" || dB.Quantity != 0 || dB.OutstandingAmount != 0 || dB.RefundDue != 10000 {
		t.Fatalf("Scenario B mid = status:%s qty:%d out:%d refDue:%d", dB.Status, dB.Quantity, dB.OutstandingAmount, dB.RefundDue)
	}
	// pay/prepare/complete wajib ditolak di backend!
	sendOrderAction(t, f, idB, "fin01-b-pay-reject", orders.OrderAction{
		Action: "pay", ExpectedRevision: dB.Revision, ConfirmedTotal: new(int64(10000)), PaymentMethod: "cash",
	}, http.StatusConflict)
	sendOrderAction(t, f, idB, "fin01-b-prep-reject", orders.OrderAction{Action: "prepare", ExpectedRevision: dB.Revision}, http.StatusConflict)
	sendOrderAction(t, f, idB, "fin01-b-refund-ship", orders.OrderAction{
		Action: "refund", ExpectedRevision: dB.Revision, RefundReason: "Ongkir batal sebelum kirim",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 10000, Reference: "FIN01-B2"}},
	}, http.StatusOK)
	dB = mvpOrderDetail(t, f, idB)
	if dB.Status != "cancelled" || dB.PaymentStatus != "refunded" || dB.OutstandingAmount != 0 || dB.RefundDue != 0 {
		t.Fatalf("Scenario B closed = status:%s pay:%s out:%d refDue:%d", dB.Status, dB.PaymentStatus, dB.OutstandingAmount, dB.RefundDue)
	}

	// Skenario C: Pesanan belum dibayar -> cancel item terakhir langsung cancelled tanpa kas fiktif.
	inC := synergyOrder(customerID, orders.SynergyInput{StoreID: store.ID, ItemName: "C", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction})
	inC.Channel, inC.Address, inC.ShippingFee = "courier", "Jl C", 10000
	idC := createMVPOrder(t, f, inC, "fin01-c-create").ID
	itemC := mvpOrderDetail(t, f, idC).SynergyItems[0]
	synergyAction(t, f, itemC.ID, "fin01-c-cancel", synergy.ItemAction{Action: "cancel"}, http.StatusOK)
	dC := mvpOrderDetail(t, f, idC)
	if dC.Status != "cancelled" || dC.AmountRefunded != 0 || dC.OutstandingAmount != 0 {
		t.Fatalf("Scenario C = status:%s refunded:%d out:%d", dC.Status, dC.AmountRefunded, dC.OutstandingAmount)
	}

	// Skenario D: Pembayaran sebagian (40k dari 100k) -> refund hanya 40k, auto cancelled!
	inD := inC
	idD := createMVPOrder(t, f, inD, "fin01-d-create").ID
	if _, err := f.db.Exec(`INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,created_at)
		VALUES (?, 'payment', 40000, 1, 'Kas tunai', 'cash', 'DP', 'FIN01-DP', 100)`, idD); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,source_kind,source_id,source_key,created_at)
		SELECT 'in','customer_payment',amount,account_id,account_label,method,created_at,'order_payment',id,'order_payment:'||id,created_at FROM order_payments WHERE order_id=?`, idD); err != nil {
		t.Fatal(err)
	}
	itemD := mvpOrderDetail(t, f, idD).SynergyItems[0]
	synergyAction(t, f, itemD.ID, "fin01-d-cancel-item", synergy.ItemAction{
		Action: "cancel", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 30000, Reference: "FIN01-D1"}},
	}, http.StatusOK)
	dD := mvpOrderDetail(t, f, idD)
	if dD.Status != "keep" || dD.OutstandingAmount != 0 || dD.RefundDue != 10000 {
		t.Fatalf("Scenario D mid = status:%s out:%d refDue:%d", dD.Status, dD.OutstandingAmount, dD.RefundDue)
	}
	sendOrderAction(t, f, idD, "fin01-d-refund-rest", orders.OrderAction{
		Action: "refund", ExpectedRevision: dD.Revision, RefundReason: "Sisa DP batal",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 10000, Reference: "FIN01-D2"}},
	}, http.StatusOK)
	dD = mvpOrderDetail(t, f, idD)
	if dD.Status != "cancelled" || dD.PaymentStatus != "refunded" || dD.OutstandingAmount != 0 || dD.AmountRefunded != 40000 {
		t.Fatalf("Scenario D closed = status:%s pay:%s out:%d ref:%d", dD.Status, dD.PaymentStatus, dD.OutstandingAmount, dD.AmountRefunded)
	}
}

// A recovered order receipt returns only the original ID, preventing duplicate
// create when the browser lost the initial response.
func TestRemediation04RecoveredOrderReceiptID(t *testing.T) {
	f, _, variantID, customerID := paymentFixture(t)
	d := createMVPOrder(t, f, mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1}), "rem04-order-id")
	response := decodeInventoryResponse[struct {
		Status  string `json:"status"`
		OrderID int    `json:"order_id"`
	}](t, sendMVP(t, f, http.MethodPost, "/api/operations/reconcile", "", map[string]any{
		"scope": "orders:create", "key": "rem04-order-id",
	}))
	if response.Status != "committed" || response.OrderID != d.ID {
		t.Fatalf("recovered receipt = %+v, want committed order %d", response, d.ID)
	}
	f.count("SELECT COUNT(*) FROM orders", 1)
}
