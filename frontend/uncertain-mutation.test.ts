import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { InventoryRequestError } from "./src/api/inventory.ts";
import { createManualFinance, correctFinanceEntry } from "./src/api/finance.ts";
import { createPaymentAccount } from "./src/api/payments.ts";
import {
  bulkDeduction, createPartnerStore, createSettlement, synergyItemAction,
} from "./src/api/synergy.ts";
import {
  uncertainRetry, uncertainSend, uncertainSettle, type UncertainState,
} from "./src/lib/use-uncertain-mutation.ts";

test("snapshot payload+kunci terkunci saat pending dan retryOnly", () => {
  const payload = { amount: 5000, note: "asli" };
  let state: UncertainState<typeof payload> = { phase: "idle" };
  state = uncertainSend(state, payload, "key-1");
  assert.equal(state.phase, "pending");
  // Kiriman baru dengan isian berubah ditolak selama pending.
  assert.equal(uncertainSend(state, { amount: 9000, note: "baru" }, "key-2"), state);
  state = uncertainSettle(state, new InventoryRequestError(0, "putus"));
  assert.equal(state.phase, "retryOnly");
  assert.equal(uncertainSend(state, { amount: 9000, note: "baru" }, "key-2"), state);
  state = uncertainRetry(state);
  assert.equal(state.phase, "pending");
  assert.deepEqual(state.request, { payload, key: "key-1" });
  state = uncertainSettle(state);
  assert.deepEqual(state, { phase: "idle" });
});

test("error tegas membuang snapshot sehingga kiriman berikut berkunci baru", () => {
  let state: UncertainState<{ amount: number }> = { phase: "idle" };
  state = uncertainSend(state, { amount: 1 }, "key-1");
  state = uncertainSettle(state, new InventoryRequestError(400, "tidak valid"));
  assert.deepEqual(state, { phase: "failed" });
  state = uncertainSend(state, { amount: 2 }, "key-2");
  assert.deepEqual(state.request, { payload: { amount: 2 }, key: "key-2" });
  // 401/403/5xx bukan bukti transaksi pertama gagal.
  for (const status of [401, 403, 500, 503]) {
    const pending = uncertainSend({ phase: "idle" } as UncertainState<number>, 1, "k");
    assert.equal(uncertainSettle(pending, new InventoryRequestError(status, "x")).phase, "retryOnly");
  }
});

test("API mutasi meneruskan kunci dan payload apa adanya", async (t) => {
  const calls: { url: string; key: string; body: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({
      url,
      key: (init.headers as Record<string, string>)["Idempotency-Key"],
      body: init.body as string,
    });
    return Response.json({ id: 1 });
  });
  await createManualFinance({ category: "salary", amount: 1, account_id: 1, occurred_at: 1, note: "" }, "k-manual");
  await correctFinanceEntry(7, "salah", "k-koreksi");
  await synergyItemAction(3, { action: "pickup" }, "k-item");
  await bulkDeduction([1, 2], 10000, "k-bulk");
  await createSettlement(2, [{ account_id: 1, amount: 5 }], "catatan", "k-settle");
  await createPartnerStore("Toko Uji", "k-toko");
  await createPaymentAccount({ label: "Uji", bank_name: "", holder_name: "", kind: "bank" }, "k-rekening");
  assert.deepEqual(calls.map((call) => call.key),
    ["k-manual", "k-koreksi", "k-item", "k-bulk", "k-settle", "k-toko", "k-rekening"]);
  assert.equal(JSON.parse(calls[4].body).store_id, 2);
  assert.equal(JSON.parse(calls[3].body).deduction_per_pcs, 10000);
});

test("layar terkait memakai mutasi uncertain dan pagination, bukan useMutation mentah", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const path of [
    "./src/components/finance/finance-screen.tsx",
    "./src/components/synergy/synergy-screen.tsx",
    "./src/components/synergy/synergy-item-card.tsx",
    "./src/components/synergy/settlement-panel.tsx",
    "./src/components/payments/payment-accounts-screen.tsx",
  ]) {
    const source = read(path);
    assert.ok(source.includes("useUncertainMutation"), path);
    assert.ok(!source.includes("useMutation("), path);
    assert.ok(source.includes("UncertainFeedback"), path);
  }
  const quick = read("./src/components/synergy/quick-entry.tsx");
  assert.ok(quick.includes("useOrderWrite"));
  assert.ok(quick.includes("financeKey") && quick.includes("synergyKey"));
  const settlement = read("./src/components/synergy/settlement-panel.tsx");
  assert.ok(settlement.includes("retryBlock"));
  assert.ok(settlement.includes("Muat lagi"));
  assert.ok(read("./src/components/synergy/synergy-screen.tsx").includes("Muat lagi"));
  assert.ok(read("./src/components/finance/finance-screen.tsx").includes("Muat lagi"));
});
