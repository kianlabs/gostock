import assert from "node:assert/strict";
import test from "node:test";
import { synergyTotals } from "./src/api/synergy.ts";
import { financeCategoryLabels, resolveManualOccurredAt, todayWibDate } from "./src/api/finance.ts";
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

test("waktu transaksi manual default jam aktual WIB saat simpan dan dapat diedit untuk transaksi lampau", () => {
  const now = new Date("2026-12-26T08:15:42Z"); // 15:15:42 WIB
  assert.equal(todayWibDate(now), "2026-12-26");
  // Default (useCurrentTime=true) memakai timestamp aktual saat simpan, bukan 12.00 WIB.
  const actual = resolveManualOccurredAt("2026-12-26", "12:00", true, now);
  assert.equal(actual, Math.floor(now.getTime() / 1000));
  assert.notEqual(actual, Math.floor(Date.parse("2026-12-26T12:00:00+07:00") / 1000));
  // Transaksi lampau dengan tanggal & jam WIB eksplisit.
  const edited = resolveManualOccurredAt("2026-12-25", "14:25", false, now);
  assert.equal(edited, Math.floor(Date.parse("2026-12-25T14:25:00+07:00") / 1000));
  assert.equal(resolveManualOccurredAt("bad", "14:25", false, now), undefined);
  assert.equal(resolveManualOccurredAt("2026-12-25", "99", false, now), undefined);
});
