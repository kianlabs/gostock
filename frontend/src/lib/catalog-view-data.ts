import type { CatalogMotif } from "@/components/catalog/motif-card";
import type { MotifDetail } from "@/components/catalog/motif-detail-screen";
import type { StockSummary } from "@/components/catalog/motif-gallery-screen";
import type { CatalogModel } from "@/components/catalog/model-card";
import { getModelReady } from "@/lib/catalog-stock";
import type { Motif, Product } from "@/types/product";

function getPhoto(motif: Motif | undefined, alt: string, thumbnail = true) {
  const src = ((thumbnail && motif?.thumbnail_url) || motif?.image_url)?.trim();
  return src ? { src, alt } : undefined;
}

function getMotifStock(motif: Motif): StockSummary {
  const summary = { physical: 0, keep: 0, ready: 0 };
  for (const variant of motif.variants) {
    summary.physical += variant.stock;
    summary.keep += variant.reserved;
    summary.ready += variant.available;
  }
  return summary;
}

export function toCatalogModel(product: Product): CatalogModel {
  return {
    id: product.id,
    name: product.name,
    motifCount: product.motifs.length,
    ready: getModelReady(product),
    photo: product.image_url ? { src: product.image_url, alt: "" } : getPhoto(product.motifs.find((motif) => motif.image_url.trim()), ""),
  };
}

export function toMotifGallery(product: Product) {
  const summary: StockSummary = { physical: 0, keep: 0, ready: 0 };
  const motifs = product.motifs.map((motif): CatalogMotif => {
    const stock = getMotifStock(motif);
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

    return {
      id: motif.id,
      name: motif.name,
      price: motif.variants.length ? Math.min(...motif.variants.map(({ price }) => price)) : product.price,
      ready: stock.ready,
      keep: stock.keep,
      photo: getPhoto(motif, ""),
      stockControl,
    };
  });
  return { summary, motifs };
}

export function toMotifDetail(product: Product, motif: Motif): MotifDetail {
  return {
    modelName: product.name,
    motifName: motif.name,
    price: motif.variants.length ? Math.min(...motif.variants.map(({ price }) => price)) : product.price,
    ready: getMotifStock(motif).ready,
    photo: getPhoto(motif, `Foto promosi ${product.name} · ${motif.name}`, false),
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
