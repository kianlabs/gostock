import assert from "node:assert/strict";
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
  // Short international numbers the backend accepts (min 8 digits).
  assert.equal(normalizePhoneInput("+65 1234 567"), "651234567");
  assert.equal(normalizePhoneInput("08123"), undefined);
  assert.equal(normalizePhoneInput("+620812345678"), undefined);
  assert.equal(normalizePhoneInput("bukan nomor"), undefined);
});
