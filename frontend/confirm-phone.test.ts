import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  confirmAction, confirmQueue, registerConfirmProvider, settleConfirm,
} from "./src/lib/confirm.ts";
import { normalizePhoneInput } from "./src/lib/phone.ts";

test("confirm without provider resolves false immediately", async () => {
  assert.equal(await confirmAction("Buang?"), false);
  assert.equal(confirmQueue.length, 0);
});

test("confirm queue settles exactly once and unmount cancels pending", async () => {
  const unregister = registerConfirmProvider(() => {});
  const first = confirmAction("Satu?", { title: "Buang perubahan?", confirmLabel: "Buang perubahan", cancelLabel: "Lanjut mengedit" });
  const second = confirmAction("Dua?", "Hapus motif");
  assert.equal(confirmQueue.length, 2);
  assert.equal(confirmQueue[0].title, "Buang perubahan?");
  assert.equal(confirmQueue[0].cancelLabel, "Lanjut mengedit");
  const head = confirmQueue[0];
  assert.equal(settleConfirm(head, true), true);
  assert.equal(settleConfirm(head, false), false);
  assert.equal(await first, true);
  assert.equal(confirmQueue.length, 1);
  unregister();
  assert.equal(await second, false);
  assert.equal(confirmQueue.length, 0);
});

test("phone validation mirrors backend contract", () => {
  assert.equal(normalizePhoneInput("081234567890"), "6281234567890");
  assert.equal(normalizePhoneInput("+62 812-3456-7890"), "6281234567890");
  assert.equal(normalizePhoneInput("+1 415 555 0132"), "14155550132");
  // Backend menerima nomor internasional mulai delapan digit.
  assert.equal(normalizePhoneInput("+65 1234 567"), "651234567");
  assert.equal(normalizePhoneInput("08123"), undefined);
  assert.equal(normalizePhoneInput("+620812345678"), undefined);
  assert.equal(normalizePhoneInput("bukan nomor"), undefined);
});

test("nomor WA pelanggan opsional dan tombol WhatsApp disembunyikan saat nomor kosong", () => {
  const form = readFileSync(new URL("./src/components/customers/customer-form.tsx", import.meta.url), "utf8");
  const screen = readFileSync(new URL("./src/components/customers/customers-screen.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("./src/components/customers/customer-picker.tsx", import.meta.url), "utf8");
  const orderDetail = readFileSync(new URL("./src/components/orders/order-detail.tsx", import.meta.url), "utf8");

  assert.ok(form.includes("draft.phone.trim() && !normalizePhoneInput(draft.phone)"));
  assert.ok(form.includes("Nomor WhatsApp (opsional)"));
  assert.ok(screen.includes("{customer.phone && <Button"));
  assert.ok(orderDetail.includes("{order.customer_phone && <Button"));
  assert.ok(picker.includes("Tanpa nomor WhatsApp"));
});
