package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

const dayD2 = "2026-12-25"

// DR-001 (P1): item Rp85.000, potongan NULL, pickup+lunas sebelum cutoff;
// setelah cutoff refund penuh tanpa mengurangi barang, harga share berubah ke Rp100.000,
// lalu potongan diisi Rp90.000. Nilai lama tidak boleh menjadi -Rp5.000;
// harus tampil eksplisit sebagai (nominal belum lengkap) dan tidak memblokir kunci selamanya.
func TestDailyReportDR001HistoricalValuationPriceChangeAfterCutoff(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	orderID, itemID := e.synergyOrderFor(t, "Dinan", "dress dr001", 1, 85000, nil)
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, itemID)
	e.pay(t, orderID)

	// Sesudah cutoff 16.00: refund penuh tanpa menghapus barang, ubah share 85k -> 100k, lalu isi potongan 90k.
	clockAt(t, dayD, 17, 0, 0)
	detail := mvpOrderDetail(t, e.f, orderID)
	sendOrderAction(t, e.f, orderID, nextKey("dr001-ref"), orders.OrderAction{
		Action: "refund", ExpectedRevision: detail.Revision, RefundReason: "koreksi harga",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RF-DR001"}},
	}, http.StatusOK)
	synergyAction(t, e.f, itemID, nextKey("dr001-price"), synergy.ItemAction{
		Action: "set_price", SharePrice: i64(100000),
	}, http.StatusOK)
	synergyAction(t, e.f, itemID, nextKey("dr001-ded"), synergy.ItemAction{
		Action: "set_deduction", DeductionPerPcs: i64(90000),
	}, http.StatusOK)

	clockAt(t, dayD, 18, 0, 0)
	d := e.report(t, dayD)
	if d.Totals.Obligation != 0 || d.Totals.Incomplete != 1 || len(d.Blocking) != 0 || !d.CanLock {
		t.Fatalf("DR-001 day D salah: obligation=%d incomplete=%d blocking=%+v canLock=%v blocked=%q\n%s",
			d.Totals.Obligation, d.Totals.Incomplete, d.Blocking, d.CanLock, d.LockBlocked, d.MessageText)
	}
	if strings.Contains(d.MessageText, "-5") || !strings.Contains(d.MessageText, "dress dr001 (nominal belum lengkap)") {
		t.Fatalf("DR-001 teks D mengandung nominal salah:\n%s", d.MessageText)
	}

	// Harus dapat dikunci secara eksplisit (tidak deadlock selamanya).
	lockedD := e.lock(t, dayD, http.StatusOK)
	if lockedD.Totals.Obligation != 0 || lockedD.Totals.Incomplete != 1 {
		t.Fatalf("locked D = %+v", lockedD.Totals)
	}

	// Periode D+1 mencatat koreksi dari belum lengkap -> unit baru 10.000 (100k - 90k).
	clockAt(t, dayD1, 17, 0, 0)
	next := e.report(t, dayD1)
	if next.Totals.Obligation != 10000 || next.Totals.Incomplete != 1 {
		t.Fatalf("DR-001 D+1 salah: totals=%+v\n%s", next.Totals, next.MessageText)
	}
	if !strings.Contains(next.MessageText, "dress dr001 -1x (nominal belum lengkap)") ||
		!strings.Contains(next.MessageText, "dress dr001 +1x10=+10") {
		t.Fatalf("DR-001 teks D+1 salah:\n%s", next.MessageText)
	}
}

// DR-002 (P2): penguncian berurutan ditegakkan secara atomik di server.
// Periode terdahulu yang berisi event belum terkunci memblokir penguncian periode berikutnya (409).
// Periode kosong boleh dilewati; setelah periode terdahulu dikunci, periode berikutnya kembali bisa dikunci.
func TestDailyReportDR002SequentialLockEnforcedAndEmptySkipped(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	// Event pada dayD (23 Des). dayD1 (24 Des) KOSONG. Event pada dayD2 (25 Des).
	clockAt(t, dayD, 10, 0, 0)
	e.ownOrder(t, 1, true)

	clockAt(t, dayD2, 10, 0, 0)
	e.ownOrder(t, 2, true)

	clockAt(t, dayD2, 17, 0, 0)
	d2 := e.report(t, dayD2)
	if d2.CanLock || len(d2.PendingEarlier) != 1 || d2.PendingEarlier[0] != dayD {
		t.Fatalf("dayD2 harus terblokir oleh dayD: canLock=%v pending=%v reason=%q", d2.CanLock, d2.PendingEarlier, d2.LockBlocked)
	}
	// Endpoint lock harus menolak 409 baik untuk dayD2 maupun dayD1 selama dayD belum dikunci.
	e.lock(t, dayD2, http.StatusConflict)
	e.lock(t, dayD1, http.StatusConflict)

	// Recovery: kunci dayD, lalu langsung kunci dayD2 melewati dayD1 yang kosong!
	e.lock(t, dayD, http.StatusOK)
	d2After := e.report(t, dayD2)
	if !d2After.CanLock || len(d2After.PendingEarlier) != 0 {
		t.Fatalf("dayD2 harus terbuka setelah dayD dikunci (dayD1 kosong dilewati): canLock=%v pending=%v", d2After.CanLock, d2After.PendingEarlier)
	}
	lockedD2 := e.lock(t, dayD2, http.StatusOK)
	if lockedD2.Status != dailyreport.StatusLocked || lockedD2.OwnNewPcs != 2 {
		t.Fatalf("locked dayD2 = %+v", lockedD2)
	}
}

// DR-003 (P2): 50 GET berulang menghasilkan urutan baris koreksi identik 100% (negatif dahulu),
// dan pratinjau identik dengan snapshot saat dikunci.
func TestDailyReportDR003DeterministicLineOrdering50RepeatedGET(t *testing.T) {
	e := newReportEnv(t, "Javaz")
	orderID, itemID := e.synergyOrderFor(t, "Javaz", "item deterministik", 2, 90000, i64(10000))
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, itemID)
	e.pay(t, orderID)
	clockAt(t, dayD, 17, 0, 0)
	e.lock(t, dayD, http.StatusOK)

	// Ubah potongan setelah cutoff agar terbentuk sepasang baris koreksi (-2x80 dan +2x75)
	// dengan item_key, order, dan nama barang yang sama persis.
	clockAt(t, dayD, 18, 0, 0)
	synergyAction(t, e.f, itemID, nextKey("dr003-ded"), synergy.ItemAction{
		Action: "set_deduction", DeductionPerPcs: i64(15000),
	}, http.StatusOK)

	clockAt(t, dayD1, 17, 0, 0)
	first := e.report(t, dayD1)
	if len(first.Corrections) != 1 || len(first.Corrections[0].Lines) != 2 {
		t.Fatalf("expected 2 correction lines, got %+v", first.Corrections)
	}
	if first.Corrections[0].Lines[0].Qty >= 0 || first.Corrections[0].Lines[1].Qty <= 0 {
		t.Fatalf("negatif harus muncul dahulu: %+v", first.Corrections[0].Lines)
	}
	firstLinesJSON, err := json.Marshal(first.Corrections)
	if err != nil {
		t.Fatal(err)
	}

	for i := 0; i < 50; i++ {
		got := e.report(t, dayD1)
		if got.MessageText != first.MessageText {
			t.Fatalf("iterasi %d MessageText berbeda:\ngot:\n%s\nwant:\n%s", i, got.MessageText, first.MessageText)
		}
		gotJSON, _ := json.Marshal(got.Corrections)
		if string(gotJSON) != string(firstLinesJSON) {
			t.Fatalf("iterasi %d Corrections berbeda:\ngot:  %s\nwant: %s", i, gotJSON, firstLinesJSON)
		}
	}

	// Pratinjau GET wajib identik dengan snapshot terkunci.
	locked := e.lock(t, dayD1, http.StatusOK)
	if locked.MessageText != first.MessageText {
		t.Fatalf("snapshot terkunci berbeda dari pratinjau GET:\nlocked:\n%s\npreview:\n%s", locked.MessageText, first.MessageText)
	}
}
