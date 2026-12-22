import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOrderInput, fulfillmentInRange, infoDraft, initialOrderForm, orderFormError, reviewedInfo, scheduleChange,
  toWibInputValue, wibTimestamp,
} from "./src/components/orders/order-form-data.ts";

const now = Date.UTC(2026, 11, 31, 17) / 1000;
const customer = { id: 1, name: "Uji", phone: "", address: "", notes: "" };
const form = { ...initialOrderForm, customer };

test("WIB crosses midnight independently of the browser timezone", () => {
  assert.equal(toWibInputValue(now - 1), "2026-12-31T23:59");
  assert.equal(wibTimestamp("2027-01-01T00:00"), now);
  assert.equal(wibTimestamp("2026-02-29T15:00"), null);
});

test("keep expires strictly after now and at most 24 hours later", () => {
  const schedule = { fulfillment: "2027-01-01T23:59" };
  assert.ok(orderFormError({ ...form, ...schedule, keep: "2027-01-01T00:00" }, now));
  assert.equal(orderFormError({ ...form, ...schedule, keep: "2027-01-02T00:00" }, now), undefined);
  assert.ok(orderFormError({ ...form, ...schedule, keep: "2027-01-02T00:01" }, now));
});

test("schedule must be chosen explicitly", () => {
  assert.equal(orderFormError(form, now), "Pilih jadwal ambil atau kirim.");
});

test("BTC excludes the shipping fee, courier requires an address and integer Rupiah", () => {
  const delivery = { ...form, channel: "courier" as const, fee: "30.000", fulfillment: "2027-01-01T23:59" };
  const items = [{ variant_id: 1, quantity: 2 }];
  assert.equal(buildOrderInput(delivery, items, now), undefined);
  assert.equal(buildOrderInput({ ...delivery, address: "Tujuan" }, items, now)?.shipping_fee, 30000);
  assert.equal(buildOrderInput({ ...delivery, address: "Tujuan", fee: "-1" }, items, now), undefined);
  assert.equal(buildOrderInput({ ...delivery, channel: "btc" }, items, now)?.shipping_fee, 0);
});

test("unchanged past schedule preserves seconds, edited schedule sends WIB seconds", () => {
  const previous = now - 23;
  assert.equal(scheduleChange(previous, "2026-12-31T23:59"), undefined);
  assert.equal(scheduleChange(previous, "2027-01-01T00:01"), now + 60);
  assert.equal(scheduleChange(previous, ""), null);
  assert.ok(orderFormError({ ...form, fulfillment: "2026-12-31T23:58" }, now));
});

test("fulfillment uses the warehouse calendar year and matches leap-day normalization", () => {
  const plainYearLimit = now + 365 * 86400;
  assert.equal(fulfillmentInRange(now - 60, now), true);
  assert.equal(fulfillmentInRange(now - 61, now), false);
  assert.equal(fulfillmentInRange(plainYearLimit, now), true);
  assert.equal(fulfillmentInRange(plainYearLimit + 1, now), false);
  assert.equal(orderFormError({ ...form, fulfillment: "2028-01-01T00:00" }, now), undefined);
  assert.ok(orderFormError({ ...form, fulfillment: "2028-01-01T00:01" }, now));

  const leapDayWib = Date.UTC(2024, 1, 28, 17) / 1000;
  const marchFirstWib = Date.UTC(2025, 1, 28, 17) / 1000;
  assert.equal(fulfillmentInRange(marchFirstWib, leapDayWib), true);
  assert.equal(fulfillmentInRange(marchFirstWib + 1, leapDayWib), false);
});

const before = {
  channel: "courier", delivery_address: "A", shipping_fee: 5000, notes: "Awal",
  fulfillment_at: now - 23, payment_status: "unpaid",
} as const;

test("review preserves draft notes without reverting other edits to the order", () => {
  const latest = { ...before, delivery_address: "B", shipping_fee: 9000, notes: "Baru", fulfillment_at: now + 101 };
  const draft = { ...infoDraft(before), notes: "Draf", fee: "5.000" };
  assert.deepEqual(reviewedInfo(before, latest, draft), { ...infoDraft(latest), notes: "Draf" });
});

test("review cannot carry an obsolete fee or BTC switch into a paid delivery", () => {
  const latest = { ...before, payment_status: "paid", shipping_fee: 15000 } as const;
  const draft = { ...infoDraft(before), channel: "btc" as const, fee: "0" };
  assert.deepEqual(reviewedInfo(before, latest, draft), infoDraft(latest));
});
