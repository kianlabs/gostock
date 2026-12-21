import assert from "node:assert/strict";
import test from "node:test";

// use-draft-guard touches window only for the beforeunload listener.
(globalThis as { window?: unknown }).window = {
  addEventListener() {},
  removeEventListener() {},
};

const { confirmQueue, registerConfirmProvider, settleConfirm } =
  await import("./src/lib/confirm.ts");
const { confirmDiscardDraft, hasUnsavedDraft, registerDraft } =
  await import("./src/lib/use-draft-guard.ts");

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("child discard approval does not approve a concurrent global discard", async () => {
  const unregister = registerConfirmProvider(() => {});
  const parent = Symbol("parent");
  const child = Symbol("child");
  registerDraft(parent, "Draft induk belum disimpan.");
  registerDraft(child, "Draft anak belum disimpan.");

  const childDiscard = confirmDiscardDraft([child]);
  const globalDiscard = confirmDiscardDraft();
  assert.equal(confirmQueue.length, 1);
  assert.match(confirmQueue[0].message, /anak/);
  settleConfirm(confirmQueue[0], true);
  assert.equal(await childDiscard, true);

  // The global request must ask again about the parent draft instead of
  // reusing the child's approval.
  await tick();
  assert.equal(confirmQueue.length, 1);
  assert.match(confirmQueue[0].message, /induk/);
  settleConfirm(confirmQueue[0], false);
  assert.equal(await globalDiscard, false);
  assert.equal(hasUnsavedDraft(), true);

  const cleanup = confirmDiscardDraft();
  settleConfirm(confirmQueue[0], true);
  assert.equal(await cleanup, true);
  assert.equal(hasUnsavedDraft(), false);
  unregister();
});

test("global discard approval covers a concurrent child discard", async () => {
  const unregister = registerConfirmProvider(() => {});
  const parent = Symbol("parent");
  const child = Symbol("child");
  registerDraft(parent, "Draft induk belum disimpan.");
  registerDraft(child, "Draft anak belum disimpan.");

  const globalDiscard = confirmDiscardDraft();
  const childDiscard = confirmDiscardDraft([child]);
  assert.equal(confirmQueue.length, 1);
  settleConfirm(confirmQueue[0], true);
  assert.equal(await globalDiscard, true);
  assert.equal(await childDiscard, true);
  assert.equal(hasUnsavedDraft(), false);
  unregister();
});

test("concurrent discards of different children ask separately", async () => {
  const unregister = registerConfirmProvider(() => {});
  const first = Symbol("first");
  const second = Symbol("second");
  registerDraft(first, "Draft pertama belum disimpan.");
  registerDraft(second, "Draft kedua belum disimpan.");

  const firstDiscard = confirmDiscardDraft([first]);
  const secondDiscard = confirmDiscardDraft([second]);
  assert.equal(confirmQueue.length, 1);
  settleConfirm(confirmQueue[0], true);
  assert.equal(await firstDiscard, true);

  await tick();
  assert.equal(confirmQueue.length, 1);
  assert.match(confirmQueue[0].message, /kedua/);
  settleConfirm(confirmQueue[0], false);
  assert.equal(await secondDiscard, false);
  assert.equal(hasUnsavedDraft(), true);

  const cleanup = confirmDiscardDraft();
  settleConfirm(confirmQueue[0], true);
  assert.equal(await cleanup, true);
  unregister();
});
