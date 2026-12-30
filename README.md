# GoStock

GoStock adalah aplikasi manajemen stok dan pesanan untuk toko pakaian.
Aplikasi ini dipakai untuk mencatat katalog produk, stok per motif dan
ukuran, data pelanggan, serta pesanan dengan reservasi stok yang aman
dari penjualan berlebih (oversell).

Untuk pengembang, mulai dari [alur kas di Rekap Harian](docs/rekap-kas.md).

## Fitur

- Katalog produk dengan motif, varian ukuran, dan foto produk
- Manajemen stok: restock, koreksi stok, dan riwayat pergerakan stok
- Data pelanggan dengan nomor WhatsApp
- Pesanan dengan reservasi stok atomik: stok yang sudah dipesan
  pelanggan tidak bisa terjual dua kali
- Dashboard ringkasan toko dan daftar pesanan yang perlu disiapkan
- Pembayaran tunai/transfer/kombinasi per rekening penerima, sisa tagihan, dan refund append-only
- Sinergi Toko: barang toko lain tanpa katalog/stok sendiri, checklist ambil per toko, pending, retur, dan settlement per toko dengan kredit retur
- Bagikan ke WhatsApp manual: pilih foto stok sendiri yang ready, caption harga katalog dibuat otomatis, lalu grup dipilih dan pesan dikirim manual lewat share sheet HP (tanpa bot/API/kirim otomatis)
- Buku Kas sederhana: uang masuk/keluar otomatis dari pembayaran, refund, settlement, dan pengembalian toko, plus pengeluaran manual dan koreksi auditable
- Login admin dengan PIN 6 digit, sesi aman, dan perlindungan
  brute-force (percobaan PIN salah berulang akan dikunci sementara)
- Backup dan verifikasi backup database dari command line
- Notifikasi Web Push per perangkat untuk pesanan baru, pembayaran diterima, dan pesanan dibatalkan dari perangkat lain

Bagikan ke WhatsApp hanya menampilkan motif stok sendiri yang ready dan
berfoto di server ini (barang Sinergi tidak ikut). Maksimal 10 foto sekali
bagikan; foto disiapkan lebih dulu (dikecilkan maks 1080px JPEG) agar tombol
Bagikan langsung membuka share sheet dalam gestur pengguna. Bila HP tidak
mendukung foto+caption sekaligus, caption disalin untuk ditempel manual;
bila share sheet tidak tersedia, foto dapat disimpan lalu dilampirkan manual
dari WhatsApp. Tidak ada grup yang dipilihkan dan tidak ada pesan yang
terkirim otomatis.

## Teknologi

- Backend: Go, Gin
- Database: SQLite (mode WAL)
- Frontend: React, TypeScript, Vite, Tailwind CSS

Backend dan frontend berjalan sebagai satu aplikasi: server Go
menyajikan API sekaligus file frontend hasil build.

## Menjalankan secara lokal

Versi yang diuji adalah Go 1.27.5 dan Node.js 26.15.1. Node.js hanya diperlukan untuk pengembangan dan build.

Build frontend:

```sh
cd frontend
npm ci
npm run build
cd ..
```

Sebelum menjalankan server pertama kali, buat PIN admin dari terminal dengan input tersembunyi melalui `stdin`. Masukkan PIN dan konfirmasi pada dua baris terpisah.

```sh
read -r -s -p "PIN baru (6 digit): " p1; echo
read -r -s -p "Konfirmasi PIN: " p2; echo
printf '%s\n%s\n' "$p1" "$p2" | go run ./cmd/gostock pin init
unset p1 p2
```

Jalankan `go run ./cmd/gostock` lalu buka `http://127.0.0.1:8080`. Jika server sudah
berjalan sebelum inisialisasi atau pemulihan pepper, jalankan ulang agar
server membaca berkas yang baru.

Untuk pemulihan apabila PIN terlupa atau `admin-pin.pepper` hilang, ganti `pin init` dengan `pin reset`. Pastikan tidak ada terminal lain yang mencatat variabel shell tersebut, dan simpan cadangan `admin-pin.pepper` secara **terenkripsi dan terpisah** dari backup database SQLite.

## Konfigurasi

Konfigurasi dibaca dari environment variable:

| Variable | Keterangan |
| --- | --- |
| `GOSTOCK_ADDR` | Alamat listen server, bawaan `127.0.0.1:8080` |
| `GOSTOCK_DATA_DIR` | Folder data (database SQLite dan berkas PIN) |
| `GOSTOCK_FRONTEND_DIR` | Folder hasil build frontend |
| `GOSTOCK_SECURE_COOKIES` | Isi `1` bila diakses lewat HTTPS |
| `GOSTOCK_PUSH_DNS_SERVER` | Server DNS khusus pengirim Web Push, format `IP:port` (mis. `1.1.1.1:53`). Kosong memakai resolver sistem. Isi di lingkungan tanpa `/etc/resolv.conf` (mis. Termux di Android) agar resolusi host penyedia push tidak gagal; nilai tidak valid menghentikan startup. Akar CA TLS mengikuti sistem dan menghormati `SSL_CERT_FILE` (di Termux arahkan ke `$PREFIX/etc/tls/cert.pem`) |
| `GOSTOCK_TLS_CERT_FILE` | Berkas sertifikat TLS (opsional) |
| `GOSTOCK_TLS_KEY_FILE` | Berkas kunci TLS (opsional) |
| `GOSTOCK_PIN_MAX_ATTEMPTS` | Percobaan PIN salah sebelum dikunci, bawaan `5`, rentang 3–10 |
| `GOSTOCK_PIN_LOCKOUT` | Lama kunci PIN, bawaan `15m`, rentang `1m`–`1h` |
| `GOSTOCK_SESSION_MAX_AGE` | Umur maksimum sesi, bawaan `12h`, rentang `1m`–`168h` |
| `GOSTOCK_SESSION_IDLE` | Sesi kedaluwarsa setelah diam, bawaan `30m`, rentang `1m`–`24h` |
| `GOSTOCK_VAPID_SUBJECT` | Subjek VAPID Web Push (URL atau `mailto:`), bawaan `https://stok.kianlabs.my.id` |
| `GOSTOCK_TRUST_CLOUDFLARE_IP` | Isi `1` hanya di belakang Cloudflare Tunnel (origin loopback) agar batas percobaan PIN berlaku per alamat IP pengunjung. Header IP hanya dipercaya dari peer loopback; permintaan langsung dari peer lain tidak dapat memalsukan identitas. Mengaktifkan opsi ini juga menaikkan ambang kunci global persisten menjadi 4× batas per-IP: tebakan terdistribusi mendapat lebih banyak percobaan per jendela, sebagai gantinya orang asing jauh lebih sulit mengunci pemilik. Aktifkan hanya dengan persetujuan pemilik |

## Backup

```sh
# Membuat snapshot backup database yang konsisten
go run ./cmd/gostock backup <file-tujuan.db>

# Memverifikasi file backup
go run ./cmd/gostock verify-backup <file-backup.db>
```

Cadangan pepper terenkripsi dibuat dan dipulihkan terpisah dari snapshot
database. Frasa sandi dibaca dari stdin (dua baris saat membuat cadangan:
frasa sandi dan konfirmasi; satu baris saat memulihkan), minimal 12
karakter, dan tidak pernah ditulis ke berkas cadangan. Simpan frasa sandi
terpisah dari berkas cadangan maupun backup database. Pemulihan menolak
menimpa pepper yang masih ada.

```sh
go run ./cmd/gostock pepper backup <file-cadangan>
go run ./cmd/gostock pepper restore <file-cadangan>
```

Snapshot berisi database dan foto unggahan. Sesi aktif dan pengiriman notifikasi yang masih tertunda dihapus dari salinan. Langganan push ikut tersimpan di snapshot, jadi perlakukan file backup sebagai data rahasia.
Uji pemulihan dalam direktori privat terpisah dengan salinan snapshot bernama
`gostock.db` dan pepper yang cocok. Jangan menimpa database yang sedang aktif.

## Pengujian

Jalankan dari root setelah memasang dependensi frontend sesuai lockfile.
Tes Go memakai fixture sintetis. Batasi pemeriksaan ke `cmd` dan `internal` agar pemeriksaan tidak
menjangkau kode Go pihak ketiga di `frontend/node_modules`.

```sh
go mod verify
go vet ./cmd/... ./internal/...
go test -count=1 -coverpkg=./cmd/...,./internal/... ./cmd/... ./internal/...
go test -count=1 -race ./cmd/... ./internal/...
(cd frontend && npm test && npm run typecheck && npm run lint && npm run build)
```

Tes browser bersifat opsional dan memerlukan hasil build terbaru, Playwright
serta Chromium dan WebKit yang sesuai. Atur `PLAYWRIGHT_MODULE` ke path absolut
`playwright/index.mjs` yang sudah tersedia, lalu jalankan
`go test -count=1 -run TestOrderRetryBrowser -v ./internal/server`. Periksa kedua subtes
berjalan. Tanpa variabel tersebut, tes dilewati. Tes membangun server lokal
dan memeriksa efek retry langsung di database sementara.

## Kompatibilitas skema dan pesanan

Skema 022 menyelaraskan batas Keep dengan jadwal. Untuk pesanan baru,
gunakan waktu yang lebih akhir antara cutoff harian dan pukul 15.00 WIB
pada tanggal ambil/kirim. Cutoff harian jatuh hari ini jika pesanan dicatat
sebelum 15.00 WIB dan besok jika dicatat mulai 15.00 WIB. Pending manual
hanya sekali, sampai 15.00 WIB sehari setelah batas awal.

**Pending dan perubahan jadwal**

Di detail pesanan, **Pending** menggeser jadwal ambil/kirim satu hari
kalender WIB pada jam yang sama. Jika jadwal tersimpan kosong, jadwal tetap
kosong. Jadwal dan batas Keep bergeser dalam satu transaksi tanpa mengubah
reservasi, pembayaran, atau rekap. Contoh untuk jadwal Selasa pukul 18.30 WIB:

| Dicatat Selasa | Batas awal | Jadwal setelah Pending | Batas Pending |
| --- | --- | --- | --- |
| 14.59 | Selasa 15.00 | Rabu 18.30 | Rabu 15.00 |
| 15.00 atau sesudahnya | Rabu 15.00 | Rabu 18.30 | Kamis 15.00 |

Pesanan dan Siapkan Barang memakai tanggal jadwal. Di Pesanan, aturan
**Lewat jadwal** tetap berlaku saat batas Keep tercapai atau jam jadwal lewat.

Pesanan yang sudah Pending sebelum pembaruan tidak diubah otomatis.
Jika pelanggan sudah mengonfirmasi tanggalnya, gunakan **Edit info** untuk
menyelaraskan jadwal. Koreksi jam pada hari yang sama atau pemilihan tanggal
batas awal atau batas Pending mempertahankan kedua batas, termasuk bila
sudah lewat. Pindah ke tanggal lain tetap menghitung ulang batas awal dan
menerapkan satu hari Pending yang sudah dipakai. Hak Pending tidak direset.

Lihat [extendKeep](internal/orders/order_write.go), [rescheduleKeep](internal/orders/order.go)
dan [tes perpindahan grup](internal/server/order_keep_pending_test.go).

Migrasi 022 hanya menggeser batas awal ke waktu yang lebih akhir untuk
pesanan keep/prepared dengan jadwal. Tambahan satu hari untuk Pending
tetap berlaku. Migrasi ini tidak mengubah stok atau pembayaran.

Skema 015 adalah migrasi data saja: menutup parent pesanan aktif tanpa barang
yang dana bersihnya sudah nol (termasuk database kandidat lama skema 013/014).
Status menjadi cancelled/refunded bila ada refund, cancelled/unpaid bila tidak
pernah menerima pembayaran. Revisi naik satu; histori pembayaran, Buku Kas,
stok, dan kewajiban pengembalian fisik Sinergi tidak diubah. Pesanan dengan sisa
refund positif tetap aktif untuk menyelesaikan refund atau pembatalan.

Skema 014 menambahkan `db_metadata` (identitas instance database stabil yang
independen dari rotasi PIN/auth revision) dan `aborted_operations`
(cancellation fence atomik agar permintaan tertunda yang terlambat tiba
ditolak 409 setelah rekonsiliasi terminal). Browser perlu Web Locks API pada
origin aman untuk mencatat transaksi idempoten baru; jika tidak tersedia,
kiriman baru ditahan dengan pesan eksplisit, tetapi rekonsiliasi tetap tersedia.

Skema 013 menormalisasi batas Keep aktif lama (yang belum pernah memakai
Pending) ke cutoff harian 15.00 WIB tanpa perpanjangan otomatis atau
histori fiktif, serta menetapkan status pembayaran `refunded` dan sisa
tagihan nol bagi pesanan selesai yang sudah direfund penuh.

Skema 012 menambahkan Sinergi Toko dan Buku Kas. Master `partner_stores`
hanya nama dengan identitas stabil; toko diarsipkan, tidak dihapus.
`synergy_items` menyimpan snapshot toko, nama barang, ukuran/warna, pcs,
harga share, dan potongan per pcs (bawaan entry Rp10.000, dapat diubah per
barang atau massal). Harga dan potongan boleh dilengkapi belakangan: harga
wajib sebelum totalan/pembayaran, potongan wajib sebelum settlement.
Tagihan pelanggan memakai share, setoran toko `(share - potongan) x pcs`,
ongkir terpisah. Barang Sinergi dapat bercampur barang sendiri dalam satu
pesanan, satu tagihan, dan satu pembayaran; barang Sinergi tidak mengurangi
stok/reservasi dan tidak membuat pergerakan stok atau katalog permanen.
Status empat dimensi terpisah: pemenuhan, fisik, pembayaran (turunan ledger
pesanan), dan setoran. Cutoff Keep 15.00 WIB dan Pending satu kali berlaku
juga. Batal setelah toko menyisihkan tetap diambil lalu dikembalikan; retur
terkonfirmasi mengeluarkan barang dari tagihan dan merefund kelebihan bayar
pelanggan dalam transaksi yang sama.

Settlement manual kapan saja tanpa cutoff: rekap per toko hanya barang
lunas, sudah diserahkan, belum disetor, harga dan potongan lengkap, dan
tidak batal/retur. Seluruh barang eligible saat konfirmasi dibayar penuh
tanpa cicilan, sumber tunai/rekening boleh kombinasi, dan eligibility
divalidasi ulang dalam transaksi yang sama agar tidak dobel. Snapshot
`settlement_items` unik per barang. Retur setelah settlement memilih toko
mengembalikan uang aktual (masuk Buku Kas) atau kredit settlement
berikutnya (`store_credits` + `credit_allocations`); kredit bukan pemasukan
kas dan tidak dapat dipakai dobel atau menjadi negatif.

Untuk setoran baru yang memakai kredit sebagian atau penuh, kirim
`expected_total_due` sesuai total yang ditinjau sebelum pengurangan kredit.
Jika nilai hilang atau berubah, server mengembalikan 409 tanpa memakai
kredit. Muat ulang rekap sebelum mencoba lagi. Pengiriman ulang dengan
kunci dan isi identik tetap mengembalikan hasil yang sudah tercatat.

`finance_entries` adalah Buku Kas sederhana, bukan akuntansi: uang masuk
otomatis dari pembayaran pelanggan dan pengembalian aktual toko, uang
keluar otomatis dari refund dan settlement (hanya uang aktual, bagian
kredit tidak masuk kas), serta pengeluaran manual berkategori ambil gaji,
plastik OPP, lakban, perlengkapan packing, dan operasional lainnya dengan
sumber dana, tanggal, dan catatan. Satu baris per sumber unik
(`source_key`) mencegah pencatatan dobel; koreksi catatan manual membuat
baris pembalik auditable, catatan otomatis dikoreksi lewat transaksi
sumbernya. Ringkasan menampilkan total masuk, total keluar, dan selisih
kas tercatat (bukan laba atau saldo), rincian tunai/transfer dan per
rekening, riwayat, serta filter rekening, jenis, kategori, dan periode
harian/mingguan (Senin-Minggu)/bulanan WIB. Migrasi mengisi Buku Kas dari
ledger pembayaran lama apa adanya, termasuk rekening tidak diketahui;
histori yang tidak diketahui tidak dikarang.

Setiap halaman Buku Kas menyertakan `revision` dari entri terakhir
seluruh buku. Koreksi di luar filter bisa mengubah status entri di dalam
filter. Bila revisi berbeda, muat ulang mulai halaman pertama sebelum
menggabungkan riwayat.

Skema 011 menambahkan master penerima pembayaran `payment_accounts`
(kas tunai; slot rekening bank BRI, Mandiri, dan BCA tanpa identitas pemilik
hardcoded — nama pemilik diisi manual oleh admin bila diperlukan; rekening
tidak diketahui khusus histori; rekening Mamah ditambahkan manual tanpa
menebak bank/detail) dan ledger append-only `order_payments`. Tidak ada
nomor rekening, saldo, atau API bank. Pembayaran lama tunai dicatat ke kas,
transfer lama tetap rekening tidak diketahui. Satu pencatatan pembayaran
melunasi seluruh sisa tagihan (tunai, transfer, atau kombinasi), tanpa
cicilan dan tanpa kelebihan bayar. Tambah barang setelah lunas menjadi sisa
tagihan dan serah terima terblokir sampai lunas. Refund sebagian/penuh
mencatat nominal, alasan, sumber, waktu, dan referensi; pembatalan dan
pengurangan barang merefund kelebihan dana dalam transaksi yang sama.
Refund setelah serah terima tidak mengembalikan stok otomatis. Jika barang
sebenarnya belum diserahkan dan pembayaran penuh salah input telah direfund
seluruhnya, aksi **Koreksi salah serah terima** mengembalikan pesanan stok
sendiri ke Siap diserahkan dan membuka tagihan. Aksi wajib mencatat alasan,
mengunci revisi dan total, serta membuktikan bahwa masing-masing mutasi stok
terakhir adalah serah terima yang hendak dikoreksi. Fisik dan Keep dipulihkan
bersama (Ready tetap), ledger kas tidak disentuh, dan rekap mencatat koreksi
append-only tanpa mengubah snapshot terkunci. Pembayaran sesungguhnya kemudian
dapat dicatat seperti biasa. Pesanan Sinergi, motif/model arsip, dan stok dengan
mutasi lebih baru tidak didukung oleh koreksi ini.

Skema 010 menyimpan cutoff Keep awal di `orders.keep_initial_until` beserta
histori Pending satu kali (`keep_extended_at`, `keep_extension_count`).
Pesanan lama memakai `keep_until` yang sudah tercatat sebagai cutoff awal,
tidak dihitung ulang pada migrasi 010. Lihat perubahan pada skema 022
di atas. Lewat batas tidak membatalkan pesanan atau melepas stok otomatis.

Di Pesanan, grup, filter tanggal dan urutan riwayat memakai waktu serah terima
WIB untuk pesanan Selesai. Daftar dan detail membaca `handed_over_at` dari
event `complete` terakhir yang belum dibatalkan oleh `undo_handover` (urut
ID event). Refund tidak menggeser tanggal ini. Jika riwayatnya tidak tersedia,
waktu serah terima dikosongkan dan daftar tetap memakai jadwal asli, sama
seperti untuk status lain. Aturan ini tidak mengubah cutoff Rekap Harian.

Pesanan aktif masuk kelompok
Lewat jadwal saat batas Keep tercapai atau jadwal terlewati, mana yang
lebih dulu. Daftar persiapan tetap mengikuti jadwal.

Skema 009 menambahkan kesiapan per barang: `order_items.prepared_quantity`
dan `order_items.created_at`. Saat migrasi, barang pada pesanan yang sudah
siap atau selesai dianggap sudah disiapkan penuh, sedangkan barang pada
pesanan keep dan batal mulai dari nol. Pesanan berstatus siap hanya bila
semua barangnya disiapkan penuh. Menambah barang tidak mengembalikan
kesiapan barang lama; barang tambahan ditandai Baru sampai dicentang siap
di menu Siapkan barang atau detail pesanan. Mengurangi barang dan mengganti
cara penerimaan juga tidak mengembalikan kesiapan barang lain. Sebelum
upgrade dari 008, hentikan penulisan, buat dan verifikasi snapshot, serta
simpan binary dan frontend versi lama bersama snapshot 008. Binary lama
menolak database 009, jadi rollback memakai pasangan aplikasi lama dan
snapshot 008 di lokasi bersih; rekonsiliasi transaksi setelah upgrade
sebelum memulihkan data.

Skema 008 menambahkan notifikasi Web Push: langganan per perangkat di
`push_subscriptions`, peristiwa di `notification_outbox`, dan pengiriman
per perangkat di `notification_deliveries`. Kunci VAPID persisten disimpan
terpisah di direktori data dengan izin 0600, di luar Git dan di luar snapshot
database; bila berkas kunci hilang, kunci baru dibuat dan langganan lama
tidak valid sampai perangkat mendaftar ulang.

Skema 007 menyimpan urutan nomor motif per model di
`product_motif_sequences`. Kolom `motifs.motif_number` boleh kosong untuk
motif lama. Indeks unik mencegah dua motif bernomor sama dalam satu model.

Verifier membandingkan seluruh definisi objek SQLite aplikasi dengan hasil
migrasi resmi sesuai versi snapshot (001–022). Objek tambahan atau definisi SQL
manual yang berbeda dapat ditolak. Pada skema 007 ke atas, verifier juga
memeriksa batas urutan motif; pada skema 008 ke atas, snapshot tidak boleh
berisi pengiriman notifikasi tertunda; pada skema 009, verifier juga memeriksa
batas `prepared_quantity`; pada skema 010, verifier memeriksa cutoff awal dan
batas Pending satu kali; pada skema 011, verifier memeriksa ledger pembayaran
tidak melebihi total pesanan aktif/selesai; pada skema 012 ke atas, verifier
memeriksa kredit tidak negatif, settlement seimbang, potongan tidak melebihi
share, dan rekonsiliasi satu-ke-satu Buku Kas dengan ledger sumber. Lihat bagian Runbook upgrade dan rollback untuk cara
menguji pemulihan dengan pasangan binary, frontend dan snapshot yang cocok.

Sebelum upgrade dari skema 5, hentikan penulisan dan verifikasi snapshot.
Saat startup, migrasi 006 menambahkan `orders.revision` dengan nilai awal 1.
Rilis frontend dan backend bersama, lalu muat ulang tab lama. Binary skema 5
menolak skema 6. Untuk rollback sebelum penulisan dibuka kembali, pulihkan
snapshot pra-upgrade beserta versi aplikasi sebelumnya di direktori bersih.
Jika sudah ada transaksi baru, rekonsiliasi dahulu agar transaksi tidak hilang.

Setiap POST pesanan memerlukan `Idempotency-Key`. Kesepuluh aksi pada pesanan
yang sudah ada memerlukan `expected_revision` dari tampilan yang dikonfirmasi.
Kirim `confirmed_total` dalam Rupiah termasuk ongkir saat membuat pesanan
lunas, mencatat pelunasan, menambah barang setelah ada pembayaran (total
akhir), atau membatalkan pesanan yang dananya harus direfund. Rincian
penerima dikirim sebagai `payments` (`account_id`, `amount`, `reference`
opsional untuk pembayaran dan wajib untuk refund eksplisit); totalnya harus
persis sisa tagihan atau nominal refund. Tunai tanpa rincian masuk kas
tunai, transfer tanpa rekening ditolak. Setelah HTTP 409, muat ulang dan tinjau perubahan
sebelum mengirim permintaan baru. Jika respons hilang, ulangi isi dan kunci
yang sama untuk mengambil hasil transaksi tanpa mencatatnya dua kali.

## Runbook upgrade dan rollback

Target pada revisi ini adalah skema **022**. Periksa versi sumber pada
salinan snapshot dengan `PRAGMA user_version` sebelum menentukan jalur
migrasi. Binary lama menolak database berskema lebih baru, sehingga
**rollback tidak boleh mengganti binary saja**.

1. Hentikan penulisan ke aplikasi sebelum upgrade.
2. Buat snapshot pra-upgrade memakai `gostock backup <file>` dan pastikan
   `gostock verify-backup <file>` lulus (mencakup pemeriksaan skema, integritas
   SQLite, foreign key, dan rekonsiliasi logis pembayaran/settlement/kredit/Buku Kas).
3. Simpan pasangan binary, `frontend/dist`, pepper, dan kunci VAPID versi lama
   bersama snapshot pra-upgrade di direktori bersih terpisah.
4. Uji pemulihan (restore) dan migrasi dari versi sumber ke 022 di salinan terisolasi terlebih
   dahulu; jangan menguji langsung di database production.
5. Setelah upgrade selesai, jalankan `gostock backup` dan `verify-backup` baru,
   lalu verifikasi health, login, daftar pesanan, Sinergi, dan Buku Kas.
6. Bila rollback diperlukan **sebelum** ada transaksi baru pasca-upgrade:
   hentikan layanan, pulihkan snapshot pra-upgrade beserta pasangan binary dan
   `frontend/dist` lama di direktori bersih.
7. Bila sudah ada transaksi baru pasca-upgrade: **jangan timpa database** tanpa
   rekonsiliasi manual atas seluruh pesanan, pembayaran, refund, setoran, dan
   catatan kas yang terjadi setelah waktu snapshot.

## Toko libur di Rekap Harian (skema 021)

Tanggal yang ditandai "Toko libur" tidak dikunci sendiri. Barang dan kasnya masuk
ke rekap hari buka berikutnya, dan pesan WA menyebut tanggal libur yang ikut.
Tanggal transaksi di Buku Kas tidak berubah. Penandaan hanya untuk hari ini atau
sebelumnya, dan ditolak bila tanggal itu atau sesudahnya sudah dikunci. Migrasi
021 hanya menambah tabel `report_closed_days`; rollback memakai snapshot 020
beserta binary dan frontend lamanya.

## Refund dibagi ke beberapa akun (skema 020)

Satu refund boleh dibagi ke beberapa akun dengan nomor referensi yang sama.
Referensi yang sudah tercatat sebelumnya untuk pesanan dan jenis yang sama tetap
ditolak. Migrasi 020 hanya mengganti indeks unik; tidak ada baris yang berubah.
Binary 019 menolak skema 020, jadi rollback wajib memakai snapshot 019 beserta
binary dan frontend lamanya.

## Refund kompensasi (skema 019)

Refund sebagian pada pesanan yang sudah lunas dan diserahkan wajib menyertakan
`refund_kind`:

- `compensation`: barang tetap di pelanggan. Tagihan tetap lunas, setoran toko
  dan jumlah Rekap Harian tidak berubah, dan uangnya tetap keluar di Buku Kas.
- `correction`: sisa tagihan dibuka lagi dan setoran menunggu sampai lunas.

Tanpa pilihan, server menolak dengan 409. Refund penuh, retur, dan pembatalan
memakai aturan lama. Migrasi 019 menambah `orders.compensation_amount` dan tidak
mengklasifikasi ulang refund lama. Upgrade dari 018 mengikuti runbook di atas:
binary 018 menolak skema 019, jadi rollback wajib memakai snapshot 018 beserta
binary dan frontend pasangannya. Perbarui juga binary verifikasi cadangan
di luar perangkat karena verifier lama menolak skema yang lebih baru.

## Build binary

Dari root, pilih perintah sesuai target. Jalankan binary bersama hasil build
`frontend/dist` dari revisi yang sama. Halaman cadangan memakai `web/index.html`.
Migrasi SQL sudah tertanam dalam binary.

```sh
go build -o gostock ./cmd/gostock
CGO_ENABLED=0 GOOS=android GOARCH=arm64 go build -o out/android/gostock ./cmd/gostock
```

## Struktur proyek

- `cmd/gostock/` memuat konfigurasi, menjalankan CLI dan mengelola siklus server.
- `internal/server/` merangkai rute Gin, aset statis dan tes integrasi HTTP.
- `internal/auth/` mengelola PIN, sesi dan akses privat.
- `internal/inventory/` menangani katalog, foto, varian, stok dan histori.
- `internal/orders/`, `customers/` dan `dashboard/` menangani pesanan, pelanggan dan ringkasan toko.
- `internal/httpapi/` memuat aturan parsing, respons dan fingerprint request.
- `internal/database/` mengelola SQLite, transaksi, bukti idempotensi dan SQL tersemat di `migrations/`.
- `internal/backup/` membuat dan memverifikasi snapshot. `internal/privatefile/` menerbitkan berkas tanpa menimpa tujuan.
- `internal/payments/` mengelola master rekening/kas penerima pembayaran.
- `internal/notifications/` mengelola langganan Web Push, outbox, worker pengiriman, dan kunci VAPID.
- `frontend/`: aplikasi web React + TypeScript
- `seeds/`: data awal katalog

## Lisensi

Proyek pribadi untuk operasional toko. Tidak untuk didistribusikan.


### Regression browser operasional

Quality CI menjalankan `frontend/e2e/operational-integrity.mjs` pada database baru sintetis di loopback (PIN fixture, bukan PIN production). Harness menguji baseline koreksi stok setelah refetch, input kosong, lintas tab serta retry setelah commit/respons hilang, migrasi antrean IndexedDB lama, batch WhatsApp saat stok berubah, dan navigasi dengan user-agent iPhone. Native iPhone swipe, push, dan WhatsApp share sheet tetap perlu pengujian fisik.

Cocokkan Stok menyimpan draft foto per item di IndexedDB versi 2; upgrade mempertahankan foto, status, dan pending key lokal. Tidak ada migrasi SQLite baru. Apabila frontend di-rollback ke versi sebelum upgrade, versi lama tidak bisa membuka store v2; pertahankan draft (jangan hapus data situs) dan kembali ke frontend baru untuk menyelesaikan recovery.

Untuk daftar foto WA lengkap per model, selesaikan pencocokan semua foto, pilih satu model yang daftar fotonya memang lengkap, tinjau motif yang tidak muncul, lalu konfirmasi. Semua ukuran dari motif yang cocok tetap utuh. Pada motif tidak muncul, koreksi menurunkan fisik ke jumlah Keep saat preview (ready menjadi 0), bukan membatalkan pesanan. Guard fisik, ukuran dan Keep diperiksa atomik di server; bila salah satu berubah, seluruh koreksi ditolak. Sesi menyimpan pending key per model dan menandai model yang sudah berhasil, sehingga retry tidak mengurangi dua kali. Model lain tidak disentuh. Backend dan frontend versi ini perlu dirilis sebagai satu paket; schema SQLite tetap sama.
