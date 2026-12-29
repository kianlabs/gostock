import { formatRupiah } from "../components/catalog/catalog-format.ts";
import type { Product } from "../types/product.ts";

// Bagikan manual ke WhatsApp lewat share sheet bawaan HP. Tidak ada bot,
// API WhatsApp, atau kirim otomatis: Mama memilih grup dan menekan kirim
// sendiri. Hanya stok sendiri yang ready dan punya foto valid.
export const MAX_SHARE_PHOTOS = 10;
export const MAX_SHARE_DIMENSION = 1080;
export const MAX_SHARE_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_SHARE_TOTAL_BYTES = 20 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface ShareCandidate {
  productId: number;
  motifId: number;
  productName: string;
  motifName: string;
  photoUrl: string;
  thumbnailUrl?: string;
  ready: number;
  sizes: { size: string; ready: number; price: number }[];
}

export interface ShareBatch {
  index: number;
  total: number;
  items: ShareCandidate[];
  key: string;
}

export function candidateSnapshotKey(item: ShareCandidate): string {
  return `${item.motifId}:${item.productName}:${item.motifName}:${item.photoUrl}:${item.ready}:${item.sizes.map((s) => `${s.size}=${s.ready}@${s.price}`).join(",")}`;
}

export function selectAllReadyIds(candidates: readonly ShareCandidate[]): Set<number> {
  return new Set(candidates.map((item) => item.motifId));
}

export function toggleModelSelection(
  current: ReadonlySet<number>,
  modelItems: readonly ShareCandidate[],
): Set<number> {
  const next = new Set(current);
  const allChosen = modelItems.length > 0 && modelItems.every((item) => next.has(item.motifId));
  for (const item of modelItems) {
    if (allChosen) next.delete(item.motifId);
    else next.add(item.motifId);
  }
  return next;
}

// Re-validasi pilihan terhadap katalog terbaru: hanya motif ready > 0 berfoto valid
// yang dipertahankan dalam urutan katalog, sekaligus melapor jumlah motif yang habis.
export function reconcileSelectedWithCatalog(
  selectedIds: ReadonlySet<number>,
  candidates: readonly ShareCandidate[],
): { valid: ShareCandidate[]; validIds: Set<number>; removedCount: number } {
  const valid = candidates.filter((item) => selectedIds.has(item.motifId));
  const validIds = new Set(valid.map((item) => item.motifId));
  let removedCount = 0;
  for (const id of selectedIds) {
    if (!validIds.has(id)) removedCount++;
  }
  return { valid, validIds, removedCount };
}

// Pastikan hasil refetch katalog benar-benar sukses sebelum menyiapkan foto.
// Jika refetch gagal (mis. HTTP 503 / jaringan putus), JANGAN fallback ke cache lama.
export function extractFreshCatalog(refreshed: {
  status?: string;
  isError?: boolean;
  error?: unknown;
  data?: Product[];
}): Product[] {
  if (
    refreshed.isError ||
    refreshed.status === "error" ||
    refreshed.error != null ||
    !Array.isArray(refreshed.data)
  ) {
    const detail = refreshed.error instanceof Error && refreshed.error.message
      ? ` (${refreshed.error.message})`
      : "";
    throw new Error(`Gagal mengecek stok terbaru${detail}. Foto tidak disiapkan dari cache lama — tekan Coba Lagi.`);
  }
  return refreshed.data;
}

// Bagi daftar pilihan (mendukung 100+ foto) menjadi antrean batch maks 10 foto
// sambil mempertahankan urutan katalog & snapshot key per batch.
export function chunkShareBatches(
  selected: readonly ShareCandidate[],
  batchSize = MAX_SHARE_PHOTOS,
): ShareBatch[] {
  if (selected.length === 0 || batchSize <= 0) return [];
  const total = Math.ceil(selected.length / batchSize);
  const batches: ShareBatch[] = [];
  for (let i = 0; i < total; i++) {
    const items = selected.slice(i * batchSize, (i + 1) * batchSize);
    batches.push({
      index: i,
      total,
      items,
      key: items.map(candidateSnapshotKey).join("|"),
    });
  }
  return batches;
}

// Slot tetap ditentukan oleh ID pilihan awal, bukan array ready yang dapat
// berubah sewaktu admin lain menjual barang. Foto yang sudah dibuka tidak
// masuk ulang ke slot yang masih memiliki foto belum dibuka.
export interface StableShareBatch extends ShareBatch {
  queueId: string;
  ordinal: number;
  opened: boolean;
}
export function stableShareBatches(
  selectedIds: ReadonlySet<number>, candidates: readonly ShareCandidate[],
  openedIds: ReadonlySet<number>, batchSize = MAX_SHARE_PHOTOS,
): StableShareBatch[] {
  if (batchSize <= 0) return [];
  const ids = [...selectedIds];
  const byId = new Map(candidates.map((candidate) => [candidate.motifId, candidate]));
  const groups: Omit<StableShareBatch, "index" | "total">[] = [];
  for (let start = 0; start < ids.length; start += batchSize) {
    const slot = ids.slice(start, start + batchSize);
    const ready = slot.flatMap((id) => byId.has(id) ? [byId.get(id)!] : []);
    if (!ready.length) continue;
    const unopened = ready.filter(({ motifId }) => !openedIds.has(motifId));
    const items = unopened.length ? unopened : ready;
    groups.push({
      queueId: slot.join(","), ordinal: start / batchSize,
      items, opened: unopened.length === 0,
      key: items.map(candidateSnapshotKey).join("|"),
    });
  }
  return groups.map((group, index) => ({ ...group, index, total: groups.length }));
}

export function shareCandidates(products: readonly Product[]): ShareCandidate[] {
  const result: ShareCandidate[] = [];
  for (const product of products) {
    for (const motif of product.motifs) {
      const photoUrl = motif.image_url?.trim() ?? "";
      // Hanya foto tersimpan di server sendiri: URL luar bisa gagal diambil
      // (CORS) dan tidak bisa dipastikan milik katalog ini.
      if (!photoUrl.startsWith("/api/photos/")) continue;
      const sizes = motif.variants
        .filter((variant) => variant.available > 0)
        .map((variant) => ({ size: variant.size, ready: variant.available, price: variant.price }));
      const ready = sizes.reduce((sum, item) => sum + item.ready, 0);
      if (ready <= 0) continue;
      result.push({
        productId: product.id,
        motifId: motif.id,
        productName: product.name,
        motifName: motif.name,
        photoUrl,
        thumbnailUrl: motif.thumbnail_url?.trim() || undefined,
        ready,
        sizes,
      });
    }
  }
  return result;
}

function formatShortPrice(price: number): string {
  if (price >= 1000 && price % 1000 === 0) return String(price / 1000);
  return formatRupiah(price);
}

// Teks penutup terpisah setelah semua foto motif terkirim:
// contoh "Deva Set Palazo harga 85" (satu baris per model).
export function shareCaption(selected: readonly ShareCandidate[]): string {
  if (selected.length === 0) return "";
  const byProduct = new Map<string, Set<number>>();
  for (const item of selected) {
    const prices = byProduct.get(item.productName) ?? new Set<number>();
    for (const size of item.sizes) prices.add(size.price);
    byProduct.set(item.productName, prices);
  }
  const lines: string[] = [];
  for (const [productName, priceSet] of byProduct) {
    const sorted = [...priceSet].sort((a, b) => a - b);
    const priceText = sorted.length === 1
      ? formatShortPrice(sorted[0])
      : `${formatShortPrice(sorted[0])}–${formatShortPrice(sorted[sorted.length - 1])}`;
    lines.push(`${productName} harga ${priceText}`);
  }
  return lines.join("\n");
}

export function shareFileName(item: ShareCandidate): string {
  const slug = `${item.productName}-${item.motifName}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || `motif-${item.motifId}`;
  return `${slug}.jpg`;
}

export function resizedDimensions(width: number, height: number, max = MAX_SHARE_DIMENSION) {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export type SharePlan = "files-with-caption" | "files-only" | "caption-only" | "fallback";

interface ShareNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
}

// Sebagian browser (termasuk Safari lama) menerima file tapi membuang
// caption, jadi rencana diputuskan dari canShare, bukan ditebak.
export function sharePlan(nav: ShareNavigator, files: readonly File[], caption: string): SharePlan {
  if (!nav.share) return "fallback";
  const can = (data: ShareData) => {
    try {
      return nav.canShare ? nav.canShare(data) : true;
    } catch {
      return false;
    }
  };
  if (files.length > 0 && caption && can({ files: [...files], text: caption })) return "files-with-caption";
  if (files.length > 0 && can({ files: [...files] })) return "files-only";
  if (caption && can({ text: caption })) return "caption-only";
  return "fallback";
}

async function prepareOne(item: ShareCandidate, signal?: AbortSignal): Promise<File> {
  const response = await fetch(item.photoUrl, { credentials: "same-origin", signal });
  if (!response.ok) throw new Error(`Foto ${item.motifName} gagal diambil (${response.status}).`);
  const blob = await response.blob();
  if (!ALLOWED_MIME.has(blob.type)) {
    throw new Error(`Foto ${item.motifName} bukan format gambar yang didukung.`);
  }
  // Kecilkan ke maks 1080px JPEG supaya ringan di memori iPhone dan
  // WhatsApp; bila decode gagal, pakai asli selama ukurannya wajar.
  try {
    const bitmap = await createImageBitmap(blob);
    try {
      const { width, height } = resizedDimensions(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas tidak tersedia");
      context.drawImage(bitmap, 0, 0, width, height);
      const resized = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.82),
      );
      if (!resized) throw new Error("foto gagal dikecilkan");
      if (resized.size > MAX_SHARE_FILE_BYTES) {
        throw new Error(`Foto ${item.motifName} masih terlalu besar setelah dikecilkan.`);
      }
      return new File([resized], shareFileName(item), { type: "image/jpeg" });
    } finally {
      bitmap.close();
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("terlalu besar")) throw error;
    if (blob.size > MAX_SHARE_FILE_BYTES) {
      throw new Error(`Foto ${item.motifName} terlalu besar untuk dibagikan.`, { cause: error });
    }
    const extension = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
    return new File([blob], shareFileName(item).replace(/\.jpg$/, `.${extension}`), { type: blob.type });
  }
}

// Foto disiapkan lebih dulu (fetch + resize bisa lama) supaya tombol
// Bagikan bisa memanggil navigator.share langsung saat ditekan; Safari
// menolak share yang tidak lagi dalam gestur pengguna.
export async function prepareShareFiles(
  selected: readonly ShareCandidate[],
  signal?: AbortSignal,
): Promise<File[]> {
  if (selected.length === 0) throw new Error("Pilih minimal satu foto dulu.");
  if (selected.length > MAX_SHARE_PHOTOS) {
    throw new Error(`Maksimal ${MAX_SHARE_PHOTOS} foto sekali bagikan.`);
  }
  const files: File[] = [];
  let total = 0;
  for (const item of selected) {
    const file = await prepareOne(item, signal);
    total += file.size;
    if (total > MAX_SHARE_TOTAL_BYTES) {
      throw new Error("Total foto terlalu besar. Kurangi pilihan lalu coba lagi.");
    }
    files.push(file);
  }
  return files;
}
