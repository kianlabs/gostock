-- Siap per barang: barang lama yang sudah disiapkan tetap siap saat ada
-- barang tambahan. created_at membedakan barang tambahan (label Baru).
ALTER TABLE order_items ADD COLUMN prepared_quantity INTEGER NOT NULL DEFAULT 0
    CHECK (prepared_quantity >= 0 AND prepared_quantity <= quantity);
ALTER TABLE order_items ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;

-- Pesanan yang sudah siap/selesai dianggap semua barangnya sudah disiapkan;
-- keep dan batal mulai dari nol. Barang lama dianggap ada sejak pesanan dibuat.
UPDATE order_items SET
    created_at = (SELECT o.created_at FROM orders o WHERE o.id = order_items.order_id),
    prepared_quantity = CASE
        WHEN EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id
            AND o.status IN ('prepared', 'completed')) THEN quantity
        ELSE 0
    END;
