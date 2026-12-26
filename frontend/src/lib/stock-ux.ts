import type { Product } from "../types/product.ts";

export const LOW_STOCK_READY_THRESHOLD = 2;

export function isLowOrOutReady(ready: number): boolean {
  return ready <= LOW_STOCK_READY_THRESHOLD;
}

export function compareModelNames(a: Pick<Product, "id" | "name">, b: Pick<Product, "id" | "name">): number {
  const byName = a.name.localeCompare(b.name, "id-ID", { sensitivity: "base", numeric: true });
  return byName !== 0 ? byName : a.id - b.id;
}

export function sortProductsAZ(products: readonly Product[]): Product[] {
  return [...products].sort(compareModelNames);
}

export function summarizeModelStock(product: Product) {
  let ready = 0;
  let keep = 0;
  let attentionCount = 0;
  let lowStockCount = 0;
  for (const motif of product.motifs) {
    let motifReady = 0;
    for (const variant of motif.variants) {
      ready += variant.available;
      keep += variant.reserved;
      motifReady += variant.available;
    }
    if (isLowOrOutReady(motifReady)) {
      attentionCount += 1;
      if (motifReady > 0) lowStockCount += 1;
    }
  }
  return { ready, keep, attentionCount, lowStockCount };
}
