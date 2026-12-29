package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/reportlog"
	"github.com/kianlabs/gostock/internal/synergy"
)

func (e *reportEnv) reportWithCutoff(t *testing.T, date, cutoff string) dailyreport.Draft {
	t.Helper()
	path := fmt.Sprintf("/api/daily-report?date=%s&include_cash=1", date)
	if cutoff != "" {
		path += "&cutoff=" + cutoff
	}
	res := e.f.json(http.MethodGet, path, "", "")
	requireInventoryStatus(t, res, http.StatusOK)
	return decodeInventoryResponse[dailyreport.Draft](t, res)
}

func (e *reportEnv) lockWithCutoff(t *testing.T, date, cutoff string, want int) dailyreport.Draft {
	t.Helper()
	var reviewed string
	if want != http.StatusBadRequest {
		reviewed = e.reportWithCutoff(t, date, cutoff).ReviewFingerprint
	}
	body := fmt.Sprintf(`{"date":%q,"include_cash":true,"cutoff":%q,"review_fingerprint":%q}`, date, cutoff, reviewed)
	res := e.f.json(http.MethodPost, "/api/daily-report/lock", body, "")
	requireInventoryStatus(t, res, want)
	if want != http.StatusOK {
		return dailyreport.Draft{}
	}
	return decodeInventoryResponse[dailyreport.Draft](t, res)
}

func wibUnix(date string, hour, min, sec int) int64 {
	day, _ := time.ParseInLocation("2006-01-02", date, dailyreport.WIB)
	return time.Date(day.Year(), day.Month(), day.Day(), hour, min, sec, 0, dailyreport.WIB).Unix()
}

// Perubahan cutoff antarhari: 15.00 -> 15.30 -> 16.00 WIB tanpa gap/overlap,
// transaksi tepat pada cutoff masuk periode berikut, snapshot lama immutable,
// Buku Kas tetap ikut tanggal kalender WIB, dan backup.Verify lulus.
func TestDailyReportFlexibleCutoffAcrossDaysNoGapNoOverlap(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "flexible-cutoff.db")
	f := openInventoryFixture(t, dbPath)
	e := newReportEnvOnFixture(t, f, "Dinan")
	const dayD3 = "2026-12-26"

	// Validasi input cutoff tidak valid ditolak 400.
	for _, bad := range []string{"14:00", "15:15", "16:30"} {
		res := e.f.json(http.MethodGet, fmt.Sprintf("/api/daily-report?date=%s&cutoff=%s", dayD, bad), "", "")
		requireInventoryStatus(t, res, http.StatusBadRequest)
		e.lockWithCutoff(t, dayD, bad, http.StatusBadRequest)
	}

	// Hari D (23 Des): 1 pcs @14:59:59, 2 pcs @15:00:00 (tepat cutoff), 4 pcs @15:15:00.
	clockAt(t, dayD, 14, 59, 59)
	e.ownOrder(t, 1, true)
	// Sebelum 15:00, kunci 15:00 pun harus ditolak 409.
	before15 := e.reportWithCutoff(t, dayD, "15:00")
	if before15.CanLock || !strings.Contains(before15.LockBlocked, "15.00 WIB") {
		t.Fatalf("sebelum 15:00 harus diblokir: %+v", before15)
	}
	e.lockWithCutoff(t, dayD, "15:00", http.StatusConflict)

	clockAt(t, dayD, 15, 0, 0)
	e.ownOrder(t, 2, true)
	clockAt(t, dayD, 15, 15, 0)
	e.ownOrder(t, 4, true)
	// Catat kas aktual pada 23 Des 15:15 WIB (sesudah cutoff barang 15:00, tetapi masih tanggal kalender 23 Des).
	cashRes := sendMVP(t, e.f, http.MethodPost, "/api/finance/manual", nextKey("flex-cash"), finance.ManualInput{
		Category: "mama_order_payment", Amount: 250000, AccountID: 1, OccurredAt: wibUnix(dayD, 15, 15, 0), Note: "Kas 15:15 WIB",
	})
	requireInventoryStatus(t, cashRes, http.StatusCreated)

	// Pukul 15:20: 15:30 dan 16:00 masih diblokir; 15:00 bisa dikunci.
	clockAt(t, dayD, 15, 20, 0)
	e.lockWithCutoff(t, dayD, "15:30", http.StatusConflict)
	e.lockWithCutoff(t, dayD, "16:00", http.StatusConflict)

	lockedD := e.lockWithCutoff(t, dayD, "15:00", http.StatusOK)
	if lockedD.Cutoff != "15:00" || lockedD.WindowEnd != wibUnix(dayD, 15, 0, 0) || lockedD.OwnNewPcs != 1 {
		t.Fatalf("locked dayD (15:00) salah: cutoff=%s end=%d own=%d", lockedD.Cutoff, lockedD.WindowEnd, lockedD.OwnNewPcs)
	}
	// Buku Kas hari D tetap mengikuti tanggal kalender aktual WIB (memuat Rp250.000 jam 15:15),
	// terpisah dari cutoff barang 15:00.
	if lockedD.Cash == nil || lockedD.Cash.TotalIn != 250000 {
		t.Fatalf("Buku Kas hari D harus memuat transaksi 23 Des 15:15 WIB (250000), got %+v", lockedD.Cash)
	}
	// Snapshot terkunci immutable: meminta cutoff=16:00 tetap mengembalikan snapshot 15:00.
	refetchD := e.reportWithCutoff(t, dayD, "16:00")
	if refetchD.Status != dailyreport.StatusLocked || refetchD.Cutoff != "15:00" || refetchD.MessageText != lockedD.MessageText {
		t.Fatalf("snapshot lama berubah saat diminta cutoff lain: %+v", refetchD)
	}

	// Hari D+1 (24 Des): window_start harus = 23 Des 15:00!
	// Tambah 8 pcs @15:29:59 dan 16 pcs @15:30:00 (tepat cutoff).
	clockAt(t, dayD1, 15, 29, 59)
	e.ownOrder(t, 8, true)
	clockAt(t, dayD1, 15, 30, 0)
	e.ownOrder(t, 16, true)

	clockAt(t, dayD1, 15, 40, 0)
	e.lockWithCutoff(t, dayD1, "16:00", http.StatusConflict)
	lockedD1 := e.lockWithCutoff(t, dayD1, "15:30", http.StatusOK)
	if lockedD1.Cutoff != "15:30" ||
		lockedD1.WindowStart != wibUnix(dayD, 15, 0, 0) ||
		lockedD1.WindowEnd != wibUnix(dayD1, 15, 30, 0) ||
		lockedD1.OwnNewPcs != 2+4+8 {
		t.Fatalf("locked dayD1 (15:30) salah: cutoff=%s [%d,%d) own=%d want 14",
			lockedD1.Cutoff, lockedD1.WindowStart, lockedD1.WindowEnd, lockedD1.OwnNewPcs)
	}

	// Hari D+2 (25 Des): window_start harus = 24 Des 15:30!
	// Tambah 32 pcs @15:59:59 dan 64 pcs @16:00:00 (tepat cutoff default).
	clockAt(t, dayD2, 15, 59, 59)
	e.ownOrder(t, 32, true)
	clockAt(t, dayD2, 16, 0, 0)
	e.ownOrder(t, 64, true)

	clockAt(t, dayD2, 16, 10, 0)
	lockedD2 := e.lockWithCutoff(t, dayD2, "", http.StatusOK)
	if lockedD2.Cutoff != "16:00" ||
		lockedD2.WindowStart != wibUnix(dayD1, 15, 30, 0) ||
		lockedD2.WindowEnd != wibUnix(dayD2, 16, 0, 0) ||
		lockedD2.OwnNewPcs != 16+32 {
		t.Fatalf("locked dayD2 (default 16:00) salah: cutoff=%s [%d,%d) own=%d want 48",
			lockedD2.Cutoff, lockedD2.WindowStart, lockedD2.WindowEnd, lockedD2.OwnNewPcs)
	}

	// Hari D+3 (26 Des): menampung tepat 64 pcs dari transaksi 25 Des 16:00:00.
	clockAt(t, dayD3, 17, 0, 0)
	draftD3 := e.reportWithCutoff(t, dayD3, "16:00")
	if draftD3.WindowStart != wibUnix(dayD2, 16, 0, 0) || draftD3.OwnNewPcs != 64 {
		t.Fatalf("dayD3 salah: start=%d own=%d want 64", draftD3.WindowStart, draftD3.OwnNewPcs)
	}

	// Verifikasi backup & integrity untuk rantai multi-cutoff 15:00 -> 15:30 -> 16:00.
	snapPath := filepath.Join(t.TempDir(), "multi-cutoff.db")
	if err := backup.Create(t.Context(), dbPath, snapPath); err != nil {
		t.Fatalf("backup.Create gagal: %v", err)
	}
	if err := backup.Verify(t.Context(), snapPath); err != nil {
		t.Fatalf("backup.Verify gagal untuk multi-cutoff: %v", err)
	}
}

// Periode kosong & anti-gap saat periode sebelumnya memakai cutoff 15:00.
func TestDailyReportFlexibleCutoffEmptyPeriodAndAntiGap(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "empty-antigap.db")
	f := openInventoryFixture(t, dbPath)
	e := newReportEnvOnFixture(t, f, "Dinan")

	// 1. Event @23 Des 10:00, kunci 23 Des dengan cutoff 15:00.
	clockAt(t, dayD, 10, 0, 0)
	e.ownOrder(t, 1, true)
	clockAt(t, dayD, 15, 10, 0)
	e.lockWithCutoff(t, dayD, "15:00", http.StatusOK)

	// 2. Event @23 Des 15:30 (sesudah cutoff 15:00 hari D, sebelum 16:00!).
	// Ini menjadi tanggung jawab hari D+1 (24 Des) dan HARUS memblokir kunci D+2 (25 Des).
	clockAt(t, dayD, 15, 30, 0)
	e.ownOrder(t, 2, true)

	clockAt(t, dayD2, 17, 0, 0)
	d2Blocked := e.reportWithCutoff(t, dayD2, "16:00")
	if d2Blocked.CanLock || len(d2Blocked.PendingEarlier) != 1 || d2Blocked.PendingEarlier[0] != dayD1 {
		t.Fatalf("dayD2 harus terblokir oleh event 23 Des 15:30 (pending dayD1): canLock=%v pending=%v",
			d2Blocked.CanLock, d2Blocked.PendingEarlier)
	}
	e.lockWithCutoff(t, dayD2, "16:00", http.StatusConflict)

	// Kunci dayD1 dengan cutoff 15:30 -> mencakup event 23 Des 15:30 (2 pcs).
	lockedD1 := e.lockWithCutoff(t, dayD1, "15:30", http.StatusOK)
	if lockedD1.OwnNewPcs != 2 || lockedD1.WindowStart != wibUnix(dayD, 15, 0, 0) {
		t.Fatalf("dayD1 harus mencatat 2 pcs dari 23 Des 15:30: %+v", lockedD1)
	}

	// Sekarang 25 Des kosong (dilewati), ada transaksi pada 26 Des 10:00 -> 26 Des boleh langsung dikunci!
	const dayD3 = "2026-12-26"
	clockAt(t, dayD3, 10, 0, 0)
	e.ownOrder(t, 3, true)
	clockAt(t, dayD3, 15, 10, 0)
	lockedD3 := e.lockWithCutoff(t, dayD3, "15:00", http.StatusOK)
	if lockedD3.OwnNewPcs != 3 || lockedD3.Cutoff != "15:00" {
		t.Fatalf("dayD3 melewati dayD2 kosong salah: %+v", lockedD3)
	}
	// Setelah dayD3 terkunci, dayD2 yang dilewati tidak boleh lagi dikunci mundur (mencegah gap/overlap).
	d2After := e.reportWithCutoff(t, dayD2, "15:00")
	if d2After.CanLock || !strings.Contains(d2After.LockBlocked, dayD3) {
		t.Fatalf("dayD2 harus ditolak setelah dayD3 dikunci: canLock=%v reason=%q", d2After.CanLock, d2After.LockBlocked)
	}
	e.lockWithCutoff(t, dayD2, "15:00", http.StatusConflict)

	snapPath := filepath.Join(t.TempDir(), "empty-skip.db")
	if err := backup.Create(t.Context(), dbPath, snapPath); err != nil {
		t.Fatal(err)
	}
	if err := backup.Verify(t.Context(), snapPath); err != nil {
		t.Fatalf("backup.Verify gagal untuk skipped empty period: %v", err)
	}
}

// Koreksi setelah cutoff fleksibel (15:00) sebelum penguncian + late commit melintasi penguncian.
func TestDailyReportFlexibleCutoffCorrectionAndLateCommit(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	// 14:00: 3 pcs lunas.
	clockAt(t, dayD, 14, 0, 0)
	orderID := e.ownOrder(t, 3, true)

	// 15:10 (sesudah cutoff 15:00, sebelum dikunci): kurangi 1 pcs menjadi 2 pcs.
	clockAt(t, dayD, 15, 10, 0)
	detail := mvpOrderDetail(t, e.f, orderID)
	sendOrderAction(t, e.f, orderID, nextKey("flex-red"), orders.OrderAction{
		Action: "reduce_item", ExpectedRevision: detail.Revision,
		ItemID: detail.Items[0].ID, RemoveQuantity: 1, RefundReason: "uji cutoff fleksibel",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "RF-FLEX"}},
	}, http.StatusOK)

	// 15:20: kunci hari D dengan cutoff 15:00 -> tetap 3 pcs!
	clockAt(t, dayD, 15, 20, 0)
	lockedD := e.lockWithCutoff(t, dayD, "15:00", http.StatusOK)
	if lockedD.OwnNewPcs != 3 || lockedD.Totals.OwnPcs != 3 {
		t.Fatalf("hari D (cutoff 15:00) harus tetap 3 pcs: %+v", lockedD.Totals)
	}

	// Simulasikan late commit / jam mundur ke 14:55 tepat setelah hari D dikunci:
	// effectiveTime harus menahan effective_at >= 15:20 >= 15:00 sehingga masuk D+1, bukan D.
	clockAt(t, dayD, 14, 55, 0)
	e.ownOrder(t, 5, true)

	// Verifikasi snapshot D tetap 3 pcs, dan D+1 mencatat koreksi -1 pcs + pesanan baru 5 pcs (total 4 pcs).
	clockAt(t, dayD1, 16, 10, 0)
	stillD := e.reportWithCutoff(t, dayD, "15:00")
	if stillD.OwnNewPcs != 3 || stillD.MessageText != lockedD.MessageText {
		t.Fatalf("snapshot D berubah setelah late commit")
	}
	draftD1 := e.reportWithCutoff(t, dayD1, "16:00")
	if draftD1.OwnCorrPcs != -1 || draftD1.OwnNewPcs != 5 || draftD1.Totals.OwnPcs != 4 || len(draftD1.Drift) != 0 {
		t.Fatalf("D+1 salah setelah koreksi + late commit: corr=%d new=%d total=%d drift=%+v",
			draftD1.OwnCorrPcs, draftD1.OwnNewPcs, draftD1.Totals.OwnPcs, draftD1.Drift)
	}
}

// Concurrent finalization dengan pilihan cutoff berbeda menghasilkan tepat 1 snapshot canonical.
func TestDailyReportConcurrentLockWithDifferentCutoffsProducesSingleSnapshot(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	clockAt(t, dayD, 14, 30, 0)
	e.ownOrder(t, 1, true)
	clockAt(t, dayD, 15, 15, 0)
	e.ownOrder(t, 2, true)
	clockAt(t, dayD, 15, 45, 0)
	e.ownOrder(t, 4, true)

	clockAt(t, dayD, 16, 5, 0)
	cutoffs := []string{"15:00", "15:30", "16:00", "15:00", "15:30", "16:00", "15:30", "16:00"}
	reviewed := map[string]string{}
	for _, c := range cutoffs {
		reviewed[c] = e.reportWithCutoff(t, dayD, c).ReviewFingerprint
	}
	results := make([]dailyreport.Draft, len(cutoffs))
	var wg sync.WaitGroup
	for i, c := range cutoffs {
		wg.Add(1)
		go func(idx int, cutoff string) {
			defer wg.Done()
			res := e.f.json(http.MethodPost, "/api/daily-report/lock",
				fmt.Sprintf(`{"date":%q,"include_cash":true,"cutoff":%q,"review_fingerprint":%q}`, dayD, cutoff, reviewed[cutoff]), "")
			if res.Code == http.StatusOK {
				results[idx] = decodeInventoryResponse[dailyreport.Draft](t, res)
			}
		}(i, c)
	}
	wg.Wait()
	e.f.count("SELECT COUNT(*) FROM daily_reports", 1)
	first := results[0]
	if first.Status != dailyreport.StatusLocked || first.Cutoff == "" || first.MessageText == "" {
		t.Fatalf("hasil lock pertama tidak valid: %+v", first)
	}
	for i, got := range results {
		if got.Cutoff != first.Cutoff || got.WindowEnd != first.WindowEnd || got.MessageText != first.MessageText {
			t.Fatalf("goroutine %d mendapat snapshot berbeda: cutoff=%s/%s end=%d/%d",
				i, got.Cutoff, first.Cutoff, got.WindowEnd, first.WindowEnd)
		}
	}
	_ = reportlog.Now
}

func newReportEnvOnFixture(t *testing.T, f inventoryFixture, stores ...string) *reportEnv {
	t.Helper()
	orig := reportlog.Now
	t.Cleanup(func() { reportlog.Now = orig })
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":200}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji Cutoff", Phone: "081234567890"})
	e := &reportEnv{f: f, variantID: variant.ID, customer: customer.ID, stores: map[string]synergy.Store{}}
	for _, name := range stores {
		e.stores[name] = createStore(t, f, name)
	}
	clockAt(t, dayD, 8, 0, 0)
	return e
}
