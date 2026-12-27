-- P2-2: bagian refund yang dinyatakan pengguna sebagai kompensasi (barang tetap
-- di pelanggan), sehingga tidak ditagih ulang dan tidak menahan setoran toko.
-- Uangnya tetap tercatat di order_payments dan buku kas.
-- Refund lama tidak diklasifikasi ulang: niatnya tidak dapat ditebak dari nominal.
ALTER TABLE orders ADD COLUMN compensation_amount INTEGER NOT NULL DEFAULT 0 CHECK (compensation_amount >= 0);
