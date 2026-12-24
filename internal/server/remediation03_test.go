package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/auth"
	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

func TestOperationsStatusAndAuthGate(t *testing.T) {
	f, _, _, _ := paymentFixture(t)
	// Unauthorized lookup ditolak oleh middleware auth saat router produksi dipakai.
	dir := t.TempDir()
	const syntheticPIN = "628419"
	if err := auth.ConfigurePIN(t.Context(), f.db, dir, strings.NewReader(syntheticPIN+"\n"+syntheticPIN+"\n"), false); err != nil {
		t.Fatal(err)
	}
	admin, err := auth.New(f.db, dir, false)
	if err != nil {
		t.Fatal(err)
	}
	notifier := notifications.NewEphemeral(f.db)
	protected := buildRouter(f.db, admin, nil, notifier)
	w := httptest.NewRecorder()
	protected.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/operations/status?scope=finance:manual&key=k1", nil))
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status lookup = %d, want 401", w.Code)
	}
	w = httptest.NewRecorder()
	protected.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/operations/instance", nil))
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated instance lookup = %d, want 401", w.Code)
	}

	// Parameter rusak ditolak 400.
	requireInventoryStatus(t, f.json(http.MethodGet, "/api/operations/status?scope=bad!scope&key=k1", "", ""), http.StatusBadRequest)
	requireInventoryStatus(t, f.json(http.MethodGet, "/api/operations/status?scope=finance:manual&key=", "", ""), http.StatusBadRequest)

	// Belum ada -> unresolved (bukan not_found terminal — EXT006-A).
	before := decodeInventoryResponse[struct {
		Status       string `json:"status"`
		DBInstanceID string `json:"db_instance_id"`
	}](t, f.json(http.MethodGet, "/api/operations/status?scope=finance:manual&key=op-rem03-1", "", ""))
	if before.Status != "unresolved" || len(before.DBInstanceID) != 32 {
		t.Fatalf("before status = %+v", before)
	}

	// Setelah commit -> committed dengan db_instance_id sama.
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/finance/manual", "op-rem03-1",
		finance.ManualInput{Category: "packing", Amount: 5000, AccountID: 1}), http.StatusCreated)
	after := decodeInventoryResponse[struct {
		Status       string `json:"status"`
		DBInstanceID string `json:"db_instance_id"`
	}](t, f.json(http.MethodGet, "/api/operations/status?scope=finance:manual&key=op-rem03-1", "", ""))
	if after.Status != "committed" || after.DBInstanceID != before.DBInstanceID {
		t.Fatalf("after status = %+v, want committed with instance %s", after, before.DBInstanceID)
	}

	// Reset PIN pada database YANG SAMA tidak boleh mengubah db_instance_id (EXT006-C).
	if err := auth.ConfigurePIN(t.Context(), f.db, dir, strings.NewReader("719352\n719352\n"), true); err != nil {
		t.Fatal(err)
	}
	resetInst := decodeInventoryResponse[struct {
		DBInstanceID string `json:"db_instance_id"`
	}](t, f.json(http.MethodGet, "/api/operations/instance", "", ""))
	if resetInst.DBInstanceID != before.DBInstanceID {
		t.Fatalf("EXT006-C: db_instance_id changed after same-DB PIN reset: %s -> %s", before.DBInstanceID, resetInst.DBInstanceID)
	}
}

func TestRemediation03New15RefundSourceMatrix(t *testing.T) {
	f, _, variantID, customerID := paymentFixture(t)

	// 1. Mixed payment dengan scalar legacy cash -> wajib ditolak 400 tanpa refund.
	mixedCash := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	mixedCash.PaymentStatus = "paid"
	mixedCash.PaymentMethod = "cash"
	mixedCash.ConfirmedTotal = new(int64(71000))
	mixedCash.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 21000}, {AccountID: 2, Amount: 50000, Reference: "MC-1"}}
	id1 := createMVPOrder(t, f, mixedCash, "new15-mc-create").ID
	d1 := mvpOrderDetail(t, f, id1)
	sendOrderAction(t, f, id1, "new15-mc-cancel", orders.OrderAction{
		Action: "cancel", ExpectedRevision: d1.Revision, ConfirmedTotal: new(int64(71000)), RefundConfirmed: true,
	}, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM order_payments WHERE order_id=1 AND kind='refund'", 0)

	// 2. Mixed payment dengan scalar legacy transfer -> wajib ditolak 400.
	mixedTrf := mixedCash
	mixedTrf.PaymentMethod = "transfer"
	mixedTrf.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 21000}, {AccountID: 2, Amount: 50000, Reference: "MT-1"}}
	id2 := createMVPOrder(t, f, mixedTrf, "new15-mt-create").ID
	d2 := mvpOrderDetail(t, f, id2)
	sendOrderAction(t, f, id2, "new15-mt-cancel", orders.OrderAction{
		Action: "cancel", ExpectedRevision: d2.Revision, ConfirmedTotal: new(int64(71000)), RefundConfirmed: true,
	}, http.StatusBadRequest)

	// 3. Explicit split refund pada mixed payment -> 200 & duplicate key idempoten.
	splitCancel := orders.OrderAction{
		Action: "cancel", ExpectedRevision: d1.Revision, ConfirmedTotal: new(int64(71000)),
		Payments: []orders.PaymentEntryInput{
			{AccountID: 1, Amount: 21000, Reference: "REF-C"},
			{AccountID: 2, Amount: 50000, Reference: "REF-B"},
		},
	}
	sendOrderAction(t, f, id1, "new15-split-ok", splitCancel, http.StatusOK)
	sendOrderAction(t, f, id1, "new15-split-ok", splitCancel, http.StatusOK)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM order_payments WHERE order_id=%d AND kind='refund'", id1), 2)

	// 4. All-cash payment -> shorthand refund_confirmed=true tanpa payment rows tetap diizinkan.
	allCash := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	allCash.PaymentStatus = "paid"
	allCash.PaymentMethod = "cash"
	allCash.ConfirmedTotal = new(int64(71000))
	allCash.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000}}
	id3 := createMVPOrder(t, f, allCash, "new15-cash-create").ID
	d3 := mvpOrderDetail(t, f, id3)
	sendOrderAction(t, f, id3, "new15-cash-cancel", orders.OrderAction{
		Action: "cancel", ExpectedRevision: d3.Revision, ConfirmedTotal: new(int64(71000)), RefundConfirmed: true,
	}, http.StatusOK)

	// 5. Histori unknown -> wajib ditolak 400 tanpa sumber eksplisit.
	if _, err := f.db.Exec(`INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,is_historical,created_at)
		VALUES (?, 'payment', 10000, 5, 'Rekening tidak diketahui', 'unknown', 'Histori', 'HIST-UNK', 1, 100)`, id2); err != nil {
		t.Fatal(err)
	}
	d2After := mvpOrderDetail(t, f, id2)
	sendOrderAction(t, f, id2, "new15-unk-cancel", orders.OrderAction{
		Action: "cancel", ExpectedRevision: d2After.Revision, ConfirmedTotal: new(int64(71000)), RefundConfirmed: true,
	}, http.StatusBadRequest)
}

func TestRemediation03New05AShippingNotTrapped(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Ongkir")
	share, deduction, total := int64(90000), int64(10000), int64(100000)
	input := synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Terakhir", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction,
	})
	input.Channel = "courier"
	input.Address = "Jl Uji"
	input.ShippingFee = 10000
	input.PaymentStatus = "paid"
	input.ConfirmedTotal = &total
	input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: total}}
	id := createMVPOrder(t, f, input, "new05a-ship-create").ID
	item := mvpOrderDetail(t, f, id).SynergyItems[0]

	synergyAction(t, f, item.ID, "new05a-ship-cancel", synergy.ItemAction{
		Action: "cancel", Reason: "Batal sebelum kirim",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000, Reference: "R-90K"}},
	}, http.StatusOK)
	afterItemCancel := mvpOrderDetail(t, f, id)
	if afterItemCancel.Status == "cancelled" || afterItemCancel.AmountPaid-afterItemCancel.AmountRefunded != 10000 {
		t.Fatalf("parent closed with trapped shipping: status=%s net=%d",
			afterItemCancel.Status, afterItemCancel.AmountPaid-afterItemCancel.AmountRefunded)
	}
	// Follow-up cancel pada parent mengembalikan ongkir Rp10.000 & menutup dengan status refunded.
	sendOrderAction(t, f, id, "new05a-ship-close", orders.OrderAction{
		Action: "cancel", ExpectedRevision: afterItemCancel.Revision,
		ConfirmedTotal: new(int64(10000)),
		Payments:       []orders.PaymentEntryInput{{AccountID: 1, Amount: 10000, Reference: "R-10K"}},
	}, http.StatusOK)
	closed := mvpOrderDetail(t, f, id)
	if closed.Status != "cancelled" || closed.PaymentStatus != "refunded" || closed.AmountPaid-closed.AmountRefunded != 0 {
		t.Fatalf("closed order = status:%s pay:%s net:%d", closed.Status, closed.PaymentStatus, closed.AmountPaid-closed.AmountRefunded)
	}

	// Tanpa ongkir: cancel item terakhir langsung menutup parent menjadi cancelled + refunded.
	noShipTotal := int64(90000)
	noShip := synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Tanpa Ongkir", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction,
	})
	noShip.PaymentStatus = "paid"
	noShip.ConfirmedTotal = &noShipTotal
	noShip.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: noShipTotal}}
	id2 := createMVPOrder(t, f, noShip, "new05a-noship-create").ID
	item2 := mvpOrderDetail(t, f, id2).SynergyItems[0]
	synergyAction(t, f, item2.ID, "new05a-noship-cancel", synergy.ItemAction{
		Action: "cancel", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000, Reference: "NS-90K"}},
	}, http.StatusOK)
	d2 := mvpOrderDetail(t, f, id2)
	if d2.Status != "cancelled" || d2.PaymentStatus != "refunded" {
		t.Fatalf("no-ship closed = status:%s pay:%s", d2.Status, d2.PaymentStatus)
	}
}

func TestRemediation03New09EstimatedExcludedFromPeriodTotals(t *testing.T) {
	f, _, _, _ := paymentFixture(t)
	now := time.Now().In(time.FixedZone("WIB", 7*3600))
	today := now.Format("2006-01-02")
	// Masukkan satu catatan historis (waktu estimasi) dan satu catatan aktual hari ini.
	if _, err := f.db.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at)
		VALUES ('in','customer_payment',50000,1,'Kas tunai','cash',?,'Estimasi','manual',999001,'manual:hist-test',1,?)`,
		now.Unix(), now.Unix()); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/finance/manual", "new09-actual",
		finance.ManualInput{Category: "packing", Amount: 7000, AccountID: 1, OccurredAt: now.Unix()}), http.StatusCreated)

	for _, period := range []string{"day", "week", "month"} {
		s := financeSummary(t, f, fmt.Sprintf("period=%s&date=%s", period, today))
		if s.TotalIn != 0 || s.TotalOut != 7000 {
			t.Fatalf("period=%s leaked historical estimate: in=%d out=%d", period, s.TotalIn, s.TotalOut)
		}
	}
	all := financeSummary(t, f, "period=all")
	if all.TotalIn != 50000 || all.TotalOut != 7000 {
		t.Fatalf("period=all dropped historical ledger: in=%d out=%d", all.TotalIn, all.TotalOut)
	}
}
