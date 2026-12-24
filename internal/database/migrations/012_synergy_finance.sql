-- Sinergi toko: master hanya nama, arsip bukan hapus agar histori utuh.
CREATE TABLE partner_stores (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    archived_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX idx_partner_stores_name ON partner_stores(lower(name));

-- Status empat dimensi terpisah: pemenuhan, fisik, setoran di sini;
-- pembayaran turunan ledger pesanan, tidak diduplikasi per barang.
-- Harga share dan potongan boleh kosong dulu; snapshot tidak dihitung
-- ulang dari master mana pun.
CREATE TABLE synergy_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    store_id INTEGER NOT NULL REFERENCES partner_stores(id),
    store_name TEXT NOT NULL,
    item_name TEXT NOT NULL,
    variant_label TEXT NOT NULL DEFAULT '',
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    share_price INTEGER CHECK (share_price IS NULL OR share_price > 0),
    deduction_per_pcs INTEGER CHECK (deduction_per_pcs IS NULL OR deduction_per_pcs >= 0),
    fulfillment_status TEXT NOT NULL DEFAULT 'keep'
        CHECK (fulfillment_status IN ('keep','reserved','picked_up','delivered','cancelled','return_pending','returned')),
    physical_status TEXT NOT NULL DEFAULT 'at_store'
        CHECK (physical_status IN ('at_store','set_aside','picked_up','with_customer','awaiting_return_pickup','picked_up_for_return','returned_to_store')),
    settlement_status TEXT NOT NULL DEFAULT 'unsettled'
        CHECK (settlement_status IN ('unsettled','settled','credit','cash_refunded')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    picked_at INTEGER,
    delivered_at INTEGER,
    cancelled_at INTEGER,
    returned_at INTEGER,
    CHECK (share_price IS NULL OR deduction_per_pcs IS NULL OR deduction_per_pcs <= share_price)
) STRICT;
CREATE INDEX idx_synergy_items_order ON synergy_items(order_id, id);
CREATE INDEX idx_synergy_items_store ON synergy_items(store_id, fulfillment_status, settlement_status, id);

CREATE TABLE synergy_events (
    id INTEGER PRIMARY KEY,
    synergy_item_id INTEGER NOT NULL REFERENCES synergy_items(id),
    kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_synergy_events_item ON synergy_events(synergy_item_id, id);

-- Settlement sekali bayar penuh barang eligible saat konfirmasi.
CREATE TABLE settlements (
    id INTEGER PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES partner_stores(id),
    store_name TEXT NOT NULL,
    gross_share INTEGER NOT NULL CHECK (gross_share >= 0),
    total_deduction INTEGER NOT NULL CHECK (total_deduction >= 0),
    total_due INTEGER NOT NULL CHECK (total_due >= 0),
    credit_applied INTEGER NOT NULL DEFAULT 0 CHECK (credit_applied >= 0),
    cash_paid INTEGER NOT NULL DEFAULT 0 CHECK (cash_paid >= 0),
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    CHECK (gross_share - total_deduction = total_due),
    CHECK (credit_applied + cash_paid = total_due)
) STRICT;
CREATE INDEX idx_settlements_store ON settlements(store_id, id DESC);

-- Snapshot per barang; unik mencegah barang disetor dua kali.
CREATE TABLE settlement_items (
    id INTEGER PRIMARY KEY,
    settlement_id INTEGER NOT NULL REFERENCES settlements(id),
    synergy_item_id INTEGER NOT NULL UNIQUE REFERENCES synergy_items(id),
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    share_price INTEGER NOT NULL CHECK (share_price > 0),
    deduction_per_pcs INTEGER NOT NULL CHECK (deduction_per_pcs >= 0),
    share_total INTEGER NOT NULL CHECK (share_total >= 0),
    deduction_total INTEGER NOT NULL CHECK (deduction_total >= 0),
    due_amount INTEGER NOT NULL CHECK (due_amount >= 0)
) STRICT;
CREATE INDEX idx_settlement_items_settlement ON settlement_items(settlement_id, id);

CREATE TABLE settlement_payments (
    id INTEGER PRIMARY KEY,
    settlement_id INTEGER NOT NULL REFERENCES settlements(id),
    account_id INTEGER NOT NULL REFERENCES payment_accounts(id),
    account_label TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('cash','transfer')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_settlement_payments_settlement ON settlement_payments(settlement_id, id);

-- Kredit retur bukan uang kas; sisa tidak boleh negatif atau dipakai dobel.
CREATE TABLE store_credits (
    id INTEGER PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES partner_stores(id),
    synergy_item_id INTEGER NOT NULL UNIQUE REFERENCES synergy_items(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    remaining INTEGER NOT NULL CHECK (remaining >= 0 AND remaining <= amount),
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_store_credits_store ON store_credits(store_id, remaining, id);

CREATE TABLE credit_allocations (
    id INTEGER PRIMARY KEY,
    credit_id INTEGER NOT NULL REFERENCES store_credits(id),
    settlement_id INTEGER NOT NULL REFERENCES settlements(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_at INTEGER NOT NULL,
    UNIQUE (credit_id, settlement_id)
) STRICT;

-- Buku kas sederhana: satu baris per sumber unik, koreksi baris pembalik.
CREATE TABLE finance_entries (
    id INTEGER PRIMARY KEY,
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    category TEXT NOT NULL CHECK (category IN (
        'customer_payment','customer_refund','settlement','store_refund',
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
    correction_of INTEGER REFERENCES finance_entries(id),
    is_historical INTEGER NOT NULL DEFAULT 0 CHECK (is_historical IN (0,1)),
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_finance_occurred ON finance_entries(occurred_at DESC, id DESC);
CREATE INDEX idx_finance_account ON finance_entries(account_id, occurred_at DESC);
CREATE UNIQUE INDEX idx_finance_correction_of ON finance_entries(correction_of)
    WHERE correction_of IS NOT NULL;

-- Histori pembayaran lama dipertahankan apa adanya, termasuk rekening
-- tidak diketahui; tidak ada histori yang dikarang.
INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,
    occurred_at,note,source_kind,source_id,source_key,is_historical,created_at)
SELECT CASE WHEN kind='payment' THEN 'in' ELSE 'out' END,
    CASE WHEN kind='payment' THEN 'customer_payment' ELSE 'customer_refund' END,
    amount,account_id,account_label,method,created_at,reason,
    'order_payment',id,'order_payment:' || id,is_historical,created_at
FROM order_payments;
