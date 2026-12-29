-- Batas awal disimpan terpisah agar Pending dihitung dari cutoff awal,
-- bukan dari batas yang sudah berubah. Pesanan lama memakai batas yang
-- sudah tercatat apa adanya, tidak dihitung ulang.
ALTER TABLE orders ADD COLUMN keep_initial_until INTEGER NOT NULL DEFAULT 0
    CHECK (keep_initial_until >= 0);
UPDATE orders SET keep_initial_until = keep_until;
ALTER TABLE orders ADD COLUMN keep_extended_at INTEGER;
ALTER TABLE orders ADD COLUMN keep_extension_count INTEGER NOT NULL DEFAULT 0
    CHECK (keep_extension_count BETWEEN 0 AND 1);
CREATE INDEX idx_orders_created ON orders(created_at DESC, id DESC);
