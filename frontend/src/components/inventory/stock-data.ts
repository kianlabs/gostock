import { formatRupiah } from "@/components/catalog/catalog-format";
import type { Motif } from "@/types/product";

export function summarizeStock(motif: Motif) {
  return motif.variants.reduce((summary, variant) => ({
    physical: summary.physical + variant.stock,
    ready: summary.ready + variant.available,
    keep: summary.keep + variant.reserved,
  }), { physical: 0, ready: 0, keep: 0 });
}

export function formatPriceRange(motif: Motif, fallback: number) {
  if (!motif.variants.length) return formatRupiah(fallback);
  const prices = motif.variants.map((variant) => variant.price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return low === high ? formatRupiah(low) : `${formatRupiah(low)} – ${formatRupiah(high)}`;
}

export function quantityValue(value: string) {
  const clean = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(clean)) return undefined;
  const number = Number(clean.replaceAll(".", ""));
  return Number.isSafeInteger(number) && number >= 0 && number <= 2_000_000_000 ? number : undefined;
}
