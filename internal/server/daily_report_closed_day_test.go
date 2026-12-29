package server

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/finance"
)

func (e *reportEnv) closeDay(t *testing.T, date string, closed bool, want int) {
	t.Helper()
	requireInventoryStatus(t, e.f.json(http.MethodPut, "/api/daily-report/closed-day",
		fmt.Sprintf(`{"date":%q,"closed":%t}`, date, closed), ""), want)
}

// cash mencatat uang masuk bertanggal pasti; kas pesanan memakai jam asli.
func (e *reportEnv) cash(t *testing.T, date string, amount int64) {
	t.Helper()
	day, err := time.ParseInLocation("2006-01-02", date, dailyreport.WIB)
	if err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, sendMVP(t, e.f, http.MethodPost, "/api/finance/manual", nextKey("closed-cash"), finance.ManualInput{
		Category: "mama_order_payment", Amount: amount, AccountID: 1, OccurredAt: day.Add(20 * time.Hour).Unix(), Note: "uji"}), http.StatusCreated)
}

// Sabtu dikunci, Minggu libur, Senin memuat penjualan dan kas Minggu + Senin.
func TestClosedDayMergesIntoNextReport(t *testing.T) {
	const sat, sun, mon, tue = "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"
	e := newReportEnv(t)
	e.cash(t, sat, 1000)
	e.cash(t, sun, 2000)
	e.cash(t, mon, 4000)
	clockAt(t, sat, 10, 0, 0)
	e.ownOrder(t, 1, true)
	clockAt(t, sat, 15, 30, 0)
	saturday := e.lockWithCutoff(t, sat, "15:00", http.StatusOK)
	clockAt(t, sat, 16, 27, 0) // sesudah cutoff Sabtu: barang ikut rekap berikutnya, uang tetap Sabtu
	e.ownOrder(t, 1, true)
	clockAt(t, sun, 13, 0, 0)
	e.ownOrder(t, 2, true)

	e.closeDay(t, mon, true, http.StatusBadRequest) // belum terjadi
	e.closeDay(t, sat, true, http.StatusConflict)   // sudah dikunci
	e.closeDay(t, sun, true, http.StatusOK)
	e.closeDay(t, sun, true, http.StatusOK) // kiriman ulang aman
	clockAt(t, sun, 18, 0, 0)
	e.ownOrder(t, 1, true)
	if d := e.report(t, sun); !d.ClosedDay || d.CanLock || !d.CanChangeClosed {
		t.Fatalf("hari libur: %+v", d)
	}
	e.lock(t, sun, http.StatusConflict)

	clockAt(t, mon, 9, 0, 0)
	e.ownOrder(t, 1, true)
	clockAt(t, mon, 16, 30, 0)
	draft := e.report(t, mon)
	if draft.WindowStart != saturday.WindowEnd || draft.Totals.OwnPcs != 5 || !slices.Equal(draft.MergedDates, []string{sun}) ||
		draft.Cash.TotalIn != 6000 || len(draft.PendingEarlier) != 0 || !draft.CanLock {
		t.Fatalf("rekap gabungan: kas %+v | %+v", draft.Cash, draft)
	}
	if !strings.HasPrefix(draft.MessageText, "*SENIN, 7 DESEMBER 2026*\nTermasuk hari libur MINGGU, 6 DESEMBER 2026\n\n") {
		t.Fatal(draft.MessageText)
	}

	// Batal libur memisahkan lagi; Senin kembali menunggu Minggu.
	e.closeDay(t, sun, false, http.StatusOK)
	if d := e.report(t, mon); len(d.PendingEarlier) != 1 || d.PendingEarlier[0] != sun || len(d.MergedDates) != 0 || d.Cash.TotalIn != 4000 {
		t.Fatalf("setelah batal libur: %+v", d)
	}
	e.closeDay(t, sun, true, http.StatusOK)

	// Selasa menunggu Senin, bukan Minggu yang libur.
	clockAt(t, tue, 16, 30, 0)
	if d := e.report(t, tue); len(d.PendingEarlier) != 1 || d.PendingEarlier[0] != mon {
		t.Fatalf("periode tertunda: %v", d.PendingEarlier)
	}
	locked := e.lock(t, mon, http.StatusOK)
	if locked.Locked.CashChanged || locked.Totals.OwnPcs != 5 || locked.Cash.TotalIn != 6000 {
		t.Fatalf("snapshot gabungan: %+v", locked)
	}
	e.closeDay(t, sun, false, http.StatusConflict)
	if d := e.report(t, tue); d.Totals.OwnPcs != 0 || d.Cash.TotalIn != 0 || !d.CanLock {
		t.Fatalf("tidak boleh terhitung dua kali: %+v", d)
	}
	e.lock(t, tue, http.StatusOK)
	requireValidBackup(t, e.f)
}

func TestConsecutiveClosedDaysWithoutEarlierLock(t *testing.T) {
	e := newReportEnv(t)
	for i, date := range []string{"2026-12-04", "2026-12-05", "2026-12-06"} {
		clockAt(t, date, 12, 0, 0)
		e.ownOrder(t, 1, true)
		e.cash(t, date, 1000)
		if i > 0 {
			e.closeDay(t, date, true, http.StatusOK)
		}
	}
	clockAt(t, "2026-12-07", 16, 0, 0)
	d := e.report(t, "2026-12-07")
	if len(d.PendingEarlier) != 1 || d.PendingEarlier[0] != "2026-12-04" || d.Totals.OwnPcs != 2 || d.Cash.TotalIn != 2000 {
		t.Fatalf("libur beruntun: kas %+v | %+v", d.Cash, d)
	}
	e.lock(t, "2026-12-04", http.StatusOK)
	if d := e.lock(t, "2026-12-07", http.StatusOK); d.Totals.OwnPcs != 2 || len(d.MergedDates) != 2 {
		t.Fatalf("snapshot libur beruntun: %+v", d)
	}
	requireValidBackup(t, e.f)
}

func TestReviewedCashMustMatchAtLock(t *testing.T) {
	for _, merged := range []bool{false, true} {
		e := newReportEnv(t)
		date := dayD
		if merged {
			e.closeDay(t, dayD, true, 200)
			date = dayD1
		}
		clockAt(t, date, 17, 0, 0)
		e.cash(t, dayD, 1000)
		body := func() string {
			r := e.f.json("GET", "/api/daily-report?date="+date, "", "")
			requireInventoryStatus(t, r, 200)
			d := decodeInventoryResponse[struct {
				Fingerprint string `json:"review_fingerprint"`
			}](t, r)
			return fmt.Sprintf(`{"date":%q,"include_cash":true,"review_fingerprint":%q}`, date, d.Fingerprint)
		}
		stale := body()
		e.cash(t, dayD, 2000)
		const path = "/api/daily-report/lock"
		conflict := e.f.json("POST", path, stale, "")
		requireInventoryStatus(t, conflict, 409)
		if !strings.Contains(conflict.Body.String(), "berubah") {
			t.Fatal("perlu pesan tinjau ulang")
		}
		requireInventoryStatus(t, e.f.json("POST", path, fmt.Sprintf(`{"date":%q,"include_cash":true}`, date), ""), 409)
		e.f.count("SELECT count(*) FROM daily_reports", 0)
		fresh := body()
		locked := e.f.json("POST", path, fresh, "")
		requireInventoryStatus(t, locked, 200)
		e.cash(t, dayD, 5000)
		replay := e.f.json("POST", path, stale, "")
		requireInventoryStatus(t, replay, 200)
		if decodeInventoryResponse[dailyreport.Draft](t, replay).MessageText != decodeInventoryResponse[dailyreport.Draft](t, locked).MessageText {
			t.Fatal("snapshot berubah")
		}
	}
}
