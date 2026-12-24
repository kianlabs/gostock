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

function formatSizeList(sizes: readonly string[]): string {
  if (sizes.length === 0) return "";
  if (sizes.length === 1) return sizes[0];
  if (sizes.length === 2) return `${sizes[0]} dan ${sizes[1]}`;
  return `${sizes.slice(0, -1).join(", ")}, dan ${sizes[sizes.length - 1]}`;
}

// Format caption per foto persis gaya promosi harian Mamah:
// contoh "Ready size L dan XL", "Ready size XL", atau "Ready All Size".
export function sharePhotoCaption(item: ShareCandidate): string {
  const sizes = item.sizes.map((size) => size.size);
  if (sizes.length === 1 && sizes[0].toLowerCase() === "all size") {
    return "Ready All Size";
  }
  return `Ready size ${formatSizeList(sizes)}`;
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
