import assert from "node:assert/strict";
import test from "node:test";
import type { Order } from "./src/api/orders.ts";
import { addWibDays, fulfillmentForDate, orderGroupKey, preparationGroupKey, scheduleDateLabel, wibDateValue } from "./src/components/orders/order-schedule.ts";

const order = (status: Order["status"], fulfillment_at: number) => ({ status, fulfillment_at }) as Order;

test("WIB calendar days and manual schedule values do not depend on the browser timezone", () => {
  assert.equal(wibDateValue(Date.UTC(2026, 11, 31, 17) / 1000), "2027-01-01");
  assert.equal(addWibDays("2027-01-01", 1), "2027-01-02");
  assert.equal(addWibDays("2024-02-28", 1), "2024-02-29");
  assert.equal(fulfillmentForDate("2027-01-02"), "2027-01-02T23:59");
  const label = scheduleDateLabel("2026-12-21");
  assert.match(label, /Senin/);
  assert.match(label, /21 Desember/);
});

test("active overdue orders are grouped separately and never as their calendar date", () => {
  const now = Date.UTC(2026, 11, 21, 6) / 1000;
  assert.equal(orderGroupKey(order("keep", now - 1), now), "overdue");
  assert.equal(orderGroupKey(order("prepared", 0), now), "unscheduled");
  assert.equal(orderGroupKey(order("keep", now + 60), now), "date:2026-12-21");
  assert.equal(orderGroupKey(order("completed", now - 86400), now), "date:2026-12-20");
});

test("preparation groups use the warehouse pickup date", () => {
  assert.equal(preparationGroupKey({ fulfillment_at: 0 }), "unscheduled");
  assert.equal(preparationGroupKey({ fulfillment_at: Date.UTC(2026, 11, 20, 17) / 1000 }), "date:2026-12-21");
});
