import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  groupSynergyPickupByStore, isItemPrepared, isNewItem, ownStockPreparationOrders,
  preparedPcs, splitPreparedItems, unpreparedPcs,
} from "./src/components/orders/order-preparation.ts";
import type { SynergyItem } from "./src/api/synergy.ts";

const item = (quantity: number, prepared_quantity: number, created_at = 100) =>
  ({ quantity, prepared_quantity, created_at });

test("barang siap hanya bila prepared_quantity penuh", () => {
  assert.equal(isItemPrepared(item(2, 2)), true);
  assert.equal(isItemPrepared(item(2, 1)), false);
  assert.equal(isItemPrepared(item(2, 0)), false);
});

test("label Baru hanya untuk barang tambahan yang belum disiapkan", () => {
  assert.equal(isNewItem(item(3, 0, 200), 100), true);
  assert.equal(isNewItem(item(3, 0, 100), 100), false);
  assert.equal(isNewItem(item(3, 3, 200), 100), false);
});

test("ringkasan pcs dan pemisahan barang siap", () => {
  const items = [item(2, 2), item(3, 0, 200), item(1, 0)];
  assert.equal(unpreparedPcs(items), 4);
  assert.equal(preparedPcs(items), 2);
  const { pending, done } = splitPreparedItems(items);
  assert.deepEqual(done.map((entry) => entry.quantity), [2]);
  assert.deepEqual(pending.map((entry) => entry.quantity), [3, 1]);
});

test("daftar Siapkan barang stok sendiri mengeluarkan pesanan khusus Sinergi", () => {
  const rows = [
    { id: 1, items: [item(2, 0)] },
    { id: 2, items: [] }, // Sinergi saja
    { id: 3, items: [item(1, 1)] }, // Stok sendiri sudah siap (bisa campuran menunggu Sinergi)
  ];
  assert.deepEqual(ownStockPreparationOrders(rows, false).map((r) => r.id), [1, 3]);
  assert.deepEqual(ownStockPreparationOrders(rows, true).map((r) => r.id), [1]);
});

test("daftar ambil Toko Sinergi dikelompokkan per store_id dan diurutkan rapi", () => {
  const make = (id: number, store_id: number, store_name: string, quantity: number): SynergyItem => ({
    id, order_id: 10 + id, store_id, store_name, item_name: `Item ${id}`, quantity,
    fulfillment_status: "keep", physical_status: "at_store", payment_status: "unpaid", settlement_status: "unsettled",
    created_at: 1, updated_at: 1,
  });
  const groups = groupSynergyPickupByStore(
    [make(1, 2, "Javaz", 2), make(2, 1, "DCHIC", 1), make(3, 2, "Javaz lama", 3)],
    new Map([[1, "DCHIC"], [2, "Javaz / Belva"]]),
  );
  assert.deepEqual(
    groups.map((g) => ({ storeId: g.storeId, storeName: g.storeName, count: g.items.length, totalPcs: g.totalPcs })),
    [
      { storeId: 1, storeName: "DCHIC", count: 1, totalPcs: 1 },
      { storeId: 2, storeName: "Javaz / Belva", count: 2, totalPcs: 5 },
    ],
  );
});

test("layar Siapkan barang memisahkan tab Stok sendiri dan Toko Sinergi dengan disclosure group", () => {
  const src = readFileSync(new URL("./src/components/orders/preparation-screen.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("Stok sendiri"));
  assert.ok(src.includes("Toko Sinergi"));
  assert.ok(src.includes("ownStockPreparationOrders("));
  assert.ok(src.includes("groupSynergyPickupByStore("));
  assert.ok(src.includes("aria-expanded={open}"));
});
