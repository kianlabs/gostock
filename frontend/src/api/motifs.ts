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

function motifData(motifs: NewMotif[]) {
  return JSON.stringify(motifs.map(({ name, variants, model_photo_url }) => ({
    name,
    variants: variants.map(({ size, price, stock }) => ({ size, price, stock })),
    model_photo_url,
  })));
}

export function createMotifs(productId: number, motifs: NewMotif[], key: string) {
  const body = new FormData();
  body.set("data", new Blob([motifData(motifs)], { type: "application/json" }), "");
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
  const expectedPayload = { name: expected.name, image_url: expected.image_url };
  body.set("data", new Blob([JSON.stringify({ name, expected: expectedPayload })], { type: "application/json" }), "");
  if (photo) body.set("photo_0", photo);
  return inventoryRequest(motifPath(productId, motifId), { method: "PATCH", body });
}

export function saveMotifVariant(productId: number, motifId: number, input: Omit<MotifVariantInput, "stock"> & { stock?: number; expected?: Pick<Variant, "size" | "price" | "uses_default_price" | "stock"> }, variantId?: number) {
  const path = `${motifPath(productId, motifId)}/variants`;
  const payload = {
    size: input.size,
    price: input.price,
    ...(input.stock !== undefined ? { stock: input.stock } : {}),
    ...(input.expected ? {
      expected: {
        size: input.expected.size,
        price: input.expected.price,
        uses_default_price: input.expected.uses_default_price,
        stock: input.expected.stock,
      },
    } : {}),
  };
  return inventoryRequest<Variant>(variantId === undefined ? path : `${path}/${variantId}`, {
    method: variantId === undefined ? "POST" : "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function previewMotifs(productId: number, motifs: NewMotif[]) {
  return inventoryRequest<{ motifs: number; stock: number }>(`${motifPath(productId)}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: motifData(motifs),
  });
}
