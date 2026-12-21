import type { MotifVariantInput } from "@/api/motifs";

export const standardSizes = ["S", "M", "L", "XL", "All Size", "Jumbo"];
export const maxPhotosPerBatch = 24;
export const maxSizesPerMotif = 24;

export interface VariantDraft {
  size: string;
  stock: string;
  price: string;
}

export interface MotifDraft {
  id: number;
  name: string;
  photo?: File;
  variants: VariantDraft[];
  customSizes: boolean;
}

export function inventoryInteger(text: string): number | undefined {
  const normalized = text.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(normalized)) return;
  const value = Number(normalized.replaceAll(".", ""));
  if (Number.isSafeInteger(value) && value >= 0 && value <= 2_000_000_000) return value;
}

export function normalizeSize(text: string) {
  return text.trim().replace(/\s+/g, " ");
}

export function sameSize(first: string, second: string) {
  return normalizeSize(first).toLowerCase() === normalizeSize(second).toLowerCase();
}

export function toggleSize(sizes: string[], size: string) {
  if (sizes.some((selected) => sameSize(selected, size))) return sizes.filter((selected) => !sameSize(selected, size));
  if (sameSize(size, "All Size")) return ["All Size"];
  return [...sizes.filter((selected) => !sameSize(selected, "All Size")), size];
}

export function applySizes(variants: VariantDraft[], sizes: string[]) {
  return sizes.map((size) => variants.find((variant) => sameSize(variant.size, size)) ?? { size, stock: "", price: "" });
}

export function readMotifDraft(draft: MotifDraft, batchPrice: number | null) {
  const variants: MotifVariantInput[] = [];
  let stock = 0;
  let error = draft.variants.length === 0 ? "Pilih minimal satu ukuran." : undefined;
  for (const variant of draft.variants) {
    const quantity = inventoryInteger(variant.stock);
    const ownPrice = variant.price.trim() ? inventoryInteger(variant.price) : batchPrice;
    if (quantity === undefined) error ??= `Isi stok fisik ${variant.size}. Gunakan 0 jika ukuran tersebut habis.`;
    if (ownPrice === undefined || (ownPrice !== null && ownPrice <= 0)) error ??= `Harga jual ukuran ${variant.size} harus lebih dari Rp0.`;
    stock += quantity ?? 0;
    variants.push({ size: variant.size, price: ownPrice ?? null, stock: quantity ?? 0 });
  }
  if (stock === 0) error ??= "Isi minimal 1 pcs stok fisik untuk motif baru.";
  return { variants, stock, error };
}

export function hasRemovedInput(row: MotifDraft, sizes: string[]) {
  return row.variants.some((variant) =>
    (variant.stock !== "" || variant.price !== "") && !sizes.some((size) => sameSize(size, variant.size)));
}
