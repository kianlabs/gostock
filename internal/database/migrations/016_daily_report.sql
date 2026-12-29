-- Rekap Harian: log keadaan barang yang dihitung (append-only), snapshot
-- rekap terkunci, dan pengaturan nomor WhatsApp. Aditif: tidak mengubah,
-- menghapus, atau mengisi ulang data existing (tanpa backfill histori).

-- Identitas barang untuk laporan. AUTOINCREMENT + tanpa DELETE menjamin
-- kunci tidak pernah dipakai ulang, berbeda dari rowid order_items yang bisa
-- dipakai ulang SQLite setelah baris terakhir dihapus.
CREATE TABLE report_item_keys (
    key INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL CHECK (source IN ('own','synergy')),
    created_at INTEGER NOT NULL
) STRICT;

ALTER TABLE order_items ADD COLUMN report_key INTEGER REFERENCES report_item_keys(key);
ALTER TABLE synergy_items ADD COLUMN report_key INTEGER REFERENCES report_item_keys(key);
-- Barang yang SUDAH eligible saat migrasi (lunas, dan untuk Sinergi sudah
-- diambil) ditandai legacy: tidak pernah dihitung, bahkan bila pesanannya
-- kemudian tidak lunas lalu lunas lagi. Hanya menandai keadaan nyata saat
-- migrasi; tidak mengarang waktu atau histori.
ALTER TABLE order_items ADD COLUMN report_legacy INTEGER NOT NULL DEFAULT 0 CHECK (report_legacy IN (0,1));
ALTER TABLE synergy_items ADD COLUMN report_legacy INTEGER NOT NULL DEFAULT 0 CHECK (report_legacy IN (0,1));
UPDATE order_items SET report_legacy=1 WHERE order_id IN (
    SELECT o.id FROM orders o
    WHERE o.status<>'cancelled' AND o.subtotal+o.shipping_fee>0
      AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
        - COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
        >= o.subtotal+o.shipping_fee);
UPDATE synergy_items SET report_legacy=1
WHERE picked_at IS NOT NULL AND share_price IS NOT NULL
  AND fulfillment_status IN ('picked_up','delivered','return_pending')
  AND order_id IN (
    SELECT o.id FROM orders o
    WHERE o.status<>'cancelled' AND o.subtotal+o.shipping_fee>0
      AND COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
        - COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
        >= o.subtotal+o.shipping_fee);

CREATE UNIQUE INDEX idx_order_items_report_key ON order_items(report_key) WHERE report_key IS NOT NULL;
CREATE UNIQUE INDEX idx_synergy_items_report_key ON synergy_items(report_key) WHERE report_key IS NOT NULL;
CREATE INDEX idx_order_items_uncounted ON order_items(order_id) WHERE report_key IS NULL AND report_legacy=0;
CREATE INDEX idx_synergy_items_uncounted ON synergy_items(order_id) WHERE report_key IS NULL AND report_legacy=0;

-- Satu baris per perubahan keadaan yang relevan bagi rekap: keadaan SESUDAH
-- perubahan. qty=0 berarti barang keluar dari hitungan. Bukan ledger uang.
CREATE TABLE report_item_events (
    id INTEGER PRIMARY KEY,
    item_key INTEGER NOT NULL REFERENCES report_item_keys(key),
    order_id INTEGER NOT NULL REFERENCES orders(id),
    source TEXT NOT NULL CHECK (source IN ('own','synergy')),
    item_id INTEGER NOT NULL,
    store_id INTEGER,
    store_name TEXT NOT NULL DEFAULT '',
    item_name TEXT NOT NULL DEFAULT '',
    qty INTEGER NOT NULL CHECK (qty >= 0),
    share_price INTEGER,
    deduction_per_pcs INTEGER,
    cause TEXT NOT NULL CHECK (cause IN ('eligible','qty','price','deduction','cancel','return','delete','reconcile')),
    note TEXT NOT NULL DEFAULT '',
    effective_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_report_events_key ON report_item_events(item_key, id);
CREATE INDEX idx_report_events_time ON report_item_events(effective_at, id);
CREATE INDEX idx_report_events_order ON report_item_events(order_id, id);

CREATE TRIGGER report_item_keys_no_update BEFORE UPDATE ON report_item_keys
BEGIN SELECT RAISE(ABORT, 'report_item_keys immutable'); END;
CREATE TRIGGER report_item_keys_no_delete BEFORE DELETE ON report_item_keys
BEGIN SELECT RAISE(ABORT, 'report_item_keys immutable'); END;
CREATE TRIGGER report_item_events_no_update BEFORE UPDATE ON report_item_events
BEGIN SELECT RAISE(ABORT, 'report_item_events append-only'); END;
CREATE TRIGGER report_item_events_no_delete BEFORE DELETE ON report_item_events
BEGIN SELECT RAISE(ABORT, 'report_item_events append-only'); END;
-- Barang Sinergi memang tidak pernah dihapus; trigger menjaga asumsi itu.
CREATE TRIGGER synergy_items_no_delete BEFORE DELETE ON synergy_items
BEGIN SELECT RAISE(ABORT, 'synergy_items tidak boleh dihapus'); END;

-- Rekap yang dikunci: teks persis yang dikirim. Immutable.
CREATE TABLE daily_reports (
    id INTEGER PRIMARY KEY,
    report_date TEXT NOT NULL UNIQUE,
    window_start INTEGER NOT NULL,
    window_end INTEGER NOT NULL,
    include_cash INTEGER NOT NULL CHECK (include_cash IN (0,1)),
    message_text TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    incomplete_count INTEGER NOT NULL DEFAULT 0,
    cash_in INTEGER NOT NULL,
    cash_out INTEGER NOT NULL,
    cash_entry_count INTEGER NOT NULL,
    cash_fingerprint TEXT NOT NULL,
    finalized_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER daily_reports_no_update BEFORE UPDATE ON daily_reports
BEGIN SELECT RAISE(ABORT, 'daily_reports immutable'); END;
CREATE TRIGGER daily_reports_no_delete BEFORE DELETE ON daily_reports
BEGIN SELECT RAISE(ABORT, 'daily_reports immutable'); END;

-- Pengaturan aplikasi sederhana (saat ini: nomor WhatsApp tujuan rekap).
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
