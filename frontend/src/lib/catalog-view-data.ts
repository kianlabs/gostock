import { summarizeStock } from "@/components/inventory/stock-data";
import type { CatalogMotif, MotifSizeQuick } from "@/components/catalog/motif-card";
import type { MotifDetail } from "@/components/catalog/motif-detail-screen";
import type { StockSummary } from "@/components/catalog/motif-gallery-screen";
import type { CatalogModel } from "@/components/catalog/model-card";
import type { Motif, Product } from "@/types/product";
import {
  compareModelNames,
  isLowOrOutReady,
  LOW_STOCK_READY_THRESHOLD,
  sortProductsAZ,
  summarizeModelStock,
} from "./stock-ux";

export { compareModelNames, isLowOrOutReady, LOW_STOCK_READY_THRESHOLD, sortProductsAZ };

function getPhoto(motif: Motif | undefined, alt: string, thumbnail = true) {
  const src = ((thumbnail && motif?.thumbnail_url) || motif?.image_url)?.trim();
  return src ? { src, alt } : undefined;
}

export function toCatalogModel(product: Product): CatalogModel {
  const { ready, keep, attentionCount, lowStockCount } = summarizeModelStock(product);
  const firstMotifWithPhoto = product.motifs.find((motif) => (motif.thumbnail_url || motif.image_url).trim());
  const photo = firstMotifWithPhoto
    ? getPhoto(firstMotifWithPhoto, "", true)
    : product.motifs.length > 0 && product.image_url
      ? { src: product.image_url, alt: "" }
      : undefined;
  return {
    id: product.id,
    name: product.name,
    price: product.price,
    motifCount: product.motifs.length,
    ready,
    keep,
    attentionCount,
    lowStockCount,
    photo,
  };
}

export function toMotifGallery(product: Product) {
  const summary: StockSummary = { physical: 0, keep: 0, ready: 0 };
  const motifs = product.motifs.map((motif): CatalogMotif => {
    const stock = summarizeStock(motif);
    summary.physical += stock.physical;
    summary.keep += stock.keep;
    summary.ready += stock.ready;

    const [variant] = motif.variants;
    let stockControl: CatalogMotif["stockControl"];
    if (motif.variants.length === 1) {
      stockControl = { kind: "stepper", size: variant.size, physical: variant.stock };
    } else if (motif.variants.length > 1) {
      stockControl = { kind: "adjust", size: motif.variants.map(({ size }) => size).join(", ") };
    }

    const sizes: MotifSizeQuick[] = motif.variants.map((variant) => ({
      id: variant.id,
      size: variant.size,
      physical: variant.stock,
      keep: variant.reserved,
      ready: variant.available,
    }));

    return {
      id: motif.id,
      name: motif.name,
      price: motif.variants.length ? Math.min(...motif.variants.map(({ price }) => price)) : product.price,
      physical: stock.physical,
      ready: stock.ready,
      keep: stock.keep,
      sizes,
      photo: getPhoto(motif, ""),
      stockControl,
    };
  });
  return { summary, motifs };
}

export function toMotifDetail(product: Product, motif: Motif): MotifDetail {
  const alt = `Foto promosi ${product.name} · ${motif.name}`;
  const fullPhoto = getPhoto(motif, alt, false) ?? (product.motifs.length === 1 && product.image_url ? { src: product.image_url, alt } : undefined);
  const previewPhoto = getPhoto(motif, alt, true) ?? fullPhoto;
  return {
    modelName: product.name,
    motifName: motif.name,
    price: motif.variants.length ? Math.min(...motif.variants.map(({ price }) => price)) : product.price,
    ready: summarizeStock(motif).ready,
    photo: fullPhoto,
    previewPhoto,
    sizes: motif.variants.map((variant) => ({
      id: variant.id,
      size: variant.size,
      price: variant.price,
      physical: variant.stock,
      keep: variant.reserved,
      ready: variant.available,
    })),
  };
}
