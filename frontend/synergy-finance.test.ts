import assert from "node:assert/strict";
import test from "node:test";
import { synergyTotals } from "./src/api/synergy.ts";
import { financeCategoryLabels } from "./src/api/finance.ts";
import { activeTabFromHash } from "./src/lib/navigation.ts";

test("total Sinergi: share untuk pelanggan, share-potongan untuk setoran", () => {
  const totals = synergyTotals([
    { store_id: 1, item_name: "A", quantity: 1, share_price: 100000, deduction_per_pcs: 10000 },
    { store_id: 2, item_name: "B", quantity: 1, share_price: 85000, deduction_per_pcs: 10000 },
  ]);
  assert.equal(totals.subtotal, 185000);
  assert.equal(totals.settlementDue, 165000);
  assert.equal(totals.unknownPrice, false);
});

test("harga atau potongan kosong membuat total belum final", () => {
  const totals = synergyTotals([
    { store_id: 1, item_name: "A", quantity: 2, deduction_per_pcs: 10000 },
  ]);
  assert.equal(totals.unknownPrice, true);
  assert.equal(totals.unknownDeduction, true);
  assert.equal(totals.subtotal, 0);
});

test("contoh setoran 260 ribu potongan 35 ribu menjadi 225 ribu", () => {
  const totals = synergyTotals([
    { store_id: 1, item_name: "Set", quantity: 2, share_price: 130000, deduction_per_pcs: 17500 },
  ]);
  assert.equal(totals.subtotal, 260000);
  assert.equal(totals.settlementDue, 225000);
});

test("kategori buku kas manual lengkap dan tab Sinergi/Kas aktif", () => {
  for (const label of ["Pembayaran pesanan Mamah", "Ambil gaji", "Plastik OPP", "Lakban", "Perlengkapan packing", "Operasional lainnya"]) {
    assert.ok(Object.values(financeCategoryLabels).includes(label), label);
  }
  assert.equal(activeTabFromHash("#/sinergi"), "menu");
  assert.equal(activeTabFromHash("#/kas"), "menu");
});
