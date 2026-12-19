import type { Product } from "@/types/product";

export function getModelReady(product: Product): number {
  let totalReady = 0;

  for (const motif of product.motifs) {
    for (const variant of motif.variants) {
      totalReady += variant.available;
    }
  }
  return totalReady;
}
