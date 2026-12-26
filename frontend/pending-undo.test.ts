import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { executePendingUndo, UndoStorageError } from "./src/api/inventory-undo.ts";
import { isUncertainMutationError } from "./src/api/inventory.ts";
import {
  listPendingUndos,
  markPendingUndoActive,
  markPendingUndoUncertain,
  PENDING_UNDO_KEY,
  removePendingUndo,
  savePendingUndo,
  isPendingUndoActive,
  type PendingUndoRecord,
  type StorageLike,
} from "./src/lib/pending-undo.ts";

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

const sampleRecord: PendingUndoRecord = {
  id: "undo-key-123",
  kind: "stock",
  path: "/api/products/1/stock/undo",
  body: JSON.stringify({ changes: [{ variant_id: 10, size: "M", movement_id: 5, physical_before: 5, physical_after: 8, reserved_after: 0 }] }),
  label: "Pembatalan perubahan stok (1 ukuran)",
  doneTitle: "Perubahan stok dibatalkan",
  doneDetail: "Stok dikembalikan dan tercatat di riwayat.",
  productId: 1,
  createdAt: 1_766_700_000_000,
};

test("pending-undo menyimpan payload dan idempotency key lintas reload hingga hasil definitif", () => {
  const storage = memoryStorage();
  assert.equal(savePendingUndo(sampleRecord, storage), true);
  assert.equal(listPendingUndos(storage).length, 1);

  // Tandai uncertain (mis. respons terputus setelah server commit): tetap bertahan di storage.
  assert.equal(markPendingUndoUncertain(sampleRecord.id, "Koneksi terputus", storage), true);
  const reloaded = listPendingUndos(storage);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].id, "undo-key-123");
  assert.equal(reloaded[0].path, "/api/products/1/stock/undo");
  assert.equal(reloaded[0].body, sampleRecord.body);
  assert.equal(reloaded[0].uncertain, true);
  assert.equal(reloaded[0].lastError, "Koneksi terputus");

  // Status aktif in-memory tidak menghapus rekaman durabel.
  markPendingUndoActive(sampleRecord.id, true);
  assert.equal(isPendingUndoActive(sampleRecord.id), true);
  markPendingUndoActive(sampleRecord.id, false);
  assert.equal(isPendingUndoActive(sampleRecord.id), false);

  // Baru dihapus setelah hasil definitif (2xx atau 4xx non-uncertain).
  assert.equal(removePendingUndo(sampleRecord.id, storage), true);
  assert.equal(listPendingUndos(storage).length, 0);
  assert.equal(storage.getItem(PENDING_UNDO_KEY), null);
});

test("pending-undo menyaring rekaman rusak tanpa melempar error", () => {
  const storage = memoryStorage();
  storage.setItem(PENDING_UNDO_KEY, JSON.stringify([
    { id: "", kind: "stock" },
    { id: "bad-path", kind: "stock", path: "/api/orders", body: "{}", label: "x", doneTitle: "x", productId: 1, createdAt: 1 },
    sampleRecord,
  ]));
  const items = listPendingUndos(storage);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, sampleRecord.id);
});

test("PendingRecoveryBanner menampilkan pemulihan pembatalan durabel tanpa tombol dismiss manual", () => {
  const banner = readFileSync(new URL("./src/components/layout/pending-recovery-banner.tsx", import.meta.url), "utf8");
  assert.ok(banner.includes("Pembatalan input belum terkonfirmasi"));
  assert.ok(banner.includes("Ulangi pembatalan"));
  assert.ok(banner.includes("executePendingUndo"));
});

test("executePendingUndo gagal aman (fail-closed) tanpa mengirim fetch saat storage gagal menulis", async () => {
  const failingStorage: StorageLike = {
    getItem: () => null,
    setItem: () => { throw new Error("QuotaExceededError"); },
    removeItem: () => {},
  };
  let fetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls++;
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const fakeClient = { invalidateQueries: async () => {} };
  try {
    await assert.rejects(
      () => executePendingUndo(fakeClient, sampleRecord, failingStorage),
      (err: unknown) => err instanceof UndoStorageError && !isUncertainMutationError(err),
    );
    assert.equal(fetchCalls, 0, "Undo TIDAK boleh dikirim ke server bila localStorage gagal menyimpan");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("MotifCreate mengunci form dan memakai snapshot payload asli saat retry single motif", () => {
  const src = readFileSync(new URL("./src/components/inventory/motif-create.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("const singleLocked = !bulk && uncertain && !!singlePending"));
  assert.ok(src.includes("<fieldset disabled={submitting || singleLocked}"));
  assert.ok(src.includes("submitSave(singlePending)"));
});
