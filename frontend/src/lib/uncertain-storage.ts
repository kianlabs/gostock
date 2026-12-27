import { apiRequest } from "../api/inventory.ts";

export const PENDING_MUTATIONS_KEY = "gostock:pending-mutations:v1";
const CHANGED_EVENT = "gostock:pending-mutations-changed";
const RESOLVED_EVENT = "gostock:pending-mutation-resolved";
const STORAGE_LOCK = "gostock:pending-mutations-lock";
const RESOLVED_STORAGE_KEY = "gostock:terminal-operation:v1";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type OperationOutcome = "committed" | "aborted";

export interface ResolvedEventDetail {
  opId: string;
  outcome: OperationOutcome;
  orderId?: number;
}

// Hanya metadata opaq tanpa payload pribadi (nominal, catatan, nama, alamat,
// nomor HP, referensi tidak pernah disimpan di localStorage — EXT006-PRIV).
export interface PendingMutationRecord {
  opId: string;
  scope: string;
  kindLabel: string;
  dbInstanceId: string;
  createdAt: number;
  uncertain?: boolean;
  dbMismatch?: boolean;
  legacyUnmapped?: boolean;
}

export type SavePendingResult =
  | { ok: true }
  | { ok: false; error: string };

export interface OperationReconcileResponse {
  status: "committed" | "aborted" | "db_mismatch";
  scope: string;
  key: string;
  db_instance_id: string;
  order_id?: number;
}

export const STORAGE_UNAVAILABLE_MESSAGE =
  "Penyimpanan browser penuh atau diblokir. Transaksi belum dikirim agar tidak terjadi duplikasi.";

export const LOCK_UNAVAILABLE_MESSAGE =
  "Browser belum mendukung penguncian transaksi lintas tab. Gunakan browser terbaru; transaksi belum dikirim.";

export const PENDING_BLOCKED_MESSAGE =
  "Ada transaksi sebelumnya yang belum terkonfirmasi. Periksa status server di banner pemulihan sebelum mencatat transaksi baru.";

const activeKeys = new Set<string>();
let currentDbInstanceId = "";

export function setCurrentDbInstanceId(id: string) {
  currentDbInstanceId = id;
}

export function getCurrentDbInstanceId(): string {
  return currentDbInstanceId;
}

export function markPendingActive(opId: string, active: boolean) {
  if (active) activeKeys.add(opId);
  else activeKeys.delete(opId);
  notifyChanged();
}

export function isPendingActive(opId: string): boolean {
  return activeKeys.has(opId);
}

function defaultStorage(): StorageLike | undefined {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function notifyChanged() {
  if (typeof globalThis !== "undefined" && typeof globalThis.dispatchEvent === "function" && typeof Event === "function") {
    globalThis.dispatchEvent(new Event(CHANGED_EVENT));
  }
}

function notifyResolved(opId: string, outcome: OperationOutcome, orderId?: number) {
  const detail: ResolvedEventDetail = { opId, outcome, ...(Number.isSafeInteger(orderId) && orderId! > 0 ? { orderId } : {}) };
  if (typeof globalThis !== "undefined" && typeof globalThis.dispatchEvent === "function" && typeof CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent<ResolvedEventDetail>(RESOLVED_EVENT, { detail }));
  }
  // Opaque terminal outcome is sent to other tabs via a storage event;
  // no payload is needed. BroadcastChannel is a fallback if this write fails.
  try {
    const storage = defaultStorage();
    if (storage) {
      storage.setItem(RESOLVED_STORAGE_KEY, JSON.stringify(detail));
      return;
    }
  } catch { /* other-tab notification fallback below */ }
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(RESOLVED_EVENT);
    channel.postMessage(detail);
    channel.close();
  }
}

// Hanya petakan scope lama yang sudah terverifikasi ke scope kanonik backend.
// Scope lama yang tidak dikenal tidak boleh ditebak agar tidak memicu false abort.
function mapLegacyScope(scope: string): { scope: string; mapped: boolean } {
  if (scope === "order:create") return { scope: "orders:create", mapped: true };
  if (scope === "payment-account:create") return { scope: "payments:account:create", mapped: true };
  if (scope === "finance:manual" || scope.startsWith("finance:correction:")) return { scope, mapped: true };
  if (scope === "synergy:store:create" || scope === "synergy:bulk-deduction" || scope === "synergy:settlement") {
    return { scope, mapped: true };
  }
  if (/^synergy:settlement:\d+$/.test(scope)) return { scope: "synergy:settlement", mapped: true };
  const synergyItem = /^synergy:item:(\d+)(?::[a-z_]+)?$/.exec(scope);
  if (synergyItem) return { scope: `synergy:item:${synergyItem[1]}`, mapped: true };
  const orderAction = /^order:\/api\/orders\/(\d+)\/actions(?::[a-z_]+)?$/.exec(scope);
  if (orderAction) return { scope: `orders:action:${orderAction[1]}`, mapped: true };
  if (scope === "orders:create" || /^orders:action:\d+$/.test(scope) || scope === "payments:account:create" || /^synergy:item:\d+$/.test(scope)) {
    return { scope, mapped: true };
  }
  return { scope, mapped: false };
}

function sanitizeRawArray(parsed: unknown[]): { records: PendingMutationRecord[]; dirty: boolean } {
  let dirty = false;
  const records: PendingMutationRecord[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") {
      dirty = true;
      continue;
    }
    const rawEntry = entry as Record<string, unknown>;
    const hasLegacyFields = "body" in rawEntry || "label" in rawEntry || "path" in rawEntry
      || "method" in rawEntry || "key" in rawEntry || "deviceId" in rawEntry
      || "verifiedNotFound" in rawEntry;
    if (hasLegacyFields) dirty = true;

    const opId = typeof rawEntry.opId === "string" ? rawEntry.opId
      : typeof rawEntry.key === "string" ? rawEntry.key : "";
    const rawScope = typeof rawEntry.scope === "string" ? rawEntry.scope : "";
    const createdAt = typeof rawEntry.createdAt === "number" ? rawEntry.createdAt : 0;
    if (!opId || !rawScope || !createdAt) {
      dirty = true;
      continue;
    }
    const mappedScope = hasLegacyFields ? mapLegacyScope(rawScope) : { scope: rawScope, mapped: true };
    if (mappedScope.scope !== rawScope) dirty = true;
    const sanitized: PendingMutationRecord = {
      opId,
      scope: mappedScope.scope,
      kindLabel: typeof rawEntry.kindLabel === "string" && !hasLegacyFields ? rawEntry.kindLabel : "Transaksi sebelumnya",
      dbInstanceId: typeof rawEntry.dbInstanceId === "string" ? rawEntry.dbInstanceId : "",
      createdAt,
      ...(rawEntry.uncertain === true ? { uncertain: true } : {}),
      ...(rawEntry.dbMismatch === true ? { dbMismatch: true } : {}),
      ...((rawEntry.legacyUnmapped === true || !mappedScope.mapped) ? { legacyUnmapped: true } : {}),
    };
    records.push(sanitized);
  }
  return { records, dirty };
}

function writeAll(records: PendingMutationRecord[], storage: StorageLike | undefined): SavePendingResult {
  if (!storage) {
    return { ok: false, error: STORAGE_UNAVAILABLE_MESSAGE };
  }
  try {
    if (records.length === 0) storage.removeItem(PENDING_MUTATIONS_KEY);
    else storage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify(records));
    notifyChanged();
    return { ok: true };
  } catch {
    return { ok: false, error: STORAGE_UNAVAILABLE_MESSAGE };
  }
}

// EXT006-PRIV: bersihkan byte legacy sensitif langsung di localStorage,
// termasuk saat pengguna sedang logout atau terkunci di layar PIN.
export function sanitizePendingStorage(storage: StorageLike | undefined = defaultStorage()): PendingMutationRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PENDING_MUTATIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      storage.removeItem(PENDING_MUTATIONS_KEY);
      return [];
    }
    const { records, dirty } = sanitizeRawArray(parsed);
    if (dirty) {
      try {
        if (records.length === 0) storage.removeItem(PENDING_MUTATIONS_KEY);
        else storage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify(records));
      } catch {
        // Tetap kembalikan objek yang sudah disanitasi walau tulis ulang gagal.
      }
    }
    return records;
  } catch {
    return [];
  }
}

export function listPendingMutations(storage: StorageLike | undefined = defaultStorage()): PendingMutationRecord[] {
  return sanitizePendingStorage(storage);
}

export function savePendingMutation(
  record: { opId: string; scope: string; kindLabel: string; dbInstanceId?: string; createdAt?: number },
  storage: StorageLike | undefined = defaultStorage(),
): SavePendingResult {
  if (!storage) {
    return { ok: false, error: STORAGE_UNAVAILABLE_MESSAGE };
  }
  const clean: PendingMutationRecord = {
    opId: record.opId,
    scope: record.scope,
    kindLabel: record.kindLabel,
    dbInstanceId: record.dbInstanceId ?? currentDbInstanceId,
    createdAt: record.createdAt ?? Date.now(),
  };
  const existing = sanitizePendingStorage(storage).filter((entry) => entry.opId !== clean.opId);
  return writeAll([...existing, clean], storage);
}

export function updatePendingMutation(
  opId: string,
  patch: Partial<Pick<PendingMutationRecord, "uncertain" | "dbMismatch" | "legacyUnmapped">>,
  storage: StorageLike | undefined = defaultStorage(),
): SavePendingResult {
  const records = sanitizePendingStorage(storage);
  let changed = false;
  const next = records.map((entry) => {
    if (entry.opId !== opId) return entry;
    changed = true;
    return { ...entry, ...patch };
  });
  if (!changed) return { ok: true };
  return writeAll(next, storage);
}

export function markPendingUncertain(
  opId: string,
  storage: StorageLike | undefined = defaultStorage(),
) {
  updatePendingMutation(opId, { uncertain: true }, storage);
}

export function removePendingMutation(
  scope: string,
  opId?: string,
  outcome?: OperationOutcome,
  storage: StorageLike | undefined = defaultStorage(),
  orderId?: number,
) {
  const records = sanitizePendingStorage(storage);
  const removed = records.filter((entry) => entry.scope === scope && (opId === undefined || entry.opId === opId));
  const next = records.filter((entry) => {
    if (entry.scope !== scope) return true;
    return opId !== undefined && entry.opId !== opId;
  });
  if (next.length !== records.length) {
    const saved = writeAll(next, storage);
    if (!saved.ok) return saved;
    if (outcome) {
      for (const entry of removed) notifyResolved(entry.opId, outcome, orderId);
    }
  }
  return { ok: true } as const;
}

// Atomic read/check/write across tabs in the same browser origin. A browser
// without Web Locks is not allowed to start a new durable financial mutation.
export async function reservePendingMutation(
  record: Parameters<typeof savePendingMutation>[0],
): Promise<SavePendingResult> {
  try {
    if (typeof navigator === "undefined" || !navigator.locks) {
      return { ok: false, error: LOCK_UNAVAILABLE_MESSAGE };
    }
    if (!currentDbInstanceId) {
      const result = await fetchDbInstanceId();
      if (!result.db_instance_id) return { ok: false, error: STORAGE_UNAVAILABLE_MESSAGE };
      setCurrentDbInstanceId(result.db_instance_id);
    }
    return await navigator.locks.request(STORAGE_LOCK, { ifAvailable: true }, (lock) => {
      if (!lock) return { ok: false, error: PENDING_BLOCKED_MESSAGE } as const;
      const storage = defaultStorage();
      if (!storage) return { ok: false, error: STORAGE_UNAVAILABLE_MESSAGE } as const;
      // Check readability explicitly: the UI snapshot intentionally hides storage errors.
      storage.getItem(PENDING_MUTATIONS_KEY);
      if (hasBlockingPendingMutation(storage)) return { ok: false, error: PENDING_BLOCKED_MESSAGE } as const;
      return savePendingMutation(record, storage);
    });
  } catch {
    return { ok: false, error: STORAGE_UNAVAILABLE_MESSAGE };
  }
}

// Terminal cleanup uses the same lock as acquisition. On unsupported browsers
// recovery is still available, but new durable writes are disabled above.
export async function changePendingStorage<T>(update: () => T): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(STORAGE_LOCK, update);
  }
  return update();
}

export function hasBlockingPendingMutation(
  storage: StorageLike | undefined = defaultStorage(),
): boolean {
  return sanitizePendingStorage(storage).length > 0;
}

export function subscribePendingMutations(listener: () => void): () => void {
  if (typeof globalThis === "undefined" || typeof globalThis.addEventListener !== "function") {
    return () => {};
  }
  const onStorage = (event: Event) => {
    if ((event as StorageEvent).key === PENDING_MUTATIONS_KEY || (event as StorageEvent).key === null) {
      listener();
    }
  };
  globalThis.addEventListener(CHANGED_EVENT, listener);
  globalThis.addEventListener("storage", onStorage);
  return () => {
    globalThis.removeEventListener(CHANGED_EVENT, listener);
    globalThis.removeEventListener("storage", onStorage);
  };
}

export function subscribePendingResolved(listener: (detail: ResolvedEventDetail) => void): () => void {
  if (typeof globalThis === "undefined" || typeof globalThis.addEventListener !== "function") {
    return () => {};
  }
  const deliver = (detail: ResolvedEventDetail) => {
    if (detail && typeof detail.opId === "string" && (detail.outcome === "committed" || detail.outcome === "aborted")) {
      listener(detail);
    }
  };
  const onResolved = (event: Event) => deliver((event as CustomEvent<ResolvedEventDetail>).detail);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== RESOLVED_STORAGE_KEY || !event.newValue) return;
    try { deliver(JSON.parse(event.newValue) as ResolvedEventDetail); } catch { /* invalid metadata */ }
  };
  const channel = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel(RESOLVED_EVENT) : undefined;
  if (channel) channel.onmessage = (event: MessageEvent<ResolvedEventDetail>) => deliver(event.data);
  globalThis.addEventListener(RESOLVED_EVENT, onResolved);
  globalThis.addEventListener("storage", onStorage);
  return () => {
    globalThis.removeEventListener(RESOLVED_EVENT, onResolved);
    globalThis.removeEventListener("storage", onStorage);
    channel?.close();
  };
}

export function fetchDbInstanceId(signal?: AbortSignal) {
  return apiRequest<{ db_instance_id: string }>("/api/operations/instance", { signal });
}

export function reconcileOperation(
  scope: string,
  key: string,
  dbInstanceId?: string,
  signal?: AbortSignal,
) {
  return apiRequest<OperationReconcileResponse>("/api/operations/reconcile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scope, key, db_instance_id: dbInstanceId || undefined }),
    signal,
  });
}

// Permintaan dari database lain (misalnya setelah pemulihan backup) tidak boleh
// dikirim ulang. Kuncinya ditutup di database sekarang agar kiriman yang
// terlambat pun ditolak, lalu draft lokal boleh dilepas.
export async function retireForeignRequest(scope: string, key: string, currentDbInstanceId: string) {
  const outcome = await reconcileOperation(scope, key, currentDbInstanceId);
  if (outcome.status !== "aborted" && outcome.status !== "committed") throw new Error("Permintaan lama belum dapat dilepas. Coba lagi.");
}

// Sanitasi segera saat bundle dimuat (termasuk sebelum login / layar PIN).
sanitizePendingStorage();
