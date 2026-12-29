# Menelusuri kas di Rekap Harian

Buka **Menu → Rekap Harian**, pilih tanggal, lalu matikan **Sertakan Rekap Kas**.
Rincian kas tetap terlihat di layar. Yang hilang hanya bagian kas di pratinjau WhatsApp.

## Dari layar ke SQLite dan kembali

1. [DailyReportScreen](../frontend/src/components/daily-report/daily-report-screen.tsx)
   memakai tanggal, pilihan kas dan cutoff dalam kunci React Query.
   [fetchDailyReport](../frontend/src/api/daily-report.ts) mengirim ketiganya
   ke `GET /api/daily-report`. Cek parameter ini di Network jika tanggal terlihat salah.
2. [Register](../internal/dailyreport/http.go) meneruskan permintaan ke
   [GetWithCutoff](../internal/dailyreport/service.go). Untuk tanggal terkunci,
   `loadLocked` membaca snapshot dari `daily_reports`. Untuk draft,
   [ComputeWithCutoff](../internal/dailyreport/compute.go) menghitung ulang laporan.
3. [loadCashRange](../internal/dailyreport/cash.go) membaca `finance_entries`
   berdasarkan hari kalender WIB. Cutoff barang pukul 15.00 tetap mengikutkan
   uang keluar pukul 16.00 pada tanggal yang sama. Hari libur yang digabung
   memperluas rentang kas tanpa memindahkan transaksi di Buku Kas.
4. [BuildMessage](../internal/dailyreport/format.go) memeriksa `IncludeCash`
   saat menyusun teks. [CashBreakdown](../frontend/src/components/daily-report/cash-breakdown.tsx)
   menampilkan baris dan total dari server. Komponen yang sama juga menampilkan
   `locked.live_cash` saat pengguna membuka perbandingan kas terbaru.

## Di mana mengubahnya?

- **Tampilan baris atau pesan kosong** — ubah `CashSection`. Jangan menjumlahkan
  ulang di React. [TestDailyReportBrowser](../internal/server/browser_test.go)
  menyiapkan data sintetis untuk [uji layar](../frontend/e2e/daily-report.mjs).
  Rp2.050.000 masuk dikurangi Rp1.540.000 keluar harus tampil sebagai Rp510.000.
- **Nama pengeluaran** — periksa `cashOutLabel` dan `outRank` bersama.
  Dua pengeluaran dengan label sama digabung. Awalan `Setoran ` juga menentukan
  urutan. Cek [TestCashOutLabel](../internal/dailyreport/dailyreport_test.go)
  dan [tes kas lintas tengah malam](../internal/server/daily_report_acceptance_test.go)
  sebelum mengubah label.
- **Penguncian** — `lockDailyReport` mengirim `review_fingerprint` ke
  `POST /api/daily-report/lock`. Untuk kunci baru, `LockWithCutoff` menghitung
  ulang isi di dalam transaksi. Jika kas berubah setelah ditinjau, respons
  harus 409 dan belum ada baris tersimpan. Uji dengan
  [TestReviewedCashMustMatchAtLock](../internal/server/daily_report_closed_day_test.go).
  Permintaan ulang untuk tanggal yang sudah terkunci mengembalikan snapshot lama.
- **Nominal sumber kas** — di [form Buku Kas](../frontend/src/components/finance/manual-cash-sheet.tsx),
  cek `parsedAmount` dan `ready` sebelum `mutation.send`.
  [Uji input](../frontend/e2e/cash-order-refresh.mjs) memantau
  `POST /api/finance/manual`. Input `-50000`, `.50` dan `,50` harus menghasilkan
  nol permintaan. Setelah input valid disimpan sekali, nilai yang dikirim harus 50000.

## Uji dari akar repo

```sh
go test -count=1 ./internal/dailyreport ./internal/server -run 'TestCashOutLabel|TestDailyReportCash|TestReviewedCashMustMatchAtLock|TestClosedDayMergesIntoNextReport'
```

Untuk uji layar, ikuti [langkah browser di CI](../.github/workflows/quality.yml)
agar frontend sudah dibangun dan Chromium serta WebKit tersedia.
Tanpa `PLAYWRIGHT_MODULE`, Go melewati `TestDailyReportBrowser`.
