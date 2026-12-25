import assert from "node:assert/strict";
import test from "node:test";
import { activeTabFromHash } from "./src/lib/navigation.ts";

test("tab aktif mengikuti hash", () => {
  assert.equal(activeTabFromHash("#/beranda"), "home");
  assert.equal(activeTabFromHash("#/pesanan/12"), "orders");
  assert.equal(activeTabFromHash("#/menu"), "menu");
  assert.equal(activeTabFromHash("#/siapkan"), "menu");
  assert.equal(activeTabFromHash("#/sinergi"), "menu");
  assert.equal(activeTabFromHash("#/kas"), "menu");
  assert.equal(activeTabFromHash("#/bagikan"), "menu");
  assert.equal(activeTabFromHash("#/pelanggan/3/edit"), "menu");
  assert.equal(activeTabFromHash("#/stok/1/motif/2"), "stok");
  assert.equal(activeTabFromHash(""), "stok");
});
