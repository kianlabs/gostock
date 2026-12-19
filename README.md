# GoStock

GoStock adalah aplikasi manajemen stok dan pesanan untuk toko pakaian.
Aplikasi ini dipakai untuk mencatat katalog produk, stok per motif dan
ukuran, data pelanggan, serta pesanan dengan reservasi stok yang aman
dari penjualan berlebih (oversell).

## Fitur

- Katalog produk dengan motif, varian ukuran, dan foto produk
- Manajemen stok: restock, koreksi stok, dan riwayat pergerakan stok
- Data pelanggan dengan nomor WhatsApp
- Pesanan dengan reservasi stok atomik: stok yang sudah dipesan
  pelanggan tidak bisa terjual dua kali
- Dashboard ringkasan toko dan daftar pesanan yang perlu disiapkan
- Login admin dengan PIN 6 digit, sesi aman, dan perlindungan
  brute-force (percobaan PIN salah berulang akan dikunci sementara)
- Backup dan verifikasi backup database dari command line

## Teknologi

- Backend: Go, Gin
- Database: SQLite (mode WAL)
- Frontend: React, TypeScript, Vite, Tailwind CSS

Backend dan frontend berjalan sebagai satu aplikasi: server Go
menyajikan API sekaligus file frontend hasil build.

## Menjalankan secara lokal

Prasyarat: Go 1.27+ dan Node.js.

Build frontend:

```sh
cd frontend
npm install
npm run build
cd ..
```

Jalankan server:

```sh
go run .
```

Secara bawaan server berjalan di `127.0.0.1:8080`. Buka alamat
tersebut di browser, lalu buat PIN admin pertama kali dari terminal dengan input tersembunyi melalui `stdin` (dua baris: PIN dan konfirmasi PIN, tidak direkam ke histori shell):

```sh
read -r -s -p "PIN baru (6 digit): " p1; echo
read -r -s -p "Konfirmasi PIN: " p2; echo
printf '%s\n%s\n' "$p1" "$p2" | go run . pin init
unset p1 p2
```

Untuk pemulihan apabila PIN terlupa atau `admin-pin.pepper` hilang, ganti `pin init` dengan `pin reset`. Pastikan tidak ada terminal lain yang mencatat variabel shell tersebut, dan simpan cadangan `admin-pin.pepper` secara **terenkripsi dan terpisah** dari backup database SQLite.

## Konfigurasi

Konfigurasi dibaca dari environment variable:

| Variable | Keterangan |
| --- | --- |
| `GOSTOCK_ADDR` | Alamat listen server, bawaan `127.0.0.1:8080` |
| `GOSTOCK_DATA_DIR` | Folder data (database SQLite dan berkas PIN) |
| `GOSTOCK_FRONTEND_DIR` | Folder hasil build frontend |
| `GOSTOCK_SECURE_COOKIES` | Isi `1` bila diakses lewat HTTPS |
| `GOSTOCK_TLS_CERT_FILE` | Berkas sertifikat TLS (opsional) |
| `GOSTOCK_TLS_KEY_FILE` | Berkas kunci TLS (opsional) |

## Backup

```sh
# Membuat snapshot backup database yang konsisten
go run . backup <file-tujuan.db>

# Memverifikasi file backup
go run . verify-backup <file-backup.db>
```

## Struktur proyek

- `*.go` di root: backend (API, database, autentikasi, pesanan, stok)
- `migrations/`: skema database SQLite
- `frontend/`: aplikasi web React + TypeScript
- `seeds/`: data awal katalog

## Lisensi

Proyek pribadi untuk operasional toko. Tidak untuk didistribusikan.
