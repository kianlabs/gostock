import assert from "node:assert/strict";
import test from "node:test";
import { parseRupiahAmount, paymentDraftError, paymentDraftTotal, toPaymentEntries } from "./src/components/orders/payment-entry-data.ts";

test("split payment must equal the outstanding amount exactly", () => {
  const rows = [
    { account_id: 1, amount: "42.000", reference: "" },
    { account_id: 2, amount: "100000", reference: "TRX-1" },
  ];
  assert.equal(paymentDraftTotal(rows), 142000);
  assert.equal(paymentDraftError(rows, 142000), undefined);
  assert.ok(paymentDraftError(rows, 142001));
  assert.ok(paymentDraftError(rows, 141999));
  assert.deepEqual(toPaymentEntries(rows), [
    { account_id: 1, amount: 42000, reference: undefined },
    { account_id: 2, amount: 100000, reference: "TRX-1" },
  ]);
});

test("refund allows partial but requires reference and rejects duplicates", () => {
  assert.equal(paymentDraftError(
    [{ account_id: 1, amount: "10000", reference: "R-1" }], 142000,
    { exact: false, requireReference: true }), undefined);
  assert.ok(paymentDraftError(
    [{ account_id: 1, amount: "10000", reference: "" }], 142000,
    { exact: false, requireReference: true }));
  assert.ok(paymentDraftError([
    { account_id: 1, amount: "10000", reference: "R-1" },
    { account_id: 1, amount: "10000", reference: "R-2" },
  ], 142000, { exact: false, requireReference: true }));
  assert.equal(parseRupiahAmount("1.500"), 1500);
  assert.equal(parseRupiahAmount("1500.5"), undefined);
  assert.equal(parseRupiahAmount("0"), undefined);
});
