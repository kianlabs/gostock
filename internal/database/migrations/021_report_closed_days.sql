-- Hari toko libur (keputusan owner 27 Desember 2026): tanggal ini tidak dikunci
-- sendiri; barang dan kasnya masuk ke rekap tanggal buka berikutnya.
-- Tanggal transaksi di Buku Kas tidak berubah.
CREATE TABLE report_closed_days (
    report_date TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
