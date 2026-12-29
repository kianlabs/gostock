package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/finance"
)

func TestManualCashInMamaOrderPaymentEndToEnd(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "manual-cash-in.db")
	f := openInventoryFixture(t, dbPath)
	model := f.createModel()
	variantID := f.createMotif(model, `[{"size":"M","stock":10}]`).Variants[0].ID

	// Catat baseline stok, pesanan, sinergi, settlement, dan event rekap barang.
	var stockBefore int
	if err := f.db.QueryRow("SELECT stock FROM variants WHERE id=?", variantID).Scan(&stockBefore); err != nil {
		t.Fatal(err)
	}
	countTable := func(table string) int {
		t.Helper()
		var n int
		if err := f.db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	movementsBefore := countTable("stock_movements")
	ordersBefore := countTable("orders")
	orderItemsBefore := countTable("order_items")
	synergyItemsBefore := countTable("synergy_items")
	settlementsBefore := countTable("settlements")
	reportEventsBefore := countTable("report_item_events")

	// Gunakan tanggal hari ini (WIB) agar valid terhadap batas waktu server.
	todayWIB := time.Now().In(finance.WIB)
	dateStr := todayWIB.Format("2006-01-02")
	prevDateStr := todayWIB.AddDate(0, 0, -1).Format("2006-01-02")
	occurredAt := time.Date(todayWIB.Year(), todayWIB.Month(), todayWIB.Day(), 12, 0, 0, 0, finance.WIB).Unix()

	// 1. Validasi: tanpa Idempotency-Key ditolak, kategori tidak dikenal ditolak, nominal <= 0 ditolak, rekening nonaktif/unknown (id=5) ditolak.
	res := sendMVP(t, f, http.MethodPost, "/api/finance/manual", "", finance.ManualInput{
		Category: "mama_order_payment", Amount: 120000, AccountID: 1, OccurredAt: occurredAt,
	})
	requireInventoryStatus(t, res, http.StatusBadRequest)
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-bad-cat", finance.ManualInput{
		Category: "customer_payment", Amount: 120000, AccountID: 1, OccurredAt: occurredAt,
	})
	requireInventoryStatus(t, res, http.StatusBadRequest)
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-zero", finance.ManualInput{
		Category: "mama_order_payment", Amount: 0, AccountID: 1, OccurredAt: occurredAt,
	})
	requireInventoryStatus(t, res, http.StatusBadRequest)
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-unknown-acc", finance.ManualInput{
		Category: "mama_order_payment", Amount: 120000, AccountID: 5, OccurredAt: occurredAt,
	})
	requireInventoryStatus(t, res, http.StatusConflict)

	// 2. Catat uang masuk tunai (account_id=1) + replay idempoten.
	cashInPayload := finance.ManualInput{
		Category:   "mama_order_payment",
		Amount:     175000,
		AccountID:  1,
		OccurredAt: occurredAt,
		Note:       "Order WA Mamah Bu Ani",
	}
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-cash-1", cashInPayload)
	requireInventoryStatus(t, res, http.StatusCreated)
	cashReceipt := decodeInventoryResponse[finance.Receipt](t, res)
	if cashReceipt.ID <= 0 {
		t.Fatalf("receipt id tidak valid: %+v", cashReceipt)
	}
	// Replay dengan kunci & payload sama mengembalikan ID sama tanpa menggandakan baris.
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-cash-1", cashInPayload)
	requireInventoryStatus(t, res, http.StatusCreated)
	replayReceipt := decodeInventoryResponse[finance.Receipt](t, res)
	if replayReceipt.ID != cashReceipt.ID {
		t.Fatalf("replay mengembalikan ID berbeda: got %d want %d", replayReceipt.ID, cashReceipt.ID)
	}
	// Reuse kunci sama dengan payload berbeda harus ditolak 409.
	diffPayload := cashInPayload
	diffPayload.Amount = 200000
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-cash-1", diffPayload)
	requireInventoryStatus(t, res, http.StatusConflict)

	// 3. Catat uang masuk transfer (account_id=2, BRI) di hari yang sama.
	res = sendMVP(t, f, http.MethodPost, "/api/finance/manual", "mama-bri-1", finance.ManualInput{
		Category:   "mama_order_payment",
		Amount:     325000,
		AccountID:  2,
		OccurredAt: occurredAt,
		Note:       "Transfer BRI pesanan Mamah",
	})
	requireInventoryStatus(t, res, http.StatusCreated)
	briReceipt := decodeInventoryResponse[finance.Receipt](t, res)

	// 4. Verifikasi Buku Kas (period=day + filter category=mama_order_payment).
	daySummary := financeSummary(t, f, fmt.Sprintf("period=day&date=%s", dateStr))
	if daySummary.TotalIn != 500000 || daySummary.TotalOut != 0 || daySummary.Difference != 500000 {
		t.Fatalf("ringkasan Buku Kas salah: %+v", daySummary)
	}
	if daySummary.ByMethod["cash"].In != 175000 || daySummary.ByMethod["transfer"].In != 325000 {
		t.Fatalf("by_method salah: %+v", daySummary.ByMethod)
	}
	filtered := financeSummary(t, f, fmt.Sprintf("period=day&date=%s&category=mama_order_payment", dateStr))
	if filtered.Total != 2 || len(filtered.Entries) != 2 {
		t.Fatalf("filter kategori mama_order_payment salah: total=%d len=%d", filtered.Total, len(filtered.Entries))
	}
	for _, entry := range filtered.Entries {
		if entry.Direction != "in" || entry.SourceKind != "manual" || entry.Category != "mama_order_payment" {
			t.Fatalf("entri manual cash-in tidak sesuai: %+v", entry)
		}
	}

	// 5. Verifikasi Rekap Harian hari tersebut memuat kas masuk, tetapi barang terjual & setoran tetap 0.
	reportRes := f.json(http.MethodGet, fmt.Sprintf("/api/daily-report?date=%s", dateStr), "", "")
	requireInventoryStatus(t, reportRes, http.StatusOK)
	report := decodeInventoryResponse[dailyreport.Draft](t, reportRes)
	if report.Totals.OwnPcs != 0 || report.Totals.SynergyPcs != 0 || report.Totals.TotalPcs != 0 || report.Totals.Obligation != 0 {
		t.Fatalf("rekap barang terpengaruh manual cash-in: %+v", report.Totals)
	}
	if report.Cash == nil || report.Cash.TotalIn != 500000 || report.Cash.TotalOut != 0 || report.Cash.Difference != 500000 {
		t.Fatalf("rekap kas harian tidak memuat uang masuk manual: %+v", report.Cash)
	}
	if !strings.Contains(report.MessageText, "Tunai: 175.000") ||
		!strings.Contains(report.MessageText, "*Total: 500.000*") {
		t.Fatalf("teks WA Rekap Harian tidak memuat rincian kas masuk:\n%s", report.MessageText)
	}
	// Hari sebelumnya tidak boleh bocor.
	prevReportRes := f.json(http.MethodGet, fmt.Sprintf("/api/daily-report?date=%s", prevDateStr), "", "")
	requireInventoryStatus(t, prevReportRes, http.StatusOK)
	prevReport := decodeInventoryResponse[dailyreport.Draft](t, prevReportRes)
	if prevReport.Cash == nil || prevReport.Cash.TotalIn != 0 || prevReport.Cash.Difference != 0 {
		t.Fatalf("kas hari sebelumnya terpengaruh transaksi hari ini: %+v", prevReport.Cash)
	}

	// 6. Verifikasi nol efek samping ke stok, pesanan, sinergi, settlement, dan report_item_events.
	var stockAfter int
	if err := f.db.QueryRow("SELECT stock FROM variants WHERE id=?", variantID).Scan(&stockAfter); err != nil {
		t.Fatal(err)
	}
	if stockAfter != stockBefore ||
		countTable("stock_movements") != movementsBefore ||
		countTable("orders") != ordersBefore ||
		countTable("order_items") != orderItemsBefore ||
		countTable("synergy_items") != synergyItemsBefore ||
		countTable("settlements") != settlementsBefore ||
		countTable("report_item_events") != reportEventsBefore {
		t.Fatalf("manual cash-in mengubah tabel operasional: stock %d->%d", stockBefore, stockAfter)
	}

	// 7. Koreksi entri tunai: buat baris pembalik direction='out', kecualikan dari total Buku Kas & Rekap Harian, simpan histori.
	corrRes := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", cashReceipt.ID),
		"corr-mama-1", finance.CorrectionInput{Reason: "Salah ketik nominal"})
	requireInventoryStatus(t, corrRes, http.StatusCreated)
	corrReceipt := decodeInventoryResponse[finance.Receipt](t, corrRes)
	var corrDir, corrCat string
	var corrOf int
	if err := f.db.QueryRow("SELECT direction,category,correction_of FROM finance_entries WHERE id=?", corrReceipt.ID).
		Scan(&corrDir, &corrCat, &corrOf); err != nil {
		t.Fatal(err)
	}
	if corrDir != "out" || corrCat != "correction" || corrOf != cashReceipt.ID {
		t.Fatalf("baris koreksi tidak sesuai: dir=%s cat=%s of=%d", corrDir, corrCat, corrOf)
	}
	// Koreksi kedua pada catatan yang sama ditolak 409.
	corrRes2 := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", cashReceipt.ID),
		"corr-mama-2", finance.CorrectionInput{Reason: "Dobel"})
	requireInventoryStatus(t, corrRes2, http.StatusConflict)

	// Buku Kas & Rekap Harian sekarang hanya menghitung BRI Rp325.000, sementara histori tetap 3 baris (BRI, tunai lama, koreksi).
	afterSummary := financeSummary(t, f, fmt.Sprintf("period=day&date=%s", dateStr))
	if afterSummary.TotalIn != 325000 || afterSummary.TotalOut != 0 || afterSummary.Difference != 325000 {
		t.Fatalf("ringkasan Buku Kas pascakoreksi salah: %+v", afterSummary)
	}
	if afterSummary.Total != 3 {
		t.Fatalf("histori audit seharusnya tetap 3 baris, got %d", afterSummary.Total)
	}
	afterReportRes := f.json(http.MethodGet, fmt.Sprintf("/api/daily-report?date=%s", dateStr), "", "")
	requireInventoryStatus(t, afterReportRes, http.StatusOK)
	afterReport := decodeInventoryResponse[dailyreport.Draft](t, afterReportRes)
	if afterReport.Cash == nil || afterReport.Cash.TotalIn != 325000 || afterReport.Cash.TotalOut != 0 || afterReport.Cash.Difference != 325000 {
		t.Fatalf("Rekap Harian pascakoreksi salah: %+v", afterReport.Cash)
	}

	// 8. Backup & Verify harus LULUS untuk DB yang berisi entri mama_order_payment aktif + terkoreksi.
	if briReceipt.ID <= 0 {
		t.Fatal("briReceipt invalid")
	}
	backupPath := filepath.Join(t.TempDir(), "manual-cash-in-backup.db")
	if err := backup.Create(t.Context(), dbPath, backupPath); err != nil {
		t.Fatalf("backup.Create gagal: %v", err)
	}
	if err := backup.Verify(t.Context(), backupPath); err != nil {
		t.Fatalf("backup.Verify gagal: %v", err)
	}
}
