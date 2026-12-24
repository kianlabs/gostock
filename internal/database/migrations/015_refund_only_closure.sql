-- SELF04-FIN01: kandidat lama dapat meninggalkan parent aktif tanpa barang
-- meski seluruh dana sudah direfund. Tutup keadaan legacy tersebut, termasuk
-- database yang sudah menjalankan 014. Tidak menulis uang, stok, atau event baru.
UPDATE orders
SET status = 'cancelled',
    payment_status = CASE
        WHEN EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id=orders.id AND p.kind='refund')
            THEN 'refunded'
        ELSE 'unpaid'
    END,
    revision = revision + 1
WHERE status IN ('keep','prepared')
  AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=orders.id)
  AND NOT EXISTS (SELECT 1 FROM synergy_items s WHERE s.order_id=orders.id
      AND s.fulfillment_status NOT IN ('cancelled','returned'))
  AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=orders.id AND p.kind='payment'),0)
      = COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=orders.id AND p.kind='refund'),0);
