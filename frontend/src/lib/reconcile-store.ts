// Penyimpanan lokal (IndexedDB) untuk antrean foto Cocokkan Stok manual.
// Foto antrean disimpan sebagai thumbnail ringan di perangkat admin saja —
// tidak pernah diunggah ke katalog atau database production.
import { fitPhotoDimensions } from "./photo-upload.ts";

export const RECONCILE_DB_NAME = "gostock-reconcile";
export const RECONCILE_STORE_NAME = "sessions";
export const RECONCILE_SESSION_KEY = "current";
export const RECONCILE_MAX_SIDE = 960;
export const RECONCILE_JPEG_QUALITY = 0.78;

export type ReconcileItemStatus = "pending" | "checked" | "adjusted";

export interface ReconcilePendingRequest {
  productId: number;
  variantId: number;
  expectedPhysical: number;
  expectedSize: string;
  nextPhysical: number;
  body: string;
  key: string;
}

export interface ReconcileItem {
  id: string;
  fileName: string;
  photoBlob: Blob;
  status: ReconcileItemStatus;
  matchedProductId?: number;
  matchedMotifId?: number;
  matchedVariantId?: number;
  notedPhysical?: number;
  serverMovementId?: number;
  updatedAt: number;
  pendingRequest?: ReconcilePendingRequest;
}

export interface ReconcileSession {
  id: string;
  createdAt: number;
  updatedAt: number;
  items: ReconcileItem[];
}

export interface ReconcileProgress {
  total: number;
  done: number;
  pending: number;
  checked: number;
  adjusted: number;
  uncertain: number;
}

export function summarizeReconcileProgress(items: readonly Pick<ReconcileItem, "status" | "pendingRequest">[]): ReconcileProgress {
  let checked = 0;
  let adjusted = 0;
  let uncertain = 0;
  for (const item of items) {
    if (item.status === "checked") checked += 1;
    else if (item.status === "adjusted") adjusted += 1;
    if (item.pendingRequest) uncertain += 1;
  }
  const done = checked + adjusted;
  const total = items.length;
  return { total, done, pending: total - done, checked, adjusted, uncertain };
}

export function buildReconcileStockRequest(
  variant: { id: number; stock: number; size: string },
  nextPhysical: number,
) {
  return {
    reason: "koreksi" as const,
    changes: [
      {
        variant_id: variant.id,
        quantity: nextPhysical,
        expected_physical: variant.stock,
        expected_size: variant.size,
      },
    ],
  };
}

export function nextPendingItemId(items: readonly Pick<ReconcileItem, "id" | "status">[], currentId?: string): string | undefined {
  if (!items.length) return undefined;
  const start = currentId ? items.findIndex((item) => item.id === currentId) : -1;
  for (let offset = 1; offset <= items.length; offset += 1) {
    const candidate = items[(start + offset + items.length) % items.length];
    if (candidate.status === "pending" && candidate.id !== currentId) return candidate.id;
  }
  return undefined;
}

export function stampReconcileSession(session: ReconcileSession, items: ReconcileItem[]): ReconcileSession {
  return { ...session, updatedAt: Date.now(), items };
}

function makeItemId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function decodeImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Gagal membaca foto."));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function createReconcileThumbnail(file: File): Promise<Blob> {
  if (typeof document === "undefined") return file;
  try {
    const decoded = await decodeImage(file);
    try {
      const target = fitPhotoDimensions(decoded.width, decoded.height, RECONCILE_MAX_SIDE);
      if (target.width <= 0 || target.height <= 0) return file;
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", RECONCILE_JPEG_QUALITY),
      );
      if (!blob || blob.size === 0) return file;
      return blob;
    } finally {
      decoded.close();
    }
  } catch {
    return file;
  }
}

export async function createReconcileItems(
  files: readonly File[],
  onProgress?: (current: number, total: number) => void,
): Promise<ReconcileItem[]> {
  const items: ReconcileItem[] = [];
  const now = Date.now();
  for (let i = 0; i < files.length; i += 1) {
    onProgress?.(i + 1, files.length);
    const file = files[i];
    const photoBlob = await createReconcileThumbnail(file);
    items.push({
      id: makeItemId(),
      fileName: file.name || `Foto ${i + 1}`,
      photoBlob,
      status: "pending",
      updatedAt: now,
    });
  }
  return items;
}

function openReconcileDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Penyimpanan lokal foto (IndexedDB) tidak tersedia di browser ini."));
      return;
    }
    const request = indexedDB.open(RECONCILE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RECONCILE_STORE_NAME)) {
        request.result.createObjectStore(RECONCILE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Gagal membuka penyimpanan lokal foto."));
  });
}

export async function loadReconcileSession(): Promise<ReconcileSession | undefined> {
  const db = await openReconcileDB();
  try {
    return await new Promise<ReconcileSession | undefined>((resolve, reject) => {
      const tx = db.transaction(RECONCILE_STORE_NAME, "readonly");
      const req = tx.objectStore(RECONCILE_STORE_NAME).get(RECONCILE_SESSION_KEY);
      req.onsuccess = () => {
        const value = req.result as ReconcileSession | undefined;
        resolve(value && Array.isArray(value.items) ? value : undefined);
      };
      req.onerror = () => reject(req.error ?? new Error("Gagal memuat antrean foto."));
    });
  } finally {
    db.close();
  }
}

export async function saveReconcileSession(session: ReconcileSession): Promise<void> {
  const db = await openReconcileDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECONCILE_STORE_NAME, "readwrite");
      tx.objectStore(RECONCILE_STORE_NAME).put(session, RECONCILE_SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Gagal menyimpan antrean foto di perangkat."));
      tx.onabort = () => reject(tx.error ?? new Error("Penyimpanan antrean foto dibatalkan."));
    });
  } finally {
    db.close();
  }
}

export async function clearReconcileSession(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openReconcileDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECONCILE_STORE_NAME, "readwrite");
      tx.objectStore(RECONCILE_STORE_NAME).delete(RECONCILE_SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Gagal menghapus draft foto."));
    });
  } finally {
    db.close();
  }
}
