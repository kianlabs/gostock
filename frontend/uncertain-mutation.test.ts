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
  sendBlockedUntilReview, uncertainRetry, uncertainSend, uncertainSettle,
  updateUncertainLocks, type UncertainState,
} from "./src/lib/use-uncertain-mutation.ts";
import {
  PENDING_MUTATIONS_KEY, hasBlockingPendingMutation, isPendingActive, listPendingMutations,
  markPendingActive, markPendingUncertain, removePendingMutation, sanitizePendingStorage,
  savePendingMutation, type StorageLike,
} from "./src/lib/uncertain-storage.ts";

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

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
  await bulkDeduction([1, 2], 10000, [5000, null], "k-bulk");
  await createSettlement(2, 5, [{ account_id: 1, amount: 5 }], "catatan", "k-settle");
  await createPartnerStore("Toko Uji", "k-toko");
  await createPaymentAccount({ label: "Uji", bank_name: "", holder_name: "", kind: "bank" }, "k-rekening");
  assert.deepEqual(calls.map((call) => call.key),
    ["k-manual", "k-koreksi", "k-item", "k-bulk", "k-settle", "k-toko", "k-rekening"]);
  assert.equal(JSON.parse(calls[4].body).store_id, 2);
  assert.equal(JSON.parse(calls[4].body).expected_total_due, 5);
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
  assert.ok(read("./src/components/finance/finance-screen.tsx").includes("hasMore={summary.hasNextPage}"));
  // Buku Kas memuat halaman berikut otomatis sampai hari yang dibuka lengkap.
  assert.ok(read("./src/components/finance/finance-day-list.tsx").includes("if (needsMore) onLoadMore()"));
});

test("kunci navigasi gabungan bertahan sampai semua anak uncertain selesai", () => {
  let locks: ReadonlySet<string> = new Set();
  locks = updateUncertainLocks(locks, "quick-entry", true);
  assert.equal(locks.size, 1);
  // Laporan berulang dari sumber yang sama tidak mengubah state.
  assert.equal(updateUncertainLocks(locks, "quick-entry", true), locks);
  locks = updateUncertainLocks(locks, "item-3", true);
  locks = updateUncertainLocks(locks, "settlement-2", true);
  // Satu anak selesai belum membuka navigasi selama anak lain uncertain.
  locks = updateUncertainLocks(locks, "quick-entry", false);
  assert.deepEqual([...locks].sort(), ["item-3", "settlement-2"]);
  locks = updateUncertainLocks(locks, "item-3", false);
  locks = updateUncertainLocks(locks, "settlement-2", false);
  assert.equal(locks.size, 0);
  // Melepas kunci yang tidak ada adalah no-op.
  assert.equal(updateUncertainLocks(locks, "item-3", false), locks);
});

test("konflik 409 menahan kiriman sampai ditinjau ulang, reset membukanya", () => {
  assert.equal(sendBlockedUntilReview(new InventoryRequestError(409, "revisi basi")), true);
  assert.equal(sendBlockedUntilReview(new InventoryRequestError(0, "putus")), true);
  assert.equal(sendBlockedUntilReview(new InventoryRequestError(500, "server")), true);
  assert.equal(sendBlockedUntilReview(new InventoryRequestError(400, "tidak valid")), false);
  // Setelah Tinjau ulang memanggil reset(), error hilang dan kiriman
  // berikutnya boleh jalan dengan revisi terbaru.
  assert.equal(sendBlockedUntilReview(undefined), false);
  assert.equal(sendBlockedUntilReview(null), false);
});

test("tab, filter, rekap, dan toggle Sinergi terkunci selama anak uncertain", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const screen = read("./src/components/synergy/synergy-screen.tsx");
  // Kunci gabungan: bulk + toggle milik induk, plus laporan anak.
  assert.ok(screen.includes("bulk.locked || toggleStore.locked || childLocks.size > 0"));
  // Tab, filter, bulk, kartu, muat lagi, Lihat rekap, toggle, panel.
  assert.ok((screen.match(/disabled=\{navigationLocked\}/g) ?? []).length >= 6, screen);
  assert.ok(screen.includes("selectedEligible.length === 0 || navigationLocked"));
  assert.ok(screen.includes("items.isFetchingNextPage || navigationLocked"));
  assert.ok(screen.includes("navigationLocked={navigationLocked} onLockedChange={reportLock}"));
  assert.ok((screen.match(/onLockedChange=\{reportLock\}/g) ?? []).length >= 3);
  // Daftar dibekukan agar refetch tidak melepas kartu uncertain.
  assert.ok(screen.includes("enabled: !!view && !navigationLocked"));
  // Pesan jelas kenapa navigasi terkunci.
  assert.ok(screen.includes("Tab, filter toko, dan rekap dikunci"));

  const quick = read("./src/components/synergy/quick-entry.tsx");
  assert.ok(quick.includes('useReportUncertainLock("quick-entry", locked, onLockedChange)'));
  // Jalan keluar 409: tombol Tinjau ulang = reset + refetch pesanan asal,
  // tombol kirim mati selama konflik agar tidak jadi klik buntu.
  assert.ok(quick.includes("submit.conflict"));
  assert.ok(quick.includes("Tinjau ulang"));
  assert.ok(quick.includes("submit.reset()"));
  assert.ok(quick.includes("existing.refetch()"));
  assert.ok(quick.includes("locked || submit.conflict"));

  const card = read("./src/components/synergy/synergy-item-card.tsx");
  assert.ok(card.includes("useReportUncertainLock(`item-${item.id}`, mutation.locked, onLockedChange)"));

  const settlement = read("./src/components/synergy/settlement-panel.tsx");
  assert.ok(settlement.includes("useReportUncertainLock(`settlement-${store.id}`, settle.locked, onLockedChange)"));
  assert.ok(settlement.includes("enabled: !navigationLocked"));
  assert.ok(settlement.includes("disabled={navigationLocked} onLockedChange={onLockedChange}"));
  // Pesan overflow server tampil apa adanya + error halaman riwayat.
  assert.ok(settlement.includes("previewErrorMessage"));
  assert.ok(settlement.includes("message: previewErrorMessage"));
  assert.ok(settlement.includes("history.isFetchNextPageError"));
  // Jika konfirmasi setoran ditolak (409), tawarkan untuk memuat rekap terbaru.
  assert.ok(settlement.includes("settleConflict"));
  assert.ok(settlement.includes("Tinjau ulang rekap"));
});

test("penyimpanan transaksi belum pasti opaq, fail-safe, dan memblokir duplikasi (EXT006)", async () => {
  const storage = memoryStorage();
  const saved = savePendingMutation({
    opId: "idem-settle-1",
    scope: "synergy:settlement",
    kindLabel: "Settlement toko Sinergi",
    dbInstanceId: "db-inst-a",
    createdAt: 1000,
  }, storage);
  assert.equal(saved.ok, true);
  assert.equal(listPendingMutations(storage).length, 1);
  assert.equal(hasBlockingPendingMutation(storage), true);
  assert.equal(storage.getItem(PENDING_MUTATIONS_KEY)?.includes("body"), false);
  markPendingUncertain("idem-settle-1", storage);
  assert.equal(listPendingMutations(storage)[0].uncertain, true);

  // Format lama yang membawa payload pribadi harus disanitasi langsung di
  // byte localStorage (bukan hanya di objek memori).
  storage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify([{
    scope: "order:create",
    label: "Pengeluaran rahasia Rp5000",
    key: "legacy-1",
    body: { note: "CATATAN-RAHASIA" },
    createdAt: 2000,
  }, {
    scope: "unknown:legacy:scope",
    label: "Rahasia lain",
    key: "legacy-unmapped",
    body: { note: "RAHASIA-LAIN" },
    createdAt: 2001,
  }]));
  const sanitized = sanitizePendingStorage(storage);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].opId, "legacy-1");
  assert.equal(sanitized[0].scope, "orders:create");
  assert.equal(sanitized[0].legacyUnmapped, undefined);
  assert.equal(sanitized[1].legacyUnmapped, true);
  const persistedBytes = storage.getItem(PENDING_MUTATIONS_KEY) ?? "";
  assert.equal(persistedBytes.includes("CATATAN-RAHASIA"), false);
  assert.equal(persistedBytes.includes("RAHASIA-LAIN"), false);
  assert.equal(persistedBytes.includes("Pengeluaran rahasia"), false);
  assert.equal(persistedBytes.includes("body"), false);

  // Hapus dengan kunci lama yang tidak cocok tidak menghapus rekaman baru.
  removePendingMutation("orders:create", "kunci-lain", undefined, storage);
  assert.equal(listPendingMutations(storage).length, 2);
  removePendingMutation("orders:create", "legacy-1", "committed", storage);
  removePendingMutation("unknown:legacy:scope", "legacy-unmapped", "aborted", storage);
  assert.equal(listPendingMutations(storage).length, 0);
  assert.equal(storage.data.has(PENDING_MUTATIONS_KEY), false);

  // Storage penuh/diblokir wajib mengembalikan ok:false, tidak menelan error.
  const fullStorage: StorageLike = {
    getItem: () => null,
    setItem: () => { throw new Error("QuotaExceededError"); },
    removeItem: () => {},
  };
  const failed = savePendingMutation({
    opId: "idem-quota",
    scope: "finance:manual",
    kindLabel: "Catatan pengeluaran kas",
  }, fullStorage);
  assert.equal(failed.ok, false);
  assert.equal(savePendingMutation({
    opId: "idem-missing",
    scope: "finance:manual",
    kindLabel: "Catatan pengeluaran kas",
  }, undefined as never).ok, false);

  // JSON rusak di storage tidak melempar exception.
  storage.setItem(PENDING_MUTATIONS_KEY, "{rusak");
  assert.deepEqual(listPendingMutations(storage), []);

  // Pelacakan in-flight menjaga banner tidak muncul saat request masih berjalan.
  markPendingActive("k-flight", true);
  assert.equal(isPendingActive("k-flight"), true);
  markPendingActive("k-flight", false);
  assert.equal(isPendingActive("k-flight"), false);
});

test("regresi Remediation 03: scope backend, banner tanpa dismiss manual, NEW09/13/14/18/bulk", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const banner = read("./src/components/layout/pending-recovery-banner.tsx");
  assert.ok(banner.includes("Periksa status server"));
  assert.ok(banner.includes("reconcileOperation"));
  assert.ok(!banner.includes("verifiedNotFound"));
  assert.ok(read("./src/components/orders/order-detail.tsx").includes("Sisa kewajiban refund"));
  assert.ok(read("./src/components/synergy/settlement-panel.tsx").includes("onDirtyChange={onDirtyChange}"));
  assert.ok(read("./src/components/share/whatsapp-share-screen.tsx").includes("item.productName"));
  assert.ok(read("./src/components/share/whatsapp-share-screen.tsx").includes("item.motifName"));
  assert.ok(read("./src/components/auth/auth-gate.tsx").includes("sanitizePendingStorage()"));

  // Semua scope frontend cocok dengan inventory_requests backend.
  assert.ok(read("./src/components/orders/use-order-write.ts").includes('"orders:create"'));
  assert.ok(read("./src/components/orders/use-order-write.ts").includes("orders:action:"));
  assert.ok(read("./src/components/payments/payment-accounts-screen.tsx").includes('"payments:account:create"'));
  assert.ok(read("./src/components/synergy/settlement-panel.tsx").includes('"synergy:settlement"'));

  // Periksa syarat pemilihan barang secara massal.
  assert.ok(read("./src/components/orders/order-detail.tsx").includes("Waktu estimasi (histori lama)"));
  assert.ok(read("./src/components/orders/order-detail.tsx").includes("ownRemainingPcs"));
  assert.ok(read("./src/components/share/whatsapp-share-screen.tsx").includes("staleCaption"));
  assert.ok(read("./src/components/synergy/synergy-screen.tsx").includes("confirmInternalSwitch"));
  assert.ok(read("./src/components/synergy/synergy-screen.tsx").includes("isBulkEligible(item)"));
});

test("AppLayout memasang banner pemulihan dan semua jalur idempoten dipersistensikan", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.ok(read("./src/components/layout/app-layout.tsx").includes("<PendingRecoveryBanner />"));
  for (const path of [
    "./src/components/finance/finance-screen.tsx",
    "./src/components/payments/payment-accounts-screen.tsx",
    "./src/components/synergy/synergy-screen.tsx",
    "./src/components/synergy/synergy-item-card.tsx",
    "./src/components/synergy/settlement-panel.tsx",
    "./src/components/synergy/quick-entry.tsx",
    "./src/components/orders/use-order-write.ts",
  ]) {
    const source = read(path);
    assert.ok(source.includes("persist:") || source.includes("reservePendingMutation("), path);
  }
});

test("regresi Remediation 02: NEW06/07/08/12/13/17/18/21 guard sumber", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  // SynergyItemCard memakai perhitungan refund otoritatif backend.
  const card = read("./src/components/synergy/synergy-item-card.tsx");
  assert.ok(card.includes("item.cancel_refund_required"));
  // UAT-03: tombol "Sudah diambil" langsung aktif dari status keep (tanpa langkah "Toko sudah menyisihkan").
  assert.ok(!card.includes("Toko sudah menyisihkan"));
  assert.ok(card.includes('item.fulfillment_status === "keep" || item.fulfillment_status === "reserved"'));
  // QuickEntry memeriksa ongkir dan jadwal opsional secara terpisah.
  const quick = read("./src/components/synergy/quick-entry.tsx");
  assert.ok(quick.includes("parseShippingFee(shippingFee)"));
  assert.ok(quick.includes("fulfillment_at: fulfillmentValue"));
  // UAT-01: QuickEntry wajib membersihkan draft & dirty induk sebelum navigasi pasca-simpan
  // agar useDraftGuard tidak memunculkan dialog "Buang perubahan?" sesudah simpan sukses.
  assert.ok(quick.includes('onDirtyChange?.("quick-entry", false)'));
  assert.ok(quick.includes("if (navigateTo && !dirty)"));
  // Kosongkan pilihan saat filter toko berubah dan kelompokkan menurut ID toko.
  const synergyScreen = read("./src/components/synergy/synergy-screen.tsx");
  assert.ok(synergyScreen.includes("setStoreFilter(nextStore);"));
  assert.ok(synergyScreen.includes("groups.get(item.store_id)"));
  // Periksa seluruh kunci berbagi. Membuka panel berbagi belum menjamin pesan terkirim.
  const share = read("./src/components/share/whatsapp-share-screen.tsx");
  assert.ok(share.includes("item.photoUrl"));
  assert.ok(share.includes("stalePrepared"));
  assert.ok(share.includes("belum bukti"));
  // Pisahkan jumlah stok sendiri dan Sinergi.
  assert.ok(read("./src/components/orders/orders-screen.tsx").includes("Sendiri "));
  assert.ok(read("./src/components/orders/order-detail.tsx").includes("Barang sendiri ("));
});
