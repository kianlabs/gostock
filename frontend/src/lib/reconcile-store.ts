// Penyimpanan lokal (IndexedDB) untuk antrean foto Cocokkan Stok manual.
// Foto antrean disimpan sebagai thumbnail ringan di perangkat admin saja —
// tidak pernah diunggah ke katalog atau database production.
import type { Product } from "../types/product.ts";
import type { PendingUndoRecord } from "./pending-undo.ts";
import { fitPhotoDimensions } from "./photo-upload.ts";

export const RECONCILE_DB_NAME = "gostock-reconcile";
export const RECONCILE_STORE_NAME = "sessions";
export const RECONCILE_SESSION_KEY = "current";
const ITEM_STORE = "items";
const CHANNEL = "gostock-reconcile-change";
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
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
  dbInstanceId?: string;
}

export interface ReconcileItem {
  id: string;
  revision: number;
  fileName: string;
  photoBlob: Blob;
  status: ReconcileItemStatus;
  matchedProductId?: number;
  matchedMotifId?: number;
  matchedVariantId?: number;
  // Ukuran motif ini yang sudah dicek atau dikoreksi dari foto yang sama.
  checkedVariantIds?: number[];
  notedPhysical?: number;
  serverMovementId?: number;
  updatedAt: number;
  pendingRequest?: ReconcilePendingRequest;
}

export interface MissingStockChange {
  variant_id: number;
  quantity: number;
  expected_physical: number;
  expected_reserved: number;
  expected_size: string;
}
export interface MissingStockLine {
  motifId: number;
  motifName: string;
  photoUrl?: string;
  size: string;
  ready: number;
  change: MissingStockChange;
}
export interface MissingStockRequest {
  productId: number;
  productName: string;
  key: string;
  body: string;
  dbInstanceId: string;
  count: number;
  readyRemoved: number;
}
// Bukti mutasi dari server. Endpoint undo memakainya untuk menolak pembatalan
// bila stok, Keep, atau riwayat ukuran mana pun sudah berubah sesudahnya.
export interface MissingStockUndo {
  productId: number;
  productName: string;
  readyRemoved: number;
  dbInstanceId: string;
  record: PendingUndoRecord;
}
// Foto yang dipilih tetapi belum masuk antrean. Selama masih ada, daftar WA
// belum terbukti lengkap sehingga koreksi motif habis diblokir.
export interface FailedPhoto {
  id: string;
  fileName: string;
}
export interface ReconcileSession {
  id: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  items: ReconcileItem[];
  missingPending?: MissingStockRequest;
  completedModels?: number[];
  missingUndo?: MissingStockUndo;
  failedPhotos?: FailedPhoto[];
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
  variant: { id: number; stock: number; size: string; reserved?: number },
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
        ...(variant.reserved !== undefined ? { expected_reserved: variant.reserved } : {}),
      },
    ],
  };
}

// A photo represents a motif, not every size. Never infer that another
// size of a matched motif is absent from the WhatsApp list.
export function missingStockLines(product: Product, matchedMotifIds: ReadonlySet<number>): MissingStockLine[] {
  if (!matchedMotifIds.size) return [];
  return product.motifs.filter((motif) => !matchedMotifIds.has(motif.id)).flatMap((motif) =>
    motif.variants.filter((variant) => variant.stock > variant.reserved).map((variant) => ({
      motifId: motif.id, motifName: motif.name, size: variant.size,
      photoUrl: (motif.thumbnail_url || motif.image_url || "").trim() || undefined,
      ready: variant.stock - variant.reserved,
      change: { variant_id: variant.id, quantity: variant.reserved, expected_physical: variant.stock,
        expected_reserved: variant.reserved, expected_size: variant.size },
    })),
  );
}

// Foto yang sudah dipasangkan adalah satu-satunya bukti bahwa motifnya muncul
// di WA. Menghapusnya akan membuat motif itu terhitung "tidak muncul".
export function isMatchEvidence(item: Pick<ReconcileItem, "status" | "matchedMotifId">): boolean {
  return item.status !== "pending" || item.matchedMotifId !== undefined;
}

// Ukuran yang sudah selesai untuk motif foto ini. Draft lama hanya mencatat satu.
export function checkedSizes(item: Pick<ReconcileItem, "status" | "matchedVariantId" | "checkedVariantIds">): number[] {
  if (item.checkedVariantIds) return item.checkedVariantIds;
  return item.status !== "pending" && item.matchedVariantId !== undefined ? [item.matchedVariantId] : [];
}

export function withCheckedSize(item: ReconcileItem, motifId: number | undefined, variantId: number): number[] {
  const before = item.matchedMotifId === motifId ? checkedSizes(item) : [];
  return [...new Set([...before, variantId])];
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

function makeItemId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function decodeImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* Safari may decode via HTMLImageElement instead. */ }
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
  if (!file.size || file.size > MAX_SOURCE_BYTES) throw new Error("Ukuran foto tidak valid (maksimal 20 MB).");
  try {
    const decoded = await decodeImage(file);
    try {
      const target = fitPhotoDimensions(decoded.width, decoded.height, RECONCILE_MAX_SIDE);
      if (target.width <= 0 || target.height <= 0) throw new Error("Foto tidak valid.");
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Kompresi foto tidak tersedia.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", RECONCILE_JPEG_QUALITY),
      );
      if (!blob || blob.size === 0) throw new Error("Kompresi foto gagal.");
      return blob;
    } finally {
      decoded.close();
    }
  } catch {
    throw new Error(`Foto "${file.name}" tidak dapat dibaca. Simpan sebagai JPG atau PNG, lalu coba lagi.`);
  }
}

export async function createReconcileItems(
  files: readonly File[],
  onProgress?: (current: number, total: number) => void,
): Promise<{ items: ReconcileItem[]; failed: FailedPhoto[] }> {
  const items: ReconcileItem[] = [];
  const failed: FailedPhoto[] = [];
  const now = Date.now();
  for (let i = 0; i < files.length; i += 1) {
    onProgress?.(i + 1, files.length);
    const file = files[i];
    let photoBlob: Blob;
    try {
      photoBlob = await createReconcileThumbnail(file);
    } catch {
      failed.push({ id: makeItemId(), fileName: file.name || `Foto ${i + 1}` });
      continue;
    }
    items.push({
      id: makeItemId(),
      revision: 0,
      fileName: file.name || `Foto ${i + 1}`,
      photoBlob,
      status: "pending",
      updatedAt: now,
    });
  }
  return { items, failed };
}

type SessionMeta = Omit<ReconcileSession, "items"> & { itemIds: string[] };
type StoredPhoto = { photoBytes: ArrayBuffer; photoMime: string } | { photoBlob: Blob };
type StoredItem = Omit<ReconcileItem, "photoBlob"> & StoredPhoto;
function materializeItem(row: StoredItem): ReconcileItem {
  if ("photoBytes" in row) {
    const { photoBytes, photoMime, ...item } = row;
    return { ...item, photoBlob: new Blob([photoBytes], { type: photoMime }) };
  }
  return row;
}
function storedPhoto(row: StoredItem): StoredPhoto {
  return "photoBytes" in row
    ? { photoBytes: row.photoBytes, photoMime: row.photoMime }
    : { photoBlob: row.photoBlob };
}
const metadata = ({ items, ...rest }: ReconcileSession): SessionMeta => ({ ...rest, itemIds: items.map(({ id }) => id) });

function openReconcileDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Penyimpanan lokal foto (IndexedDB) tidak tersedia di browser ini."));
      return;
    }
    const request = indexedDB.open(RECONCILE_DB_NAME, 2);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Tutup tab GoStock lama, lalu buka ulang Cocokkan Stok."));
    };
    request.onupgradeneeded = () => {
      if (blocked) { request.transaction?.abort(); return; }
      const db = request.result;
      const sessions = db.objectStoreNames.contains(RECONCILE_STORE_NAME)
        ? request.transaction!.objectStore(RECONCILE_STORE_NAME)
        : db.createObjectStore(RECONCILE_STORE_NAME);
      // Migrasi atomik dari satu record lama. Foto, progres DAN pendingRequest tetap utuh.
      const items = db.createObjectStore(ITEM_STORE, { keyPath: "id" });
      const old = sessions.get(RECONCILE_SESSION_KEY);
      old.onsuccess = () => {
        const legacy = old.result as ReconcileSession | undefined;
        if (!legacy || !Array.isArray(legacy.items)) return;
        const migrated = { ...legacy, revision: 0, items: legacy.items.map((item) => ({ ...item, revision: 0 })) };
        for (const item of migrated.items) items.put(item);
        sessions.put(metadata(migrated), RECONCILE_SESSION_KEY);
      };
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Gagal membuka penyimpanan lokal foto."));
  });
}

function notifySessionChanged() {
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(CHANNEL);
      channel.postMessage("changed");
      channel.close();
    } catch { /* IDB transaction remains canonical even if broadcasting is unavailable. */ }
  }
}

export function subscribeReconcileSession(onChange: () => void): () => void {
  let channel: BroadcastChannel | undefined;
  try {
    if (typeof BroadcastChannel !== "undefined") { channel = new BroadcastChannel(CHANNEL); channel.onmessage = onChange; }
  } catch { /* Transaction guard plus visibility refresh work without BroadcastChannel. */ }
  const onVisible = () => { if (document.visibilityState === "visible") onChange(); };
  document.addEventListener("visibilitychange", onVisible);
  return () => { channel?.close(); document.removeEventListener("visibilitychange", onVisible); };
}

// Setiap perubahan menaikkan revisi, jadi snapshot dengan id dan revisi yang
// sama pasti identik. Foto tidak perlu dibaca ulang hanya untuk mengubah status.
let snapshot: ReconcileSession | undefined;

// Satu transaksi lintas tab: read snapshot terbaru, validasi, lalu tulis hanya
// baris foto yang berubah. IndexedDB menserialisasi transaksi readwrite ini.
// Tidak ada await jaringan di dalam transaksi atau penimpaan snapshot UI lama.
async function sessionTransaction(
  change?: (current: ReconcileSession | undefined) => ReconcileSession | undefined,
  newPhotos?: ReadonlyMap<string, StoredPhoto>,
): Promise<ReconcileSession | undefined> {
  const db = await openReconcileDB();
  try {
    const result = await new Promise<ReconcileSession | undefined>((resolve, reject) => {
      const tx = db.transaction([RECONCILE_STORE_NAME, ITEM_STORE], change ? "readwrite" : "readonly");
      const sessions = tx.objectStore(RECONCILE_STORE_NAME);
      const items = tx.objectStore(ITEM_STORE);
      const meta = sessions.get(RECONCILE_SESSION_KEY);
      let result: ReconcileSession | undefined;
      let failure: unknown;
      const guarded = (work: () => void) => () => {
        try { work(); }
        catch (error) { failure = error; tx.abort(); }
      };
      const process = (cached?: ReconcileSession, rows: StoredItem[] = []) => {
        const record = meta.result as SessionMeta | undefined;
        const byId = new Map((cached?.items ?? rows.map(materializeItem)).map((item) => [item.id, item]));
        let current = cached;
        if (record && !cached) {
          const { itemIds, ...rest } = record;
          const ordered = itemIds.map((id) => {
            const item = byId.get(id);
            if (!item) throw new Error("Antrean foto tidak lengkap. Jangan hapus draft; muat ulang.");
            return item;
          });
          current = { ...rest, items: ordered };
        }
        result = change ? change(current) : current;
        if (!change) return;
        if (!result) {
          sessions.delete(RECONCILE_SESSION_KEY);
          items.clear();
        } else {
          const nextIds = new Set(result.items.map(({ id }) => id));
          for (const old of byId.values()) if (!nextIds.has(old.id)) items.delete(old.id);
          for (const item of result.items) {
            if (byId.get(item.id) === item) continue;
            // WebKit can reject storing Blob/File (even for small images).
            // Convert new imports before opening this transaction; old v1
            // blobs are preserved without re-encoding or losing retry data.
            const { photoBlob, ...fields } = item;
            const put = (photo: StoredPhoto | undefined) => {
              if (!photo || ("photoBytes" in photo && photo.photoBytes.byteLength !== photoBlob.size)) throw new Error("Data foto tidak lengkap.");
              items.put({ ...fields, ...photo });
            };
            if (!byId.has(item.id)) { put(newPhotos?.get(item.id)); continue; }
            const row = items.get(item.id) as IDBRequest<StoredItem | undefined>;
            row.onsuccess = guarded(() => put(row.result && storedPhoto(row.result)));
          }
          sessions.put(metadata(result), RECONCILE_SESSION_KEY);
        }
      };
      meta.onsuccess = guarded(() => {
        const record = meta.result as SessionMeta | undefined;
        if (record && snapshot?.id === record.id && snapshot.revision === record.revision) { process(snapshot); return; }
        const rows = items.getAll() as IDBRequest<StoredItem[]>;
        rows.onsuccess = guarded(() => process(undefined, rows.result));
      });
      tx.oncomplete = () => { snapshot = result; resolve(result); };
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Penyimpanan antrean foto dibatalkan."));
      tx.onerror = (event) => {
        const request = event.target as IDBRequest | null;
        reject(failure ?? request?.error ?? tx.error ?? new Error("Gagal menyimpan antrean foto."));
      };
    });
    if (change) notifySessionChanged();
    return result;
  } finally { db.close(); }
}

const changedSession = (session: ReconcileSession, items: ReconcileItem[]): ReconcileSession =>
  ({ ...session, revision: session.revision + 1, updatedAt: Date.now(), items });

function requireSession(current: ReconcileSession | undefined, id: string): ReconcileSession {
  if (!current || current.id !== id) throw new Error("Sesi foto berubah di tab lain. Buka ulang antrean.");
  return current;
}

function requireNoMissingPending(session: ReconcileSession) {
  if (session.missingPending) throw new Error("Selesaikan koreksi motif habis yang belum terkonfirmasi dulu.");
}
export type ReconcileItemGuard = { revision: number } | { pendingKey: string };

export function requireItemGuard(item: ReconcileItem, guard: ReconcileItemGuard) {
  if ("pendingKey" in guard) {
    if (item.pendingRequest?.key !== guard.pendingKey) throw new Error("Permintaan ini sudah berubah di tab lain. Periksa antrean.");
  } else if (item.revision !== guard.revision || item.pendingRequest) {
    throw new Error("Foto ini sudah berubah atau masih menunggu koreksi di tab lain. Periksa antrean.");
  }
}

export function loadReconcileSession() { return sessionTransaction(); }

// Dicatat sebelum foto diproses: bila aplikasi tertutup di tengah impor, foto
// yang belum masuk tetap diketahui setelah dibuka lagi.
export function beginPhotoImport(sessionId: string | undefined, photos: FailedPhoto[]) {
  return sessionTransaction((current) => {
    if (sessionId) current = requireSession(current, sessionId);
    if (current) {
      requireNoMissingPending(current);
      return { ...changedSession(current, current.items), failedPhotos: [...(current.failedPhotos ?? []), ...photos] };
    }
    const now = Date.now();
    return { id: makeItemId(), revision: 0, createdAt: now, updatedAt: now, items: [], failedPhotos: photos };
  });
}

export const newFailedPhoto = (file: File, index: number): FailedPhoto =>
  ({ id: makeItemId(), fileName: file.name || `Foto ${index + 1}` });

// Pernyataan eksplisit pengguna bahwa daftar tetap lengkap tanpa foto gagal.
// Hanya foto yang ditampilkan saat konfirmasi yang dilepas.
export function confirmPhotosComplete(sessionId: string, photoIds: readonly string[]) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    requireNoMissingPending(session);
    const failedPhotos = (session.failedPhotos ?? []).filter(({ id }) => !photoIds.includes(id));
    if (!session.items.length && !failedPhotos.length) return undefined;
    return { ...changedSession(session, session.items), failedPhotos };
  });
}

// attempted: catatan impor yang diselesaikan oleh proses ini; failed kembali dicatat.
export async function appendReconcileItems(
  sessionId: string | undefined, added: ReconcileItem[],
  attempted: readonly string[] = [], failed: readonly FailedPhoto[] = [],
) {
  const newPhotos = new Map<string, StoredPhoto>();
  for (const item of added) newPhotos.set(item.id, { photoBytes: await item.photoBlob.arrayBuffer(), photoMime: item.photoBlob.type });
  return sessionTransaction((current) => {
    if (sessionId) current = requireSession(current, sessionId);
    const failedPhotos = [...(current?.failedPhotos ?? []).filter(({ id }) => !attempted.includes(id)), ...failed];
    if (current) { requireNoMissingPending(current); return { ...changedSession(current, [...current.items, ...added]), failedPhotos }; }
    const now = Date.now();
    return { id: makeItemId(), revision: 0, createdAt: now, updatedAt: now, items: added, failedPhotos };
  }, newPhotos);
}

export function updateReconcileItem(
  sessionId: string, itemId: string, guard: ReconcileItemGuard,
  update: (item: ReconcileItem) => ReconcileItem,
) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    requireNoMissingPending(session);
    const item = session.items.find(({ id }) => id === itemId);
    if (!item) throw new Error("Foto sudah dihapus di tab lain.");
    requireItemGuard(item, guard);
    const next = { ...update(item), revision: item.revision + 1 };
    return changedSession(session, session.items.map((entry) => entry.id === itemId ? next : entry));
  });
}

export function removeReconcileItem(sessionId: string, itemId: string, revision: number) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    requireNoMissingPending(session);
    const item = session.items.find(({ id }) => id === itemId);
    if (!item) throw new Error("Foto sudah dihapus di tab lain.");
    requireItemGuard(item, { revision });
    if (isMatchEvidence(item)) throw new Error("Foto ini bukti motif yang sudah dicocokkan dan disimpan sampai sesi selesai.");
    const remaining = session.items.filter(({ id }) => id !== itemId);
    return remaining.length || session.failedPhotos?.length ? changedSession(session, remaining) : undefined;
  });
}

export function clearReconcileSession(sessionId: string, revision: number) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    requireNoMissingPending(session);
    if (session.items.some((item) => item.pendingRequest)) throw new Error("Masih ada koreksi belum terkonfirmasi.");
    if (session.revision !== revision) throw new Error("Antrean berubah di tab lain. Periksa kembali sebelum mengakhiri.");
    return undefined;
  });
}

export function reserveMissingStock(sessionId: string, revision: number, request: MissingStockRequest) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    requireNoMissingPending(session);
    if (session.failedPhotos?.length) throw new Error("Masih ada foto yang gagal diimpor. Impor ulang atau konfirmasi daftar foto lengkap dulu.");
    if (session.revision !== revision || session.items.some((item) => item.status === "pending" || item.pendingRequest) ||
        !session.items.some((item) => item.matchedProductId === request.productId && item.matchedMotifId) ||
        session.completedModels?.includes(request.productId)) {
      throw new Error("Antrean berubah atau model sudah selesai. Periksa ulang.");
    }
    return { ...changedSession(session, session.items), missingPending: request };
  });
}

export function settleMissingStock(sessionId: string, key: string, committed: boolean, undo?: MissingStockUndo) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    const pending = session.missingPending;
    if (!pending || pending.key !== key) throw new Error("Koreksi model sudah berubah di tab lain.");
    const completedModels = committed
      ? [...new Set([...(session.completedModels ?? []), pending.productId])]
      : session.completedModels;
    return { ...changedSession(session, session.items), missingPending: undefined, completedModels,
      missingUndo: committed ? undo : session.missingUndo };
  });
}

// Setelah koreksi dibatalkan, model kembali dapat ditinjau. Bila server menolak
// pembatalan, tawaran undo dicabut tetapi model tetap berstatus selesai.
export function settleMissingUndo(sessionId: string, recordId: string, undone: boolean) {
  return sessionTransaction((current) => {
    const session = requireSession(current, sessionId);
    const undo = session.missingUndo;
    if (undo?.record.id !== recordId) return session;
    return { ...changedSession(session, session.items), missingUndo: undefined,
      completedModels: undone ? session.completedModels?.filter((id) => id !== undo.productId) : session.completedModels };
  });
}
