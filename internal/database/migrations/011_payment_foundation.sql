-- Master penerima pembayaran tanpa nomor rekening dan tanpa saldo.
-- Rekening Mamah ditambahkan manual karena detail banknya belum diketahui.
CREATE TABLE payment_accounts (
    id INTEGER PRIMARY KEY,
    label TEXT NOT NULL,
    bank_name TEXT NOT NULL DEFAULT '',
    holder_name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('cash','bank','unknown')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX idx_payment_accounts_label ON payment_accounts(lower(label));

INSERT INTO payment_accounts(id,label,bank_name,holder_name,kind,active,is_system) VALUES
    (1,'Kas tunai','','','cash',1,1),
    (2,'BRI · Dendy Tri Hartanto','BRI','Dendy Tri Hartanto','bank',1,0),
    (3,'Mandiri · Dendy Tri Hartanto','Mandiri','Dendy Tri Hartanto','bank',1,0),
    (4,'BCA · Dendy Tri Hartanto','BCA','Dendy Tri Hartanto','bank',1,0),
    (5,'Rekening tidak diketahui','','','unknown',0,1);

-- Ledger append-only: koreksi selalu baris baru, baris lama tidak diubah.
CREATE TABLE order_payments (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    kind TEXT NOT NULL CHECK (kind IN ('payment','refund')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    account_id INTEGER NOT NULL REFERENCES payment_accounts(id),
    account_label TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('cash','transfer','unknown')),
    reason TEXT NOT NULL DEFAULT '',
    reference TEXT NOT NULL DEFAULT '',
    is_historical INTEGER NOT NULL DEFAULT 0 CHECK (is_historical IN (0,1)),
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_order_payments_order ON order_payments(order_id, id);
CREATE UNIQUE INDEX idx_order_payments_reference
    ON order_payments(order_id, kind, reference) WHERE reference <> '';

-- Histori lama: tunai masuk kas, transfer tetap tidak diketahui penerimanya.
INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,is_historical,created_at)
SELECT id,'payment',subtotal+shipping_fee,
    CASE WHEN payment_method='cash' THEN 1 ELSE 5 END,
    CASE WHEN payment_method='cash' THEN 'Kas tunai' ELSE 'Rekening tidak diketahui' END,
    CASE WHEN payment_method='cash' THEN 'cash' ELSE 'unknown' END,
    'Histori sebelum pencatatan pembayaran','historis',1,updated_at
FROM orders
WHERE payment_status IN ('paid','refunded') AND subtotal+shipping_fee > 0;

INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,is_historical,created_at)
SELECT id,'refund',subtotal+shipping_fee,
    CASE WHEN payment_method='cash' THEN 1 ELSE 5 END,
    CASE WHEN payment_method='cash' THEN 'Kas tunai' ELSE 'Rekening tidak diketahui' END,
    CASE WHEN payment_method='cash' THEN 'cash' ELSE 'unknown' END,
    'Histori sebelum pencatatan pembayaran','historis-refund',1,updated_at
FROM orders
WHERE payment_status='refunded' AND subtotal+shipping_fee > 0;
