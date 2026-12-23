import assert from "node:assert/strict";
import test from "node:test";
import { activeTabFromHash } from "./src/lib/navigation.ts";

test("tab aktif mengikuti hash", () => {
  assert.equal(activeTabFromHash("#/beranda"), "home");
  assert.equal(activeTabFromHash("#/pesanan/12"), "orders");
  assert.equal(activeTabFromHash("#/siapkan"), "orders");
  assert.equal(activeTabFromHash("#/pelanggan/3/edit"), "customers");
  assert.equal(activeTabFromHash("#/stok/1/motif/2"), "stok");
  assert.equal(activeTabFromHash(""), "stok");
});
