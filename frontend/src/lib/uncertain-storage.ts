import { apiRequest } from "../api/inventory.ts";

export const PENDING_MUTATIONS_KEY = "gostock:pending-mutations:v1";
const CHANGED_EVENT = "gostock:pending-mutations-changed";
const RESOLVED_EVENT = "gostock:pending-mutation-resolved";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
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
  verifiedNotFound?: boolean;
  dbMismatch?: boolean;
}

export type SavePendingResult =
  | { ok: true }
  | { ok: false; error: string };

export interface OperationStatusResponse {
  status: "committed" | "not_found";
  scope: string;
  key: string;
  db_instance_id: string;
}

export const STORAGE_UNAVAILABLE_MESSAGE =
  "Penyimpanan browser penuh atau diblokir. Transaksi belum dikirim agar tidak terjadi duplikasi.";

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

function notifyResolved(opId: string) {
  if (typeof globalThis !== "undefined" && typeof globalThis.dispatchEvent === "function" && typeof CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent(RESOLVED_EVENT, { detail: opId }));
  }
}

function isValidRecord(entry: unknown): entry is PendingMutationRecord {
  if (!entry || typeof entry !== "object") return false;
  const record = entry as PendingMutationRecord;
  return typeof record.opId === "string" && record.opId.length > 0
    && typeof record.scope === "string" && record.scope.length > 0
    && typeof record.kindLabel === "string"
    && typeof record.dbInstanceId === "string"
    && typeof record.createdAt === "number";
}

export function listPendingMutations(storage: StorageLike | undefined = defaultStorage()): PendingMutationRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PENDING_MUTATIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Pastikan format lama yang pernah menyimpan raw body langsung dibuang
    // field sensitifnya saat dibaca (tidak diteruskan ke UI/memory).
    return parsed
      .map((entry) => {
        if (!entry || typeof entry !== "object") return undefined;
        const rawEntry = entry as Record<string, unknown>;
        const opId = typeof rawEntry.opId === "string" ? rawEntry.opId
          : typeof rawEntry.key === "string" ? rawEntry.key : "";
        const scope = typeof rawEntry.scope === "string" ? rawEntry.scope : "";
        const kindLabel = typeof rawEntry.kindLabel === "string" ? rawEntry.kindLabel : "Transaksi sebelumnya";
        const dbInstanceId = typeof rawEntry.dbInstanceId === "string" ? rawEntry.dbInstanceId : "";
        const createdAt = typeof rawEntry.createdAt === "number" ? rawEntry.createdAt : 0;
        if (!opId || !scope || !createdAt) return undefined;
        const sanitized: PendingMutationRecord = {
          opId,
          scope,
          kindLabel,
          dbInstanceId,
          createdAt,
          ...(rawEntry.uncertain === true ? { uncertain: true } : {}),
          ...(rawEntry.verifiedNotFound === true ? { verifiedNotFound: true } : {}),
          ...(rawEntry.dbMismatch === true ? { dbMismatch: true } : {}),
        };
        return sanitized;
      })
      .filter(isValidRecord);
  } catch {
    return [];
  }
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
  const existing = listPendingMutations(storage).filter((entry) => entry.opId !== clean.opId);
  return writeAll([...existing, clean], storage);
}

export function updatePendingMutation(
  opId: string,
  patch: Partial<Pick<PendingMutationRecord, "uncertain" | "verifiedNotFound" | "dbMismatch">>,
  storage: StorageLike | undefined = defaultStorage(),
): SavePendingResult {
  const records = listPendingMutations(storage);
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
  updatePendingMutation(opId, { uncertain: true, verifiedNotFound: false }, storage);
}

export function removePendingMutation(
  scope: string,
  opId?: string,
  storage: StorageLike | undefined = defaultStorage(),
) {
  const records = listPendingMutations(storage);
  const removed = records.filter((entry) => entry.scope === scope && (opId === undefined || entry.opId === opId));
  const next = records.filter((entry) => {
    if (entry.scope !== scope) return true;
    return opId !== undefined && entry.opId !== opId;
  });
  if (next.length !== records.length) {
    writeAll(next, storage);
    for (const entry of removed) notifyResolved(entry.opId);
  }
}

export function hasBlockingPendingMutation(
  storage: StorageLike | undefined = defaultStorage(),
  excludeOpId?: string,
): boolean {
  return listPendingMutations(storage).some((entry) =>
    !entry.verifiedNotFound && (excludeOpId === undefined || entry.opId !== excludeOpId));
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

export function subscribePendingResolved(listener: (opId: string) => void): () => void {
  if (typeof globalThis === "undefined" || typeof globalThis.addEventListener !== "function") {
    return () => {};
  }
  const onResolved = (event: Event) => {
    const opId = (event as CustomEvent<string>).detail;
    if (typeof opId === "string") listener(opId);
  };
  globalThis.addEventListener(RESOLVED_EVENT, onResolved);
  return () => globalThis.removeEventListener(RESOLVED_EVENT, onResolved);
}

export function fetchDbInstanceId(signal?: AbortSignal) {
  return apiRequest<{ db_instance_id: string }>("/api/operations/instance", { signal });
}

export function fetchOperationStatus(scope: string, key: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ scope, key });
  return apiRequest<OperationStatusResponse>(`/api/operations/status?${params.toString()}`, { signal });
}
