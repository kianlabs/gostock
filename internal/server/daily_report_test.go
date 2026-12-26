package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/reportlog"
	"github.com/kianlabs/gostock/internal/synergy"
)

const (
	dayD  = "2026-12-23" // periode: 22 Des 16.00 WIB s.d. sebelum 23 Des 16.00 WIB
	dayD1 = "2026-12-24"
)

// clockAt menetapkan jam virtual untuk effective_at (dibaca di dalam transaksi).
func clockAt(t *testing.T, date string, hh, mm, ss int) {
	t.Helper()
	day, err := time.ParseInLocation("2006-01-02", date, dailyreport.WIB)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(day.Year(), day.Month(), day.Day(), hh, mm, ss, 0, dailyreport.WIB)
	reportlog.Now = func() time.Time { return at }
}

type reportEnv struct {
	f         inventoryFixture
	customer  int
	variantID int
	stores    map[string]synergy.Store
}

func newReportEnv(t *testing.T, storeNames ...string) *reportEnv {
	t.Helper()
	orig := reportlog.Now
	t.Cleanup(func() { reportlog.Now = orig })
	f, _, variantID, customerID := paymentFixture(t)
	env := &reportEnv{f: f, customer: customerID, variantID: variantID, stores: map[string]synergy.Store{}}
	for _, name := range storeNames {
		env.stores[name] = createStore(t, f, name)
	}
	clockAt(t, dayD, 8, 0, 0)
	return env
}

var keySeq int

func nextKey(prefix string) string {
	keySeq++
	return fmt.Sprintf("%s-%d", prefix, keySeq)
}

func i64(v int64) *int64 { return &v }

// synergyOrderFor membuat pesanan Sinergi belum lunas dan mengembalikan id pesanan dan barang.
func (e *reportEnv) synergyOrderFor(t *testing.T, store, name string, qty int, share int64, deduction *int64) (int, int) {
	t.Helper()
	input := synergyOrder(e.customer, orders.SynergyInput{StoreID: e.stores[store].ID, ItemName: name,
		Quantity: qty, SharePrice: i64(share), DeductionPerPcs: deduction})
	orderID := createMVPOrder(t, e.f, input, nextKey("create")).ID
	detail := mvpOrderDetail(t, e.f, orderID)
	return orderID, detail.SynergyItems[0].ID
}

func (e *reportEnv) pickup(t *testing.T, itemID int) {
	t.Helper()
	synergyAction(t, e.f, itemID, nextKey("reserve"), synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, e.f, itemID, nextKey("pickup"), synergy.ItemAction{Action: "pickup"}, http.StatusOK)
}

func (e *reportEnv) pay(t *testing.T, orderID int) {
	t.Helper()
	detail := mvpOrderDetail(t, e.f, orderID)
	total := detail.TotalAmount
	sendOrderAction(t, e.f, orderID, nextKey("pay"), orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision,
		ConfirmedTotal: &total, Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: detail.OutstandingAmount}}}, http.StatusOK)
}

func (e *reportEnv) ownOrder(t *testing.T, qty int, paid bool) int {
	t.Helper()
	input := orders.OrderInput{CustomerID: e.customer, Owner: "Mama", Channel: "btc", PaymentStatus: "unpaid", PaymentMethod: "cash",
		Items: []orders.OrderSelection{{VariantID: e.variantID, Quantity: qty}}}
	if paid {
		total := int64(71000 * qty)
		input.PaymentStatus, input.ConfirmedTotal = "paid", &total
		input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: total}}
	}
	return createMVPOrder(t, e.f, input, nextKey("own")).ID
}

func (e *reportEnv) report(t *testing.T, date string) dailyreport.Draft {
	t.Helper()
	response := e.f.json(http.MethodGet, "/api/daily-report?date="+date, "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[dailyreport.Draft](t, response)
}

func (e *reportEnv) lock(t *testing.T, date string, want int) dailyreport.Draft {
	t.Helper()
	response := e.f.json(http.MethodPost, "/api/daily-report/lock", fmt.Sprintf(`{"date":%q,"include_cash":true}`, date), "")
	requireInventoryStatus(t, response, want)
	if want != http.StatusOK {
		return dailyreport.Draft{}
	}
	return decodeInventoryResponse[dailyreport.Draft](t, response)
}

func storeLines(d dailyreport.Draft, store string) []dailyreport.Line {
	for _, g := range d.Stores {
		if strings.EqualFold(g.Name, store) {
			return g.Lines
		}
	}
	return nil
}

func hasLine(d dailyreport.Draft, store, name string, qty int) bool {
	for _, l := range storeLines(d, store) {
		if l.Name == name && l.Qty == qty {
			return true
		}
	}
	return false
}

// A, B, C: eligibility Sinergi = waktu terakhir lunas DAN diambil; tepat 16.00 masuk berikutnya.
func TestDailyReportSynergyEligibilityAndCutoff(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	orderA, itemA := e.synergyOrderFor(t, "Dinan", "item A", 1, 85000, i64(10000))
	orderB, itemB := e.synergyOrderFor(t, "Dinan", "item B", 1, 85000, i64(10000))
	orderC, itemC := e.synergyOrderFor(t, "Dinan", "item C", 1, 85000, i64(10000))
	// Jam virtual hanya maju (effective_at tidak pernah mundur).
	clockAt(t, dayD, 9, 0, 0)
	e.pickup(t, itemC) // C: diambil 09.00, lunas TEPAT 16.00.00 -> D+1
	clockAt(t, dayD, 10, 0, 0)
	e.pay(t, orderA) // A: lunas 10.00, diambil 17.00 -> D+1
	clockAt(t, dayD, 14, 0, 0)
	e.pickup(t, itemB) // B: diambil 14.00, lunas 15.00 -> D
	clockAt(t, dayD, 15, 0, 0)
	e.pay(t, orderB)
	clockAt(t, dayD, 16, 0, 0)
	e.pay(t, orderC)
	clockAt(t, dayD, 17, 0, 0)
	e.pickup(t, itemA)
	clockAt(t, dayD, 18, 0, 0)

	d := e.report(t, dayD)
	if !hasLine(d, "Dinan", "item B", 1) || hasLine(d, "Dinan", "item A", 1) || hasLine(d, "Dinan", "item C", 1) {
		t.Fatalf("rekap D harus hanya B: %+v", d.Stores)
	}
	next := e.report(t, dayD1)
	if !hasLine(next, "Dinan", "item A", 1) || !hasLine(next, "Dinan", "item C", 1) || hasLine(next, "Dinan", "item B", 1) {
		t.Fatalf("rekap D+1 harus A dan C: %+v", next.Stores)
	}
	if d.Totals.Obligation != 75000 || next.Totals.Obligation != 150000 {
		t.Fatalf("obligation D=%d D+1=%d", d.Totals.Obligation, next.Totals.Obligation)
	}
	if !strings.Contains(d.MessageText, "item B 75") {
		t.Fatalf("teks:\n%s", d.MessageText)
	}
}

// D: stok sendiri 3 pcs lunas sebelum cutoff, dikurangi 1 sesudah cutoff sebelum penguncian.
func TestDailyReportOwnStockReductionAfterCutoffIsNextPeriodCorrection(t *testing.T) {
	e := newReportEnv(t)
	clockAt(t, dayD, 14, 0, 0)
	orderID := e.ownOrder(t, 3, true)
	clockAt(t, dayD, 17, 0, 0)
	detail := mvpOrderDetail(t, e.f, orderID)
	total := int64(0)
	_ = total
	sendOrderAction(t, e.f, orderID, nextKey("reduce"), orders.OrderAction{Action: "reduce_item", ItemID: itemIDOf(t, e, orderID),
		RemoveQuantity: 1, ExpectedRevision: detail.Revision, RefundReason: "uji",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "RF-1"}}}, http.StatusOK)
	clockAt(t, dayD, 18, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	if locked.OwnNewPcs != 3 || locked.Totals.OwnPcs != 3 || !strings.Contains(locked.MessageText, "Stok sendiri: 3 pcs") {
		t.Fatalf("rekap D harus 3 pcs: %+v\n%s", locked.Totals, locked.MessageText)
	}
	next := e.report(t, dayD1)
	if next.OwnCorrPcs != -1 || !strings.Contains(next.MessageText, "Stok sendiri: -1 pcs") {
		t.Fatalf("koreksi D+1 = %d\n%s", next.OwnCorrPcs, next.MessageText)
	}
}

func itemIDOf(t *testing.T, e *reportEnv, orderID int) int {
	t.Helper()
	var id int
	if err := e.f.db.QueryRow("SELECT id FROM order_items WHERE order_id=? ORDER BY id LIMIT 1", orderID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// E dan F: snapshot lama tidak berubah; pembatalan dan perubahan potongan jadi koreksi periode berikut.
func TestDailyReportLockedSnapshotImmutableAndCorrectionsNextPeriod(t *testing.T) {
	e := newReportEnv(t, "Dinan", "Javaz")
	orderE, itemE := e.synergyOrderFor(t, "Dinan", "item E", 1, 85000, i64(10000))
	orderF, itemF := e.synergyOrderFor(t, "Javaz", "item F", 2, 90000, i64(10000))
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, itemE)
	e.pickup(t, itemF)
	e.pay(t, orderE)
	e.pay(t, orderF)
	clockAt(t, dayD, 17, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	if !hasLine(locked, "Dinan", "item E", 1) || !hasLine(locked, "Javaz", "item F", 2) {
		t.Fatalf("locked: %+v", locked.Stores)
	}
	// E: batal setelah cutoff + refund wajib; F: potongan berubah 10.000 -> 15.000.
	clockAt(t, dayD, 18, 0, 0)
	synergyAction(t, e.f, itemE, nextKey("cancel"), synergy.ItemAction{Action: "cancel",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RF-E"}}}, http.StatusOK)
	synergyAction(t, e.f, itemF, nextKey("ded"), synergy.ItemAction{Action: "set_deduction", DeductionPerPcs: i64(15000)}, http.StatusOK)

	again := e.report(t, dayD)
	if again.Status != dailyreport.StatusLocked || again.MessageText != locked.MessageText {
		t.Fatalf("snapshot D berubah:\n%s\n---\n%s", locked.MessageText, again.MessageText)
	}
	next := e.report(t, dayD1)
	foundCancel, foundOld, foundNew := false, false, false
	for _, g := range next.Corrections {
		for _, l := range g.Lines {
			switch {
			case g.Name == "Dinan" && l.Name == "item E" && l.Qty == -1:
				foundCancel = true
			case g.Name == "Javaz" && l.Name == "item F" && l.Qty == -2 && *l.Unit == 80000:
				foundOld = true
			case g.Name == "Javaz" && l.Name == "item F" && l.Qty == 2 && *l.Unit == 75000:
				foundNew = true
			}
		}
	}
	if !foundCancel || !foundOld || !foundNew {
		t.Fatalf("koreksi D+1 salah: %+v\n%s", next.Corrections, next.MessageText)
	}
	// Setoran total koreksi: -75 (E) -160 +150 (F).
	if next.Totals.Obligation != -75000-160000+150000 {
		t.Fatalf("obligation koreksi = %d", next.Totals.Obligation)
	}
}

// Invarian temporal: menghitung ulang periode terkunci dari log selalu sama dengan snapshot.
func TestDailyReportRecomputeEqualsSnapshotAfterLaterMutations(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	order, item := e.synergyOrderFor(t, "Dinan", "stabil", 1, 85000, i64(10000))
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	clockAt(t, dayD, 17, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	clockAt(t, dayD, 18, 0, 0)
	synergyAction(t, e.f, item, nextKey("cancel"), synergy.ItemAction{Action: "cancel",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RF"}}}, http.StatusOK)
	live, err := dailyreport.Compute(t.Context(), e.f.db, dayD, true, reportlog.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	if live.MessageText == "" || len(live.Stores) != len(locked.Stores) || live.Totals != locked.Totals {
		t.Fatalf("hitung ulang berbeda: %+v vs %+v", live.Totals, locked.Totals)
	}
}

// G: dua perangkat mengunci tanggal yang sama bersamaan; satu snapshot canonical.
func TestDailyReportConcurrentLockProducesSingleSnapshot(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	order, item := e.synergyOrderFor(t, "Dinan", "konkuren", 1, 85000, i64(10000))
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	clockAt(t, dayD, 17, 0, 0)
	var wg sync.WaitGroup
	texts := make([]string, 8)
	for i := range texts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			response := e.f.json(http.MethodPost, "/api/daily-report/lock", fmt.Sprintf(`{"date":%q,"include_cash":true}`, dayD), "")
			if response.Code == http.StatusOK {
				texts[i] = decodeInventoryResponse[dailyreport.Draft](t, response).MessageText
			}
		}()
	}
	wg.Wait()
	e.f.count("SELECT COUNT(*) FROM daily_reports", 1)
	for _, text := range texts {
		if text == "" || text != texts[0] {
			t.Fatalf("snapshot tidak identik: %q vs %q", text, texts[0])
		}
	}
}

// H: pesanan lunas lalu ditambah barang; barang tambahan baru eligible sesudah pembayaran berikutnya.
func TestDailyReportAddItemsAfterPaidWaitsForNextPayment(t *testing.T) {
	e := newReportEnv(t)
	clockAt(t, dayD, 14, 0, 0)
	orderID := e.ownOrder(t, 1, true)
	clockAt(t, dayD, 15, 0, 0)
	detail := mvpOrderDetail(t, e.f, orderID)
	total := int64(71000 * 3)
	sendOrderAction(t, e.f, orderID, nextKey("add"), orders.OrderAction{Action: "add_items", ExpectedRevision: detail.Revision,
		ConfirmedTotal: &total, Items: []orders.OrderSelection{{VariantID: e.variantID, Quantity: 2}}}, http.StatusOK)
	clockAt(t, dayD, 17, 0, 0)
	e.pay(t, orderID)
	clockAt(t, dayD, 18, 0, 0)
	d := e.report(t, dayD)
	next := e.report(t, dayD1)
	if d.OwnNewPcs != 1 || next.OwnNewPcs != 2 {
		t.Fatalf("D=%d D+1=%d, barang lama tidak boleh dihitung ulang", d.OwnNewPcs, next.OwnNewPcs)
	}
}

// Identitas item tidak memakai rowid: id yang dipakai ulang tidak mewarisi event barang lama.
func TestDailyReportReusedRowIDDoesNotInheritOldItem(t *testing.T) {
	e := newReportEnv(t)
	clockAt(t, dayD, 10, 0, 0)
	orderID := e.ownOrder(t, 1, false)
	detail := mvpOrderDetail(t, e.f, orderID)
	total := int64(71000 * 3)
	sendOrderAction(t, e.f, orderID, nextKey("add1"), orders.OrderAction{Action: "add_items", ExpectedRevision: detail.Revision,
		ConfirmedTotal: &total, Items: []orders.OrderSelection{{VariantID: e.variantID, Quantity: 2}}}, http.StatusOK)
	e.pay(t, orderID)
	var maxID, firstKey, secondKey int
	e.f.db.QueryRow("SELECT id,report_key FROM order_items ORDER BY id DESC LIMIT 1").Scan(&maxID, &secondKey)
	e.f.db.QueryRow("SELECT report_key FROM order_items ORDER BY id LIMIT 1").Scan(&firstKey)
	if secondKey == 0 || firstKey == 0 || firstKey == secondKey {
		t.Fatalf("kunci harus ada dan berbeda: %d %d", firstKey, secondKey)
	}
	// Hapus baris tertinggi (kurangi seluruh 2 pcs), lalu tambah barang baru: rowid dipakai ulang.
	clockAt(t, dayD, 11, 0, 0)
	detail = mvpOrderDetail(t, e.f, orderID)
	sendOrderAction(t, e.f, orderID, nextKey("reduce"), orders.OrderAction{Action: "reduce_item", ItemID: maxID, RemoveQuantity: 2,
		ExpectedRevision: detail.Revision, RefundReason: "uji", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 142000, Reference: "RF-9"}}}, http.StatusOK)
	detail = mvpOrderDetail(t, e.f, orderID)
	total = 71000 * 2
	sendOrderAction(t, e.f, orderID, nextKey("add2"), orders.OrderAction{Action: "add_items", ExpectedRevision: detail.Revision,
		ConfirmedTotal: &total, Items: []orders.OrderSelection{{VariantID: e.variantID, Quantity: 1}}}, http.StatusOK)
	var reusedID, reusedKey int
	e.f.db.QueryRow("SELECT id,COALESCE(report_key,0) FROM order_items ORDER BY id DESC LIMIT 1").Scan(&reusedID, &reusedKey)
	if reusedID != maxID {
		t.Skipf("SQLite tidak memakai ulang rowid pada kasus ini (id %d -> %d)", maxID, reusedID)
	}
	if reusedKey != 0 {
		t.Fatalf("baris baru ber-id lama tidak boleh mewarisi kunci %d", reusedKey)
	}
	clockAt(t, dayD, 12, 0, 0)
	e.pay(t, orderID)
	clockAt(t, dayD, 18, 0, 0)
	d := e.report(t, dayD)
	// Barang pertama 1 pcs + barang baru 1 pcs; barang 2 pcs yang dihapus keluar sebelum cutoff (net nol).
	if d.OwnNewPcs != 2 {
		t.Fatalf("own pcs = %d, want 2", d.OwnNewPcs)
	}
}

// Pembayaran retry dengan kunci sama tidak menambah event.
func TestDailyReportRetryDoesNotDuplicateEvents(t *testing.T) {
	e := newReportEnv(t)
	orderID := e.ownOrder(t, 1, false)
	detail := mvpOrderDetail(t, e.f, orderID)
	total := detail.TotalAmount
	pay := orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision, ConfirmedTotal: &total,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: total}}}
	sendOrderAction(t, e.f, orderID, "retry-pay", pay, http.StatusOK)
	sendOrderAction(t, e.f, orderID, "retry-pay", pay, http.StatusOK)
	e.f.count("SELECT COUNT(*) FROM report_item_events", 1)
}

// Kegagalan pencatatan event membatalkan seluruh transaksi bisnis.
func TestDailyReportEventFailureRollsBackBusinessMutation(t *testing.T) {
	e := newReportEnv(t)
	orderID := e.ownOrder(t, 1, false)
	if _, err := e.f.db.Exec(`CREATE TRIGGER test_fail_event BEFORE INSERT ON report_item_events
		BEGIN SELECT RAISE(ABORT, 'uji gagal'); END`); err != nil {
		t.Fatal(err)
	}
	detail := mvpOrderDetail(t, e.f, orderID)
	total := detail.TotalAmount
	response := sendMVP(t, e.f, http.MethodPost, fmt.Sprintf("/api/orders/%d/actions", orderID), "fail-pay",
		orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision, ConfirmedTotal: &total,
			Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: total}}})
	if response.Code < 500 {
		t.Fatalf("status = %d, want 5xx", response.Code)
	}
	e.f.count(fmt.Sprintf("SELECT COUNT(*) FROM order_payments WHERE order_id=%d", orderID), 0)
	e.f.count("SELECT COUNT(*) FROM finance_entries", 0)
}

// Jam mundur, tabrakan detik, dan commit terlambat tidak pernah menaruh event sebelum penguncian terakhir.
func TestDailyReportEffectiveAtNeverRegressesBelowLock(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	order, item := e.synergyOrderFor(t, "Dinan", "jam", 1, 85000, i64(10000))
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	clockAt(t, dayD, 17, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	// Jam mundur ke 15.59 (handler/clock lama): efek tetap >= waktu kunci.
	clockAt(t, dayD, 15, 59, 0)
	own1 := e.ownOrder(t, 1, true)
	own2 := e.ownOrder(t, 1, true)
	_, _ = own1, own2
	var minAt int64
	e.f.db.QueryRow("SELECT MIN(effective_at) FROM report_item_events WHERE id > (SELECT MAX(id) FROM report_item_events WHERE item_id=? AND source='synergy')", item).Scan(&minAt)
	if minAt < locked.Locked.FinalizedAt {
		t.Fatalf("event %d lebih awal dari penguncian %d", minAt, locked.Locked.FinalizedAt)
	}
	again := e.report(t, dayD)
	if again.MessageText != locked.MessageText || again.OwnNewPcs != 0 {
		t.Fatalf("rekap D berubah oleh commit terlambat: %s", again.MessageText)
	}
	rows, err := e.f.db.Query("SELECT effective_at FROM report_item_events ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var prev int64
	for rows.Next() {
		var at int64
		rows.Scan(&at)
		if at < prev {
			t.Fatalf("effective_at menurun: %d < %d", at, prev)
		}
		prev = at
	}
}

// Potongan kosong: memblokir selama masih bisa diisi; pengisian pasca-cutoff dipakai konsisten tanpa koreksi palsu.
func TestDailyReportEmptyDeductionBlocksThenResolvesWithoutFalseCorrection(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	order, item := e.synergyOrderFor(t, "Dinan", "kosong", 2, 85000, nil)
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	clockAt(t, dayD, 17, 0, 0)
	d := e.report(t, dayD)
	if d.Status != dailyreport.StatusIncomplete || d.CanLock || len(d.Blocking) != 1 {
		t.Fatalf("harus belum lengkap dan terblokir: %+v", d)
	}
	e.lock(t, dayD, http.StatusConflict)
	synergyAction(t, e.f, item, nextKey("ded"), synergy.ItemAction{Action: "set_deduction", DeductionPerPcs: i64(10000)}, http.StatusOK)
	clockAt(t, dayD, 18, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	if !hasLine(locked, "Dinan", "kosong", 2) || locked.Totals.Obligation != 150000 || locked.Totals.Incomplete != 0 {
		t.Fatalf("nilai pelengkap harus dipakai di D: %+v", locked.Totals)
	}
	next := e.report(t, dayD1)
	if len(next.Corrections) != 0 || len(next.Stores) != 0 {
		t.Fatalf("pengisian pertama bukan koreksi: %+v", next.Corrections)
	}
}

// Potongan kosong pada barang yang sudah batal tidak bisa diisi: kunci diizinkan dengan label eksplisit, bukan Rp0.
func TestDailyReportEmptyDeductionOnCancelledItemLocksWithExplicitLabel(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	order, item := e.synergyOrderFor(t, "Dinan", "batal kosong", 1, 85000, nil)
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	clockAt(t, dayD, 17, 0, 0)
	synergyAction(t, e.f, item, nextKey("cancel"), synergy.ItemAction{Action: "cancel",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RF"}}}, http.StatusOK)
	synergyAction(t, e.f, item, nextKey("ded"), synergy.ItemAction{Action: "set_deduction", DeductionPerPcs: i64(10000)}, http.StatusConflict)
	clockAt(t, dayD, 18, 0, 0)
	locked := e.lock(t, dayD, http.StatusOK)
	if locked.Totals.Incomplete != 1 || locked.Totals.Obligation != 0 ||
		!strings.Contains(locked.MessageText, "batal kosong (nominal belum lengkap)") ||
		!strings.Contains(locked.MessageText, "belum lengkap: 1 baris") {
		t.Fatalf("label belum lengkap hilang:\n%s", locked.MessageText)
	}
	next := e.report(t, dayD1)
	if !strings.Contains(next.MessageText, "nominal belum lengkap") || next.Totals.Incomplete != 1 {
		t.Fatalf("koreksi harus ikut berlabel:\n%s", next.MessageText)
	}
}

// Periode kosong dan koreksi net nol tidak menyebabkan deadlock.
func TestDailyReportEmptyAndNetZeroPeriodsAreLockable(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	clockAt(t, dayD, 17, 0, 0)
	empty := e.lock(t, dayD, http.StatusOK)
	if !strings.Contains(empty.MessageText, "Tidak ada barang pada periode ini.") || empty.Status != dailyreport.StatusLocked {
		t.Fatalf("periode kosong:\n%s", empty.MessageText)
	}
	// Barang eligible lalu batal dalam jendela yang sama: net nol.
	order, item := e.synergyOrderFor(t, "Dinan", "netnol", 1, 85000, i64(10000))
	clockAt(t, dayD1, 9, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	synergyAction(t, e.f, item, nextKey("cancel"), synergy.ItemAction{Action: "cancel",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RF"}}}, http.StatusOK)
	clockAt(t, dayD1, 17, 0, 0)
	d := e.report(t, dayD1)
	if len(d.Stores) != 0 || len(d.Corrections) != 0 || !d.CanLock {
		t.Fatalf("net nol harus kosong dan bisa dikunci: %+v", d)
	}
	e.lock(t, dayD1, http.StatusOK)
}

// Drift memblokir penguncian, dapat didiagnosis, dan hanya diperbaiki lewat rekonsiliasi eksplisit.
func TestDailyReportDriftBlocksLockUntilExplicitReconcile(t *testing.T) {
	e := newReportEnv(t)
	clockAt(t, dayD, 10, 0, 0)
	orderID := e.ownOrder(t, 3, true)
	// Mutasi di luar aplikasi melewati hook.
	if _, err := e.f.db.Exec("UPDATE order_items SET quantity=2, prepared_quantity=0 WHERE order_id=?", orderID); err != nil {
		t.Fatal(err)
	}
	clockAt(t, dayD, 17, 0, 0)
	d := e.report(t, dayD)
	if len(d.Drift) != 1 || d.CanLock || !strings.Contains(d.LockBlocked, "ketidaksesuaian") {
		t.Fatalf("drift harus terdeteksi: %+v", d.Drift)
	}
	e.lock(t, dayD, http.StatusConflict)
	response := e.f.json(http.MethodPost, "/api/daily-report/reconcile", fmt.Sprintf(`{"order_id":%d,"note":"uji","confirm":false}`, orderID), "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	response = e.f.json(http.MethodPost, "/api/daily-report/reconcile", fmt.Sprintf(`{"order_id":%d,"note":"koreksi uji","confirm":true}`, orderID), "")
	requireInventoryStatus(t, response, http.StatusOK)
	// Rekonsiliasi dicatat pada waktu nyata (17.00), bukan dikarang mundur.
	var cause string
	var at int64
	e.f.db.QueryRow("SELECT cause,effective_at FROM report_item_events ORDER BY id DESC LIMIT 1").Scan(&cause, &at)
	if cause != "reconcile" || at != reportlog.Now().Unix() {
		t.Fatalf("event rekonsiliasi = %s %d", cause, at)
	}
	locked := e.lock(t, dayD, http.StatusOK)
	if locked.OwnNewPcs != 3 {
		t.Fatalf("D tetap mencatat keadaan di cutoff (3 pcs): %d", locked.OwnNewPcs)
	}
	if e.report(t, dayD1).OwnCorrPcs != -1 {
		t.Fatal("selisih rekonsiliasi harus muncul di periode berikutnya")
	}
}

// I: kas berubah setelah dikunci; teks tetap, UI diberi tahu. Waktu transaksi kas
// memakai jam nyata server, jadi tanggal uji adalah hari ini (WIB).
func TestDailyReportCashChangeAfterLockKeepsTextAndFlags(t *testing.T) {
	e := newReportEnv(t)
	today := time.Now().In(dailyreport.WIB).Format("2006-01-02")
	clockAt(t, today, 0, 1, 0)
	e.ownOrder(t, 1, true) // kas masuk 71.000 hari ini
	clockAt(t, today, 17, 0, 0)
	locked := e.lock(t, today, http.StatusOK)
	if locked.Cash.TotalIn != 71000 || locked.Locked.CashChanged || !strings.Contains(locked.MessageText, "Tunai: 71.000") {
		t.Fatalf("kas awal: %+v\n%s", locked.Cash, locked.MessageText)
	}
	body := fmt.Sprintf(`{"category":"salary","amount":20000,"account_id":1,"note":"gaji","occurred_at":%d}`, time.Now().Unix())
	response := sendMVP(t, e.f, http.MethodPost, "/api/finance/manual", nextKey("manual"), json.RawMessage(body))
	requireInventoryStatus(t, response, http.StatusCreated)
	again := e.report(t, today)
	if again.MessageText != locked.MessageText || !again.Locked.CashChanged || again.Locked.LiveCash.TotalOut != 20000 {
		t.Fatalf("kas aktual berubah harus ditandai: %+v", again.Locked)
	}
}
