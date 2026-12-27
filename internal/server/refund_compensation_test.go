package server

import (
	"context"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/dashboard"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

func refundAs(t *testing.T, f inventoryFixture, orderID int, key, kind string, amount int64, want int) {
	t.Helper()
	sendOrderAction(t, f, orderID, key, orders.OrderAction{Action: "refund", ExpectedRevision: mvpOrderDetail(t, f, orderID).Revision,
		RefundReason: "Jahitan lepas", RefundKind: kind,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: amount, Reference: key}}}, want)
}

// Dua barang Sinergi (60.000 dan 40.000, potongan 10.000) lunas dan diserahkan.
func compensationFixture(t *testing.T) (inventoryFixture, synergy.Store, int, []orders.SynergyItem) {
	t.Helper()
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Kompensasi")
	big, small, deduction := int64(60000), int64(40000), int64(10000)
	id := createMVPOrder(t, f, synergyOrder(customerID,
		orders.SynergyInput{StoreID: store.ID, ItemName: "besar", Quantity: 1, SharePrice: &big, DeductionPerPcs: &deduction},
		orders.SynergyInput{StoreID: store.ID, ItemName: "kecil", Quantity: 1, SharePrice: &small, DeductionPerPcs: &deduction},
	), "comp-create").ID
	items := mvpOrderDetail(t, f, id).SynergyItems
	synergyAction(t, f, items[1].ID, "comp-reserve-2", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, items[1].ID, "comp-pickup-2", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	deliverSynergy(t, f, id, items[0].ID, 100000, "comp")
	return f, store, id, items
}

func requireBilling(t *testing.T, f inventoryFixture, id int, status string, outstanding, compensation int64) {
	t.Helper()
	got := mvpOrderDetail(t, f, id)
	if got.PaymentStatus != status || got.OutstandingAmount != outstanding || got.CompensationAmount != compensation {
		t.Fatalf("billing = %s sisa=%d kompensasi=%d; mau %s %d %d", got.PaymentStatus, got.OutstandingAmount,
			got.CompensationAmount, status, outstanding, compensation)
	}
}

func requireValidBackup(t *testing.T, f inventoryFixture) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "snapshot.db")
	if _, err := f.db.Exec("VACUUM INTO ?", path); err != nil {
		t.Fatal(err)
	}
	if err := backup.Verify(context.Background(), path); err != nil {
		t.Fatalf("verifikasi snapshot: %v", err)
	}
}

func TestCompensationKeepsSettlementAndBilling(t *testing.T) {
	f, store, id, _ := compensationFixture(t)
	if got := settlementPreview(t, f, store.ID).TotalDue; got != 80000 {
		t.Fatalf("setoran awal = %d", got)
	}
	// Tanpa jenis, refund sebagian ambigu dan tidak mengubah apa pun.
	refundAs(t, f, id, "comp-ambigu", "", 5000, http.StatusConflict)
	refundAs(t, f, id, "comp-invalid", "diskon", 5000, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM order_payments WHERE kind='refund'", 0)

	action := orders.OrderAction{Action: "refund", ExpectedRevision: mvpOrderDetail(t, f, id).Revision,
		RefundReason: "Jahitan lepas", RefundKind: "compensation",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 5000, Reference: "COMP-1"}}}
	sendOrderAction(t, f, id, "comp-ok", action, http.StatusOK)
	sendOrderAction(t, f, id, "comp-ok", action, http.StatusOK) // kiriman ulang
	requireBilling(t, f, id, "paid", 0, 5000)
	if got := settlementPreview(t, f, store.ID); got.TotalDue != 80000 || len(got.Items) != 2 {
		t.Fatalf("setoran setelah kompensasi = %+v", got)
	}
	// Tidak ada tagihan ulang, di detail maupun ringkasan.
	sendOrderAction(t, f, id, "comp-repay", orders.OrderAction{Action: "pay", ExpectedRevision: mvpOrderDetail(t, f, id).Revision,
		ConfirmedTotal: new(int64(100000)), Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 5000}}}, http.StatusConflict)
	f.count("SELECT COUNT(*) FROM orders WHERE payment_status='unpaid'", 0)
	// Buku Kas mencatat refund persis satu kali.
	if got := financeSummary(t, f, "period=all"); got.TotalIn != 100000 || got.TotalOut != 5000 {
		t.Fatalf("buku kas = %+v", got)
	}
	settled := createSettlement(t, f, "comp-settle", synergy.SettlementInput{StoreID: store.ID, ExpectedTotalDue: new(int64(80000)),
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 80000}}}, http.StatusCreated)
	if settled.TotalDue != 80000 {
		t.Fatalf("settlement = %+v", settled)
	}
	// Setelah disetor: kompensasi boleh, refund lain tetap wajib lewat retur.
	refundAs(t, f, id, "comp-after", "compensation", 1000, http.StatusOK)
	refundAs(t, f, id, "corr-after", "correction", 1000, http.StatusConflict)
	requireBilling(t, f, id, "paid", 0, 6000)
	requireValidBackup(t, f)
}

func TestCorrectionAndFullRefundRulesUnchanged(t *testing.T) {
	f, store, id, _ := compensationFixture(t)
	refundAs(t, f, id, "corr", "correction", 5000, http.StatusOK)
	requireBilling(t, f, id, "unpaid", 5000, 0)
	if got := settlementPreview(t, f, store.ID); len(got.Items) != 0 {
		t.Fatalf("koreksi harus menahan setoran: %+v", got)
	}
	// Belum lunas: kompensasi ditolak.
	refundAs(t, f, id, "comp-unpaid", "compensation", 1000, http.StatusConflict)
	sendOrderAction(t, f, id, "corr-pay", orders.OrderAction{Action: "pay", ExpectedRevision: mvpOrderDetail(t, f, id).Revision,
		ConfirmedTotal: new(int64(100000)), Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 5000}}}, http.StatusOK)
	// Kompensasi lalu koreksi: hanya koreksinya yang ditagih kembali.
	refundAs(t, f, id, "comp-then", "compensation", 4000, http.StatusOK)
	refundAs(t, f, id, "corr-then", "correction", 7000, http.StatusOK)
	requireBilling(t, f, id, "unpaid", 7000, 4000)
	response := f.json(http.MethodGet, "/api/dashboard", "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	if got := decodeInventoryResponse[dashboard.Dashboard](t, response); got.Unpaid != 1 || got.UnpaidAmount != 7000 {
		t.Fatalf("dasbor = %+v", got)
	}
	// Kompensasi atas seluruh dana ditolak; refund penuh tetap menutup pesanan.
	sendOrderAction(t, f, id, "corr-pay-2", orders.OrderAction{Action: "pay", ExpectedRevision: mvpOrderDetail(t, f, id).Revision,
		ConfirmedTotal: new(int64(100000)), Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 7000}}}, http.StatusOK)
	refundAs(t, f, id, "comp-all", "compensation", 96000, http.StatusConflict)
	refundAs(t, f, id, "full", "", 96000, http.StatusOK)
	if got := mvpOrderDetail(t, f, id); got.PaymentStatus != "refunded" || got.OutstandingAmount != 0 {
		t.Fatalf("refund penuh = %+v", got.Order)
	}
	if got := settlementPreview(t, f, store.ID); len(got.Items) != 0 {
		t.Fatalf("refund penuh harus keluar dari setoran: %+v", got)
	}
	requireValidBackup(t, f)
}

func TestReturnAfterCompensation(t *testing.T) {
	f, store, id, items := compensationFixture(t)
	refundAs(t, f, id, "comp", "compensation", 5000, http.StatusOK)
	// Retur diajukan: niat belum jelas, kompensasi baru ditolak.
	synergyAction(t, f, items[0].ID, "ret-req", synergy.ItemAction{Action: "return_request"}, http.StatusOK)
	refundAs(t, f, id, "comp-returning", "compensation", 1000, http.StatusConflict)
	// Aturan retur tetap: kelebihan dana bersih atas sisa tagihan (95.000 - 40.000).
	synergyAction(t, f, items[0].ID, "ret-wrong", synergy.ItemAction{Action: "return_confirm",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 60000, Reference: "RET-X"}}}, http.StatusConflict)
	synergyAction(t, f, items[0].ID, "ret-ok", synergy.ItemAction{Action: "return_confirm",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 55000, Reference: "RET-1"}}}, http.StatusOK)
	// Kompensasi sudah tertutup retur, jadi tidak membebaskan koreksi berikutnya.
	requireBilling(t, f, id, "paid", 0, 0)
	if got := settlementPreview(t, f, store.ID); got.TotalDue != 30000 || len(got.Items) != 1 {
		t.Fatalf("setoran setelah retur = %+v", got)
	}
	refundAs(t, f, id, "corr-after-return", "correction", 10000, http.StatusOK)
	requireBilling(t, f, id, "unpaid", 10000, 0)
	requireValidBackup(t, f)
}

// Retur barang yang lebih murah dari kompensasi: tidak ada kelebihan dana,
// sisa kompensasi yang masih berlaku menjaga pesanan tetap lunas.
func TestReturnSmallerThanCompensationStaysPaid(t *testing.T) {
	f, store, id, items := compensationFixture(t)
	refundAs(t, f, id, "comp-big", "compensation", 50000, http.StatusOK)
	synergyAction(t, f, items[1].ID, "ret-small", synergy.ItemAction{Action: "return_confirm"}, http.StatusOK)
	requireBilling(t, f, id, "paid", 0, 10000)
	if got := settlementPreview(t, f, store.ID); got.TotalDue != 50000 || len(got.Items) != 1 {
		t.Fatalf("setoran = %+v", got)
	}
	requireValidBackup(t, f)
}

func TestCompensationRequiresDeliveredOrder(t *testing.T) {
	f, model, variantID, customerID := paymentFixture(t)
	input := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	input.PaymentStatus, input.PaymentMethod, input.ConfirmedTotal = "paid", "cash", new(int64(71000))
	id := createMVPOrder(t, f, input, "comp-keep").ID
	refundAs(t, f, id, "comp-early", "compensation", 1000, http.StatusConflict)
	assertMVPStock(t, f, model, 10, 1)
	refundAs(t, f, id, "plain-early", "", 1000, http.StatusOK) // aturan sebelum serah terima tidak berubah
	requireBilling(t, f, id, "unpaid", 1000, 0)
}

// Rekap Harian menghitung barang, bukan refund: jumlah dan kewajiban tetap.
func TestCompensationKeepsDailyReportQuantity(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	id, itemID := e.synergyOrderFor(t, "Dinan", "rok rekap", 2, 85000, i64(10000))
	deliverSynergy(t, e.f, id, itemID, 170000, nextKey("comp-rekap"))
	before := e.report(t, dayD)
	refundAs(t, e.f, id, nextKey("comp-rekap-refund"), "compensation", 20000, http.StatusOK)
	after := e.report(t, dayD)
	if before.Totals.Obligation != 150000 || after.Totals != before.Totals || len(after.Drift) != 0 {
		t.Fatalf("rekap berubah: %+v -> %+v drift=%+v", before.Totals, after.Totals, after.Drift)
	}
	requireValidBackup(t, e.f)
}
