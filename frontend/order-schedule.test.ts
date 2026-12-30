import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Order } from "./src/api/orders.ts";
import type { Customer } from "./src/api/customers.ts";
import { buildOrderInput, freshOrderInput, fulfillmentDateTimestamp, fulfillmentExpired, fulfillmentInRange, infoDraft, initialOrderForm, orderFormError, reviewedInfo, scheduleChange, wibTimestamp } from "./src/components/orders/order-form-data.ts";
import { addWibDays, chooseSchedule, chooseScheduleForDay, fulfillmentForDate, fulfillmentLabel, isOtherSchedule, keepCutoff, orderGroupKey, orderStoreGroups, pendingDeadline, preparationGroupKey, scheduleDateLabel, wibDateValue } from "./src/components/orders/order-schedule.ts";

const order = (status: Order["status"], fulfillment_at: number, created_at = fulfillment_at) =>
  ({ status, fulfillment_at, created_at }) as Order;
const legacyOrder = {
  channel: "courier", delivery_address: "A", shipping_fee: 5000, notes: "Awal",
  fulfillment_at: 0, payment_status: "unpaid", amount_paid: 0, amount_refunded: 0,
} as const;

test("WIB calendar days and manual schedule values do not depend on the browser timezone", () => {
  assert.equal(wibDateValue(Date.UTC(2026, 11, 31, 17) / 1000), "2027-01-01");
  assert.equal(addWibDays("2027-01-01", 1), "2027-01-02");
  assert.equal(addWibDays("2024-02-28", 1), "2024-02-29");
  assert.equal(fulfillmentForDate("2027-01-02"), "2027-01-02T23:59");
  const label = scheduleDateLabel("2026-12-21");
  assert.match(label, /Senin/);
  assert.match(label, /21 Desember/);
});

test("order list groups by WIB fulfillment_at (UX-07): Thursday Keep for Friday enters Friday group", () => {
  const thursdayNight = Date.parse("2026-12-24T22:00:00+07:00") / 1000;
  const fridaySchedule = Date.parse("2026-12-25T23:59:00+07:00") / 1000;
  const pastSchedule = Date.parse("2026-12-24T15:00:00+07:00") / 1000;
  // Pesanan dicatat Kamis untuk jadwal Jumat wajib masuk grup Jumat.
  assert.equal(orderGroupKey(order("keep", fridaySchedule, thursdayNight), thursdayNight), "date:2026-12-25");
  // Pesanan aktif lewat jadwal masuk grup overdue; selesai tetap pada tanggal jadwalnya.
  assert.equal(orderGroupKey(order("keep", pastSchedule, thursdayNight), thursdayNight), "overdue");
  assert.equal(orderGroupKey(order("completed", pastSchedule, thursdayNight), thursdayNight), "date:2026-12-24");
  // Pesanan tanpa jadwal masuk grup unscheduled.
  assert.equal(orderGroupKey(order("keep", 0, thursdayNight), thursdayNight), "unscheduled");
  // Batas tengah malam WIB tetap presisi.
  const beforeMid = Date.UTC(2026, 11, 20, 16, 59, 59) / 1000;
  const afterMid = Date.UTC(2026, 11, 20, 17, 0, 0) / 1000;
  assert.equal(orderGroupKey(order("keep", beforeMid, beforeMid), beforeMid - 10), "date:2026-12-20");
  assert.equal(orderGroupKey(order("keep", afterMid, beforeMid), beforeMid - 10), "date:2026-12-21");
});

test("preparation groups use the warehouse pickup date", () => {
  assert.equal(preparationGroupKey({ fulfillment_at: 0 }), "unscheduled");
  assert.equal(preparationGroupKey({ fulfillment_at: Date.UTC(2026, 11, 20, 17) / 1000 }), "date:2026-12-21");
});

test("switching to another date clears the previously chosen day", () => {
  const now = Date.UTC(2026, 11, 31, 17) / 1000;
  const chosen = chooseSchedule(now, "today");
  assert.equal(chosen, "2027-01-01T23:59");
  assert.equal(chooseSchedule(now, "other"), "");
  assert.equal(chooseSchedule(now, "clear"), "");
  assert.equal(isOtherSchedule("", now), false);
  assert.equal(isOtherSchedule("2027-01-03T23:59", now), true);
  assert.equal(isOtherSchedule(chosen, now), false);
});

test("WIB day boundary and 23:59 schedule stay submittable", () => {
  const beforeMidnight = Date.UTC(2026, 11, 31, 16, 59, 59) / 1000;
  const afterMidnight = Date.UTC(2026, 11, 31, 17) / 1000;
  assert.equal(chooseSchedule(beforeMidnight, "today"), "2026-12-31T23:59");
  assert.equal(chooseSchedule(afterMidnight, "today"), "2027-01-01T23:59");
  const endOfDay = Date.UTC(2026, 11, 31, 16, 59, 30) / 1000;
  const customer = { id: 1, name: "Uji", phone: "", address: "", notes: "" } satisfies Customer;
  const draft = { ...initialOrderForm, customer, fulfillment: fulfillmentForDate(wibDateValue(endOfDay)) };
  assert.equal(orderFormError(draft, endOfDay), undefined);
});

test("unscheduled preparation rows do not render the Unix epoch", () => {
  assert.equal(fulfillmentLabel(0), "Belum dijadwalkan");
  assert.match(fulfillmentLabel(Date.UTC(2026, 11, 20, 17) / 1000), /2027|WIB/);
});

test("a chosen date expires when WIB crosses midnight and must be re-picked", () => {
  const before = Date.UTC(2026, 11, 31, 16, 59, 50) / 1000;
  const after = Date.UTC(2026, 11, 31, 17, 0, 10) / 1000;
  const chosen = chooseScheduleForDay(wibDateValue(before), "today");
  assert.equal(chosen, "2026-12-31T23:59");
  assert.equal(fulfillmentExpired(wibTimestamp(chosen)!, after), true);
  const customer = { id: 1, name: "Uji", phone: "", address: "", notes: "" } satisfies Customer;
  assert.equal(orderFormError({ ...initialOrderForm, customer, fulfillment: chosen }, after), "Jadwal sudah kedaluwarsa. Pilih ulang tanggal.");
  assert.equal(chooseScheduleForDay(wibDateValue(after), "today"), "2027-01-01T23:59");
  assert.equal(chooseScheduleForDay(wibDateValue(after), "other"), "");
});

test("parent canSave and submit-time guard use a fresh WIB clock across midnight", () => {
  const beforeMidnight = Date.UTC(2026, 11, 31, 16, 59, 50) / 1000;
  const afterMidnight = beforeMidnight + 20;
  const customer = { id: 1, name: "Uji", phone: "", address: "", notes: "" } satisfies Customer;
  const chosen = chooseScheduleForDay(wibDateValue(beforeMidnight), "today");
  const draft = { ...initialOrderForm, customer, note: "titip plastik", fulfillment: chosen };
  const items = [{ variant_id: 1, quantity: 1 }];
  assert.ok(buildOrderInput(draft, items, beforeMidnight));
  assert.equal(freshOrderInput(draft, items, afterMidnight).input, undefined);
  assert.equal(orderFormError(draft, afterMidnight), "Jadwal sudah kedaluwarsa. Pilih ulang tanggal.");
  const reselected = { ...draft, fulfillment: chooseScheduleForDay(wibDateValue(afterMidnight), "today") };
  assert.equal(buildOrderInput(reselected, items, afterMidnight)?.fulfillment_at, wibTimestamp("2027-01-01T23:59"));
  assert.equal(reselected.customer, customer);
  assert.equal(reselected.note, "titip plastik");
});

test("legacy unscheduled order shows no epoch in the edit draft", () => {
  assert.equal(infoDraft(legacyOrder).fulfillment, "");
  assert.equal(scheduleChange(0, ""), undefined);
  assert.equal(scheduleChange(0, "2027-01-01T00:00"), Date.UTC(2026, 11, 31, 17) / 1000);
  assert.equal(reviewedInfo(legacyOrder, legacyOrder, infoDraft(legacyOrder)).fulfillment, "");
});

test("keep cutoff 15.00 WIB and one pending day", () => {
  const wib = (value: string) => Date.parse(`${value}+07:00`) / 1000;
  assert.equal(keepCutoff(wib("2026-12-21T14:59:59")), wib("2026-12-21T15:00:00"));
  assert.equal(keepCutoff(wib("2026-12-21T15:00:00")), wib("2026-12-22T15:00:00"));
  assert.equal(pendingDeadline(wib("2026-12-21T15:00:00")), wib("2026-12-22T15:00:00"));
  assert.equal(pendingDeadline(wib("2026-12-22T15:00:00")), wib("2026-12-23T15:00:00"));
});

test("REV07-SCH01: Sinergi Quick Entry aligns calendar date to 23:59 WIB after 15:00 without changing Keep cutoff", () => {
  const wib = (value: string) => Date.parse(`${value}+07:00`) / 1000;
  const after1500 = wib("2026-12-25T15:05:00");
  const lateNight = wib("2026-12-25T23:58:00");

  // Tanggal hari ini pada entry Sinergi harus sama dengan pesanan biasa (23:59 WIB),
  // sehingga tetap bisa dipilih dan masuk grup Hari ini setelah pukul 15.00 WIB.
  const todayTs = fulfillmentDateTimestamp("2026-12-25");
  assert.equal(todayTs, wibTimestamp(fulfillmentForDate("2026-12-25")));
  assert.equal(todayTs, wib("2026-12-25T23:59:00"));
  assert.equal(fulfillmentExpired(todayTs!, after1500), false);
  assert.equal(fulfillmentInRange(todayTs!, after1500), true);
  assert.equal(fulfillmentInRange(todayTs!, lateNight), true);
  assert.equal(orderGroupKey(order("keep", todayTs!, after1500), after1500), "date:2026-12-25");

  // Keep cutoff tetap 15.00 WIB hari berikutnya setelah pukul 15.00 WIB.
  assert.equal(keepCutoff(after1500), wib("2026-12-26T15:00:00"));

  // Input kosong tetap opsional (undefined) dan tanggal tak valid ditolak (null).
  assert.equal(fulfillmentDateTimestamp(""), undefined);
  assert.equal(fulfillmentDateTimestamp("   "), undefined);
  assert.equal(fulfillmentDateTimestamp("2026-02-30"), null);

  // Guard sumber QuickEntry: tidak boleh mengunci tanggal ke T15:00.
  const quickEntry = readFileSync(new URL("./src/components/synergy/quick-entry.tsx", import.meta.url), "utf8");
  assert.ok(!quickEntry.includes("T15:00"), "quick-entry.tsx must not hardcode T15:00 for calendar fulfillment dates");
  assert.ok(quickEntry.includes("fulfillmentDateTimestamp(fulfillmentDate)"));
});

test("REV07-SCH02: frontend group keys align with backend across active, completed, overdue, unscheduled, today, future", () => {
  const wib = (value: string) => Date.parse(`${value}+07:00`) / 1000;
  const now = wib("2026-12-25T16:00:00");
  assert.equal(orderGroupKey(order("keep", wib("2026-12-25T15:00:00")), now), "overdue");
  assert.equal(orderGroupKey(order("prepared", wib("2026-12-24T23:59:00")), now), "overdue");
  assert.equal(orderGroupKey(order("keep", 0), now), "unscheduled");
  assert.equal(orderGroupKey(order("completed", 0), now), "unscheduled");
  assert.equal(orderGroupKey(order("keep", wib("2026-12-25T23:59:00")), now), "date:2026-12-25");
  assert.equal(orderGroupKey(order("completed", wib("2026-12-25T23:59:00")), now), "date:2026-12-25");
  assert.equal(orderGroupKey(order("prepared", wib("2026-12-26T23:59:00")), now), "date:2026-12-26");
  assert.equal(orderGroupKey(order("completed", wib("2026-12-26T23:59:00")), now), "date:2026-12-26");
  assert.equal(orderGroupKey(order("completed", wib("2026-12-24T23:59:00")), now), "date:2026-12-24");
});

test("pesanan yang lewat batas Keep pindah dari grup harinya ke grup terlambat", () => {
  const wib = (value: string) => Date.parse(`${value}+07:00`) / 1000;
  const cutoff = wib("2026-12-28T15:00:00");
  const today = (status: Order["status"], keep_until = cutoff) => ({ ...order(status, wib("2026-12-28T23:59:00")), keep_until });
  assert.equal(orderGroupKey(today("keep"), cutoff - 1), "date:2026-12-28");
  assert.equal(orderGroupKey(today("keep"), cutoff), "overdue");
  assert.equal(orderGroupKey(today("prepared"), cutoff), "overdue");
  // Pending masih berlaku sampai besok; pesanan selesai tidak pernah terlambat.
  assert.equal(orderGroupKey(today("keep", cutoff + 86_400), cutoff), "date:2026-12-28");
  assert.equal(orderGroupKey(today("completed"), cutoff), "date:2026-12-28");
});

test("orderStoreGroups lists own stock, single partner store, and store-specific mixed quantities without double counting", () => {
  assert.deepEqual(orderStoreGroups({ quantity: 2, synergy_quantity: 0 }), [
    { key: "own", label: "Stok sendiri", rank: 0, quantity: 2 },
  ]);
  assert.deepEqual(orderStoreGroups({ quantity: 1, synergy_quantity: 1, store_names: ["DCHIC"] }), [
    { key: "store:dchic", label: "DCHIC", rank: 1, quantity: 1 },
  ]);
  assert.deepEqual(orderStoreGroups({ quantity: 3, synergy_quantity: 1, store_names: ["DCHIC"] }), [
    { key: "own", label: "Stok sendiri", rank: 0, quantity: 2 },
    { key: "store:dchic", label: "DCHIC", rank: 1, quantity: 1 },
  ]);
  assert.deepEqual(orderStoreGroups({ quantity: 3, synergy_quantity: 2, store_names: ["DCHIC", "Javaz"] }), [
    { key: "own", label: "Stok sendiri", rank: 0, quantity: 1 },
    { key: "store:dchic", label: "DCHIC", rank: 1, quantity: undefined },
    { key: "store:javaz", label: "Javaz", rank: 1, quantity: undefined },
  ]);
  assert.deepEqual(orderStoreGroups({ quantity: 2, synergy_quantity: 2, store_names: ["DCHIC", "Javaz"] }), [
    { key: "store:dchic", label: "DCHIC", rank: 1, quantity: undefined },
    { key: "store:javaz", label: "Javaz", rank: 1, quantity: undefined },
  ]);
});

test("Pending setelah cutoff tetap masuk grup Rabu meskipun batasnya Kamis", () => {
  const now = Date.parse("2026-12-29T16:00:00+07:00") / 1000;
  const shifted = Date.parse("2026-12-30T23:59:00+07:00") / 1000;
  const pending = { ...order("keep", shifted), keep_until: pendingDeadline(keepCutoff(now)) };
  assert.equal(wibDateValue(pending.keep_until), "2026-12-31");
  assert.equal(orderGroupKey(pending, now), "date:2026-12-30");
  assert.equal(preparationGroupKey(pending), "date:2026-12-30");
});

test("only completed orders use the actual handover day in WIB", () => {
  const schedule = Date.parse("2026-12-31T15:00:00+07:00") / 1000;
  const actual = Date.parse("2026-12-30T00:00:00+07:00") / 1000;
  for (const status of ["keep", "prepared", "cancelled", "completed"] as const) {
    const item = { ...order(status, schedule), handed_over_at: actual };
    assert.equal(orderGroupKey(item, actual), status === "completed" ? "date:2026-12-30" : "date:2026-12-31");
  }
  assert.equal(orderGroupKey({ ...order("completed", 0), handed_over_at: actual }, actual), "date:2026-12-30");
  assert.equal(orderGroupKey(order("completed", schedule), actual), "date:2026-12-31");
});
