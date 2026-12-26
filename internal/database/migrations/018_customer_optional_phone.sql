-- Jadikan nomor WhatsApp pelanggan opsional: izinkan beberapa pelanggan
-- tanpa nomor (phone = ''), sambil tetap menjaga keunikan nomor yang diisi.
-- Seluruh ID, data, dan relasi orders.customer_id existing dipertahankan.
CREATE TABLE customers_new (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
) STRICT;

INSERT INTO customers_new (id, name, phone, address, notes)
SELECT id, name, phone, address, notes FROM customers;

DROP TABLE customers;
ALTER TABLE customers_new RENAME TO customers;

CREATE INDEX idx_customers_name ON customers (name COLLATE NOCASE, id);
CREATE UNIQUE INDEX idx_customers_phone ON customers (phone) WHERE phone <> '';
