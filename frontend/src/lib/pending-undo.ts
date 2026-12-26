export const PENDING_UNDO_KEY = "gostock:pending-undo:v1";
const CHANGED_EVENT = "gostock:pending-undo-changed";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PendingUndoRecord {
  id: string; // Idempotency-Key yang dipakai ulang pada setiap percobaan ulang.
  kind: "product" | "motifs" | "stock";
  path: string;
  body: string;
  label: string;
  doneTitle: string;
  doneDetail?: string;
  productId: number;
  createdAt: number;
  uncertain?: boolean;
  lastError?: string;
}

const activeUndoIds = new Set<string>();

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

export function markPendingUndoActive(id: string, active: boolean) {
  if (active) activeUndoIds.add(id);
  else activeUndoIds.delete(id);
  notifyChanged();
}

export function isPendingUndoActive(id: string): boolean {
  return activeUndoIds.has(id);
}

function isValidRecord(value: unknown): value is PendingUndoRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === "string" && r.id.length > 0
    && (r.kind === "product" || r.kind === "motifs" || r.kind === "stock")
    && typeof r.path === "string" && r.path.startsWith("/api/products/")
    && typeof r.body === "string" && r.body.length > 0
    && typeof r.label === "string" && r.label.length > 0
    && typeof r.doneTitle === "string" && r.doneTitle.length > 0
    && typeof r.productId === "number" && Number.isSafeInteger(r.productId) && r.productId > 0
    && typeof r.createdAt === "number" && Number.isFinite(r.createdAt);
}

export function listPendingUndos(storage: StorageLike | undefined = defaultStorage()): PendingUndoRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PENDING_UNDO_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      storage.removeItem(PENDING_UNDO_KEY);
      return [];
    }
    return parsed.filter(isValidRecord);
  } catch {
    return [];
  }
}

function writeAll(records: PendingUndoRecord[], storage: StorageLike | undefined): boolean {
  if (!storage) return false;
  try {
    if (records.length === 0) storage.removeItem(PENDING_UNDO_KEY);
    else storage.setItem(PENDING_UNDO_KEY, JSON.stringify(records));
    notifyChanged();
    return true;
  } catch {
    return false;
  }
}

export function savePendingUndo(record: PendingUndoRecord, storage: StorageLike | undefined = defaultStorage()): boolean {
  const existing = listPendingUndos(storage).filter((item) => item.id !== record.id);
  return writeAll([...existing, record], storage);
}

export function markPendingUndoUncertain(
  id: string,
  lastError?: string,
  storage: StorageLike | undefined = defaultStorage(),
): boolean {
  const records = listPendingUndos(storage);
  let changed = false;
  const next = records.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return { ...item, uncertain: true, ...(lastError ? { lastError } : {}) };
  });
  return changed ? writeAll(next, storage) : false;
}

export function removePendingUndo(id: string, storage: StorageLike | undefined = defaultStorage()): boolean {
  const records = listPendingUndos(storage);
  const next = records.filter((item) => item.id !== id);
  if (next.length === records.length) return true;
  return writeAll(next, storage);
}

export function subscribePendingUndos(listener: () => void): () => void {
  if (typeof globalThis === "undefined" || typeof globalThis.addEventListener !== "function") {
    return () => {};
  }
  const onStorage = (event: Event) => {
    const key = (event as StorageEvent).key;
    if (key === PENDING_UNDO_KEY || key === null) listener();
  };
  globalThis.addEventListener(CHANGED_EVENT, listener);
  globalThis.addEventListener("storage", onStorage);
  return () => {
    globalThis.removeEventListener(CHANGED_EVENT, listener);
    globalThis.removeEventListener("storage", onStorage);
  };
}
