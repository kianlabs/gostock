-- D03: Migrasi maju batas Keep lama ke cutoff harian 15.00 WIB berdasarkan
-- tanggal pencatatan, tanpa perpanjangan otomatis dan tanpa histori fiktif.
-- Hanya berlaku untuk pesanan aktif yang belum pernah memakai Pending; batas
-- lama yang sudah lebih pendek daripada cutoff tidak pernah diperpanjang.
UPDATE orders
SET keep_until = MIN(
        keep_until,
        CAST(strftime('%s',
            CASE
                WHEN CAST(strftime('%H', created_at, 'unixepoch', '+7 hours') AS INTEGER) >= 15
                    THEN date(created_at, 'unixepoch', '+7 hours', '+1 day')
                ELSE date(created_at, 'unixepoch', '+7 hours')
            END || ' 15:00:00',
            '-7 hours') AS INTEGER)
    ),
    keep_initial_until = MIN(
        keep_initial_until,
        CAST(strftime('%s',
            CASE
                WHEN CAST(strftime('%H', created_at, 'unixepoch', '+7 hours') AS INTEGER) >= 15
                    THEN date(created_at, 'unixepoch', '+7 hours', '+1 day')
                ELSE date(created_at, 'unixepoch', '+7 hours')
            END || ' 15:00:00',
            '-7 hours') AS INTEGER)
    )
WHERE status IN ('keep', 'prepared')
  AND keep_extension_count = 0
  AND created_at > 0;

-- D04: Pesanan selesai yang sudah direfund penuh tetap berstatus completed
-- dengan payment_status refunded dan sisa tagihan nol.
UPDATE orders
SET payment_status = 'refunded'
WHERE status = 'completed'
  AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id = orders.id AND p.kind = 'refund'), 0) > 0
  AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id = orders.id AND p.kind = 'payment'), 0)
    - COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id = orders.id AND p.kind = 'refund'), 0) = 0;
