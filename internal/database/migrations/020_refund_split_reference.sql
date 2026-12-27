-- P3-1: satu refund boleh dibagi ke beberapa akun dengan referensi yang sama.
-- Pencatatan ulang referensi lama tetap ditolak aplikasi per pesanan dan jenis;
-- indeks ini menjaga akun yang sama tidak tercatat dua kali. Data tidak berubah.
DROP INDEX idx_order_payments_reference;
CREATE UNIQUE INDEX idx_order_payments_reference
    ON order_payments(order_id, kind, reference, account_id) WHERE reference <> '';
