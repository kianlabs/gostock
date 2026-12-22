-- Notifikasi Web Push: langganan per perangkat, outbox peristiwa pesanan, dan
-- status pengiriman per langganan. Kredensial langganan (endpoint + kunci)
-- hanya boleh dibaca server; berkas basis data dan cadangannya tetap 0600.
CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY,
    device_id TEXT NOT NULL UNIQUE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE notification_outbox (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'order_created',
            'order_items_added',
            'order_items_reduced',
            'order_cancelled',
            'payment_received'
        )
    ),
    -- Kosong bila perangkat sumber tidak diketahui/tidak valid. Nilai ini hanya
    -- dipakai untuk mengecualikan perangkat yang sama dari siaran; PIN bersama
    -- berarti nilai ini bukan bukti identitas (lihat komentar di paket
    -- notifications).
    source_device_id TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE notification_deliveries (
    id INTEGER PRIMARY KEY,
    outbox_id INTEGER NOT NULL REFERENCES notification_outbox(id) ON DELETE CASCADE,
    subscription_id INTEGER NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_retry_at INTEGER NOT NULL,
    sent_at INTEGER,
    last_status_code INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (outbox_id, subscription_id)
) STRICT;

CREATE INDEX idx_notification_deliveries_due
    ON notification_deliveries(status, next_retry_at, id);
CREATE INDEX idx_notification_outbox_created
    ON notification_outbox(created_at);
CREATE INDEX idx_notification_deliveries_subscription
    ON notification_deliveries(subscription_id);
