import type { Motif, Variant } from "@/types/product";
import { inventoryRequest } from "./inventory";

export interface MotifVariantInput {
  size: string;
  price: number | null;
  stock: number;
}

export interface NewMotif {
  name: string;
  variants: MotifVariantInput[];
  photo?: File;
  model_photo_url?: string;
}

function motifPath(productId: number, motifId?: number) {
  const path = `/api/products/${productId}/motifs`;
  return motifId === undefined ? path : `${path}/${motifId}`;
}

export function createMotifs(productId: number, motifs: NewMotif[], key: string) {
  const body = new FormData();
  body.set("data", JSON.stringify(motifs.map(({ name, variants, model_photo_url }) => ({ name, variants, model_photo_url }))));
  motifs.forEach(({ photo }, index) => {
    if (photo) body.set(`photo_${index}`, photo);
  });
  return inventoryRequest<Motif[]>(motifPath(productId), {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body,
  });
}

export function updateMotif(productId: number, motifId: number, name: string, expected: Pick<Motif, "name" | "image_url">, photo?: File) {
  const body = new FormData();
  body.set("data", JSON.stringify({ name, expected }));
  if (photo) body.set("photo_0", photo);
  return inventoryRequest(motifPath(productId, motifId), { method: "PATCH", body });
}

export function saveMotifVariant(productId: number, motifId: number, input: Omit<MotifVariantInput, "stock"> & { stock?: number; expected?: Variant }, variantId?: number) {
  const path = `${motifPath(productId, motifId)}/variants`;
  return inventoryRequest<Variant>(variantId === undefined ? path : `${path}/${variantId}`, {
    method: variantId === undefined ? "POST" : "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function deleteMotifVariant(productId: number, motifId: number, variant: Variant) {
  return inventoryRequest(`${motifPath(productId, motifId)}/variants/${variant.id}?expected_size=${encodeURIComponent(variant.size)}`, { method: "DELETE" });
}

export function previewMotifs(productId: number, motifs: NewMotif[]) {
  return inventoryRequest<{ motifs: number; stock: number }>(`${motifPath(productId)}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(motifs.map(({ name, variants, model_photo_url }) => ({ name, variants, model_photo_url }))),
  });
}
