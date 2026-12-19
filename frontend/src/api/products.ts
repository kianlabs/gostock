import type { Product } from "@/types/product";

export const productsQueryKey = ["products"] as const;

export class ProductValidationError extends Error {}

export async function fetchProducts(): Promise<Product[]> {
  const response = await fetch("/api/products");
  if (response.status === 401) window.dispatchEvent(new Event("gostock:session-expired"));
  if (!response.ok) {
    throw new Error(`Failed to fetch products: ${response.status}`);
  }
  const products: Product[] = await response.json();
  return products;
}

export interface ProductInput {
  name: string;
  price: number;
  photo?: File;
}

export function productForm({ name, price, photo }: ProductInput): Pick<RequestInit, "body" | "headers"> {
  if (photo) {
    const body = new FormData();
    body.set("data", JSON.stringify({ name, price }));
    body.set("photo_0", photo);
    return { body };
  }
  return {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, price }),
  };
}

export async function createProduct(input: ProductInput): Promise<Product> {
  const response = await fetch("/api/products", {
    method: "POST",
    ...productForm(input),
    signal: AbortSignal.timeout(input.photo ? 90_000 : 15_000),
  });

  if (response.status === 401) window.dispatchEvent(new Event("gostock:session-expired"));
  if (response.status === 400 || response.status === 413 || response.status === 503) {
    const body = await response.json().catch(() => null);
    const error = body?.error;
    if (error === "product name is required") throw new ProductValidationError("Nama model wajib diisi.");
    if (error === "product price must be greater than zero") throw new ProductValidationError("Harga dasar harus lebih dari nol.");
    throw new ProductValidationError(typeof error === "string" ? error : "Periksa kembali isian model.");
  }

  if (response.status !== 201) throw new Error(`Create product returned ${response.status}`);
  const product: Product = await response.json();
  if (!Number.isSafeInteger(product?.id) || product.id <= 0 ||
    product.name !== input.name || product.price !== input.price || !Array.isArray(product.motifs)) {
    throw new Error("Invalid create product response");
  }
  return product;
}
