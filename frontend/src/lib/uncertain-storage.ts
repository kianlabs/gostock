import { apiRequest } from "../api/inventory.ts";

export const PENDING_MUTATIONS_KEY = "gostock:pending-mutations:v1";
const CHANGED_EVENT = "gostock:pending-mutations-changed";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PendingMutationRecord {
  scope: string;
  label: string;
  path: string;
  method: "POST";
  body: unknown;
  key: string;
  deviceId?: string;
  createdAt: number;
  uncertain?: boolean;
}

// Melacak kiriman yang masih aktif di runtime JS ini agar banner pemulihan
// tidak berkedip saat permintaan normal sedang berlangsung, tetapi langsung
// muncul apabila halaman dimuat ulang atau tab tertutup di tengah jalan.
const activeKeys = new Set<string>();

export function markPendingActive(key: string, active: boolean) {
  if (active) activeKeys.add(key);
  else activeKeys.delete(key);
  notifyChanged();
}

export function isPendingActive(key: string): boolean {
  return activeKeys.has(key);
}

function defaultStorage(): StorageLike | undefined {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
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

export function listPendingMutations(storage: StorageLike | undefined = defaultStorage()): PendingMutationRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PENDING_MUTATIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is PendingMutationRecord =>
      !!entry && typeof entry === "object"
      && typeof (entry as PendingMutationRecord).scope === "string"
      && typeof (entry as PendingMutationRecord).label === "string"
      && typeof (entry as PendingMutationRecord).path === "string"
      && (entry as PendingMutationRecord).method === "POST"
      && typeof (entry as PendingMutationRecord).key === "string"
      && typeof (entry as PendingMutationRecord).createdAt === "number");
  } catch {
    return [];
  }
}

function writeAll(records: PendingMutationRecord[], storage: StorageLike | undefined) {
  if (!storage) return;
  try {
    if (records.length === 0) storage.removeItem(PENDING_MUTATIONS_KEY);
    else storage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify(records));
  } catch {
    // Penyimpanan browser penuh/terblokir tidak boleh mematahkan kiriman aktif.
  }
  notifyChanged();
}

export function savePendingMutation(
  record: PendingMutationRecord,
  storage: StorageLike | undefined = defaultStorage(),
) {
  const existing = listPendingMutations(storage).filter((entry) => entry.key !== record.key);
  writeAll([...existing, record], storage);
}

export function markPendingUncertain(
  key: string,
  storage: StorageLike | undefined = defaultStorage(),
) {
  const records = listPendingMutations(storage);
  let changed = false;
  const next = records.map((entry) => {
    if (entry.key !== key || entry.uncertain) return entry;
    changed = true;
    return { ...entry, uncertain: true };
  });
  if (changed) writeAll(next, storage);
}

export function removePendingMutation(
  scope: string,
  key?: string,
  storage: StorageLike | undefined = defaultStorage(),
) {
  const records = listPendingMutations(storage);
  const next = records.filter((entry) => {
    if (entry.scope !== scope) return true;
    return key !== undefined && entry.key !== key;
  });
  if (next.length !== records.length) writeAll(next, storage);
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

export function replayPendingMutation(record: PendingMutationRecord, signal?: AbortSignal) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": record.key,
  };
  if (record.deviceId) headers["X-Device-ID"] = record.deviceId;
  return apiRequest<unknown>(record.path, {
    method: record.method,
    headers,
    body: JSON.stringify(record.body),
    signal,
  });
}
