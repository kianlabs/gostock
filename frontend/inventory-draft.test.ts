import assert from "node:assert/strict";
import test from "node:test";
import {
  applySizes, hasRemovedInput, readMotifDraft, toggleSize, type MotifDraft,
} from "./src/components/inventory/motif-draft.ts";

const row: MotifDraft = {
  id: 1, name: "", customSizes: false,
  variants: [{ size: "Jumbo", stock: "1", price: "" }],
};

test("a single counted piece inherits the model price unless explicitly overridden", () => {
  const saved = readMotifDraft(row, null);
  assert.equal(saved.error, undefined);
  assert.deepEqual(saved.variants, [{ size: "Jumbo", stock: 1, price: null }]);
  const sizes = [...row.variants, { size: "M", stock: "0", price: "72.000" }];
  const batch = readMotifDraft({ ...row, variants: sizes }, 83000);
  assert.equal(batch.error, undefined);
  assert.deepEqual(batch.variants.map((v) => v.price), [83000, 72000]);
  assert.equal(batch.stock, 1);
});

test("missing counts and all-zero inventory cannot enter the catalog", () => {
  const variants = applySizes(row.variants, ["Jumbo", "M"]);
  assert.match(readMotifDraft({ ...row, variants }, null).error ?? "", /Isi stok fisik M/);
  variants[0] = { ...variants[0], stock: "0" };
  variants[1].stock = "0";
  assert.match(readMotifDraft({ ...row, variants }, null).error ?? "", /minimal 1 pcs/);
});

test("All Size is exclusive and dropping a counted size requires a warning", () => {
  const selected = toggleSize(["Jumbo"], "All Size");
  assert.deepEqual(selected, ["All Size"]);
  assert.equal(hasRemovedInput(row, selected), true);
  assert.equal(hasRemovedInput(row, ["jumbo", "S"]), false);
  assert.deepEqual(toggleSize(selected, "XL"), ["XL"]);
});

test("explicit zero selling price is rejected, empty inherits model price", () => {
  const zero: MotifDraft = {
    id: 2, name: "", customSizes: false,
    variants: [{ size: "M", stock: "1", price: "0" }],
  };
  assert.match(readMotifDraft(zero, 71000).error ?? "", /lebih dari Rp0/);
  const inherited: MotifDraft = {
    id: 3, name: "", customSizes: false,
    variants: [{ size: "M", stock: "1", price: "" }],
  };
  assert.equal(readMotifDraft(inherited, null).error, undefined);
  assert.equal(readMotifDraft(inherited, 0).error !== undefined, true);
});
