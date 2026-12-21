import assert from "node:assert/strict";
import test from "node:test";

const { evaluateOrderQuantity } = await import("./src/components/orders/order-quantity.ts");

test("exceeding ready stock preserves last valid quantity instead of resetting to 0", () => {
  const res = evaluateOrderQuantity("99", 3, 5, "Ukuran M");
  assert.equal(res.accepted, false);
  assert.equal(res.nextQuantity, 3);
  assert.match(res.limitMessage ?? "", /maksimal 5 pcs/);
});

test("clearing input keeps last valid numeric quantity while allowing mid-edit empty string", () => {
  const cleared = evaluateOrderQuantity("", 3, 5, "Ukuran M");
  assert.equal(cleared.accepted, true);
  assert.equal(cleared.nextQuantity, 3);
  assert.equal(cleared.draftText, "");

  const tooHigh = evaluateOrderQuantity("9", 3, 5, "Ukuran M");
  assert.equal(tooHigh.accepted, false);
  assert.equal(tooHigh.nextQuantity, 3);

  const valid = evaluateOrderQuantity("4", 3, 5, "Ukuran M");
  assert.equal(valid.accepted, true);
  assert.equal(valid.nextQuantity, 4);
  assert.equal(valid.draftText, undefined);
  assert.equal(valid.limitMessage, undefined);
});

test("allows reducing quantity downward when stock became smaller than previous selection", () => {
  const down = evaluateOrderQuantity("3", 5, 2, "Ukuran L");
  assert.equal(down.accepted, true);
  assert.equal(down.nextQuantity, 3);
  const exact = evaluateOrderQuantity("2", 5, 2, "Ukuran L");
  assert.equal(exact.accepted, true);
  assert.equal(exact.nextQuantity, 2);
});

test("rejects non-digit input while keeping last valid quantity", () => {
  const bad = evaluateOrderQuantity("2a", 2, 5, "Ukuran S");
  assert.equal(bad.accepted, false);
  assert.equal(bad.nextQuantity, 2);
  assert.equal(bad.limitMessage, undefined);
});
