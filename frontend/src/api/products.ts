import type { MotifVariantInput } from "./motifs";
import { inventoryRequest, InventoryRequestError } from "./inventory";
import type { Product } from "@/types/product";

export const productsQueryKey = ["products"] as const;

export class ProductValidationError extends Error {}

export function fetchProducts(signal?: AbortSignal): Promise<Product[]> {
  return inventoryRequest<Product[]>("/api/products", { signal }, 15_000);
}

export interface ProductInput {
  name: string;
  price: number;
  photo?: File;
  motifs?: { name: string; variants: MotifVariantInput[]; photo: File }[];
}

export function productForm({ name, price, photo, motifs }: ProductInput, expected?: Pick<Product, "name" | "price" | "image_url">): Pick<RequestInit, "body" | "headers"> {
  const initial_motifs = motifs?.map(({ name, variants }) => ({
    name,
    variants: variants.map(({ size, price, stock }) => ({ size, price, stock })),
  }));
  const expectedPayload = expected ? { name: expected.name, price: expected.price, image_url: expected.image_url } : undefined;
  const data = JSON.stringify({ name, price, expected: expectedPayload, initial_motifs });
  if (photo || motifs) {
    const body = new FormData();
    body.set("data", new Blob([data], { type: "application/json" }), "");
    if (motifs) motifs.forEach((item, index) => body.set(`photo_${index}`, item.photo));
    else if (photo) body.set("photo_0", photo);
    return { body };
  }
  return {
    headers: { "Content-Type": "application/json" },
    body: data,
  };
}

export async function createProduct(input: ProductInput, key: string): Promise<Product> {
  let product: Product;
  try {
    const form = productForm(input);
    product = await inventoryRequest<Product>(
      "/api/products",
      { method: "POST", ...form, headers: { ...form.headers, "Idempotency-Key": key } },
      input.motifs || input.photo ? 90_000 : 15_000,
    );
  } catch (error) {
    if (error instanceof InventoryRequestError && (error.status === 400 || error.status === 413)) {
      throw new ProductValidationError(error.message || "Periksa kembali isian model.");
    }
    throw error;
  }
  if (!Number.isSafeInteger(product?.id) || product.id <= 0 ||
    product.name !== input.name || product.price !== input.price || !Array.isArray(product.motifs) ||
    (input.motifs && product.motifs.length !== input.motifs.length)) {
    throw new Error("Respons pembuatan model tidak valid.");
  }
  return product;
}
