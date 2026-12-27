-- Batas Keep mengikuti jadwal (keputusan owner 27 Desember 2026): pesanan aktif
-- untuk hari lain jatuh tempo pukul 15.00 WIB di hari jadwalnya, bukan di hari
-- pencatatan. Batas hanya bisa mundur; stok dan pembayaran tidak berubah.
UPDATE orders
SET keep_initial_until = CAST(strftime('%s', date(fulfillment_at, 'unixepoch', '+7 hours') || ' 15:00:00', '-7 hours') AS INTEGER),
    -- Pesanan yang sudah Pending tetap mendapat satu hari dari batas awal.
    keep_until = CAST(strftime('%s', date(fulfillment_at, 'unixepoch', '+7 hours') || ' 15:00:00', '-7 hours') AS INTEGER)
        + keep_extension_count * 86400
WHERE status IN ('keep', 'prepared')
  AND fulfillment_at > 0
  AND CAST(strftime('%s', date(fulfillment_at, 'unixepoch', '+7 hours') || ' 15:00:00', '-7 hours') AS INTEGER) > keep_initial_until;
