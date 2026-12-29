-- Tambah kategori manual uang masuk 'mama_order_payment' (Pembayaran pesanan Mamah)
-- pada finance_entries tanpa mengubah histori, ID, atau koreksi existing.
CREATE TABLE finance_entries_new (
    id INTEGER PRIMARY KEY,
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    category TEXT NOT NULL CHECK (category IN (
        'customer_payment','customer_refund','settlement','store_refund',
        'mama_order_payment',
        'salary','opp_plastic','tape','packing','other_operational','correction')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    account_id INTEGER NOT NULL REFERENCES payment_accounts(id),
    account_label TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('cash','transfer','unknown')),
    occurred_at INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source_kind TEXT NOT NULL,
    source_id INTEGER NOT NULL DEFAULT 0,
    source_key TEXT NOT NULL UNIQUE,
    correction_of INTEGER REFERENCES finance_entries_new(id),
    is_historical INTEGER NOT NULL DEFAULT 0 CHECK (is_historical IN (0,1)),
    created_at INTEGER NOT NULL
) STRICT;

INSERT INTO finance_entries_new(id,direction,category,amount,account_id,account_label,method,
    occurred_at,note,source_kind,source_id,source_key,correction_of,is_historical,created_at)
SELECT id,direction,category,amount,account_id,account_label,method,
    occurred_at,note,source_kind,source_id,source_key,correction_of,is_historical,created_at
FROM finance_entries
ORDER BY CASE WHEN correction_of IS NULL THEN 0 ELSE 1 END, id;

-- Lepas self-FK pada tabel lama setelah seluruh baris tersalin agar DROP TABLE aman saat foreign_keys=ON.
UPDATE finance_entries SET correction_of = NULL;
DROP TABLE finance_entries;
ALTER TABLE finance_entries_new RENAME TO finance_entries;

CREATE INDEX idx_finance_occurred ON finance_entries(occurred_at DESC, id DESC);
CREATE INDEX idx_finance_account ON finance_entries(account_id, occurred_at DESC);
CREATE UNIQUE INDEX idx_finance_correction_of ON finance_entries(correction_of)
    WHERE correction_of IS NOT NULL;
