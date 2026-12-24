import assert from "node:assert/strict";
import test from "node:test";
import { isItemPrepared, isNewItem, preparedPcs, splitPreparedItems, unpreparedPcs } from "./src/components/orders/order-preparation.ts";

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
