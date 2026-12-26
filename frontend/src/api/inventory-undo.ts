import type { QueryClient } from "@tanstack/react-query";
import { dashboardKey } from "@/api/dashboard";
import { apiRequest, generateRequestKey, isInventoryConflict } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";
import type { StockChangeReceipt } from "@/components/inventory/stock-api";
import { emitToast } from "@/lib/toast";
import type { Motif, Product } from "@/types/product";

function invalidateCatalogState(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: productsQueryKey }),
    queryClient.invalidateQueries({ queryKey: dashboardKey }),
    queryClient.invalidateQueries({ queryKey: ["stock-history"] }),
  ]);
}

export function undoCreatedProduct(product: Product, key: string) {
  return apiRequest<void>(`/api/products/${product.id}/undo`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({
      name: product.name,
      price: product.price,
      image_url: product.image_url,
    }),
  }, 15_000);
}

export function undoCreatedMotifs(productId: number, motifs: readonly Motif[], key: string) {
  return apiRequest<void>(`/api/products/${productId}/motifs/undo`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({
      motifs: motifs.map((motif) => ({
        id: motif.id,
        name: motif.name,
        image_url: motif.image_url,
        variants: motif.variants.map((variant) => ({
          id: variant.id,
          size: variant.size,
          price: variant.price,
          stock: variant.stock,
        })),
      })),
    }),
  }, 15_000);
}

export function undoStockChanges(productId: number, receipts: readonly StockChangeReceipt[], key: string) {
  return apiRequest<{ updated: number }>(`/api/products/${productId}/stock/undo`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ changes: receipts }),
  }, 15_000);
}

export function emitUndoProductToast(queryClient: QueryClient, product: Product) {
  const key = generateRequestKey();
  emitToast({
    title: `${product.name} disimpan`,
    detail: "Salah input? Ketuk Batalkan.",
    durationMs: 10_000,
    action: {
      label: "Batalkan",
      pendingLabel: "Membatalkan…",
      retryLabel: "Coba lagi",
      run: async () => {
        try {
          await undoCreatedProduct(product, key);
          await invalidateCatalogState(queryClient);
          if (window.location.hash.startsWith(`#/stok/${product.id}`)) {
            window.location.replace("#/stok");
          }
          return { doneTitle: "Input model dibatalkan", doneDetail: product.name };
        } catch (error) {
          if (isInventoryConflict(error)) void invalidateCatalogState(queryClient);
          throw error;
        }
      },
    },
  });
}

export function emitUndoMotifsToast(queryClient: QueryClient, productId: number, motifs: readonly Motif[]) {
  if (!motifs.length) return;
  const key = generateRequestKey();
  const count = motifs.length;
  emitToast({
    title: count === 1 ? "Motif disimpan" : `${count} motif disimpan`,
    detail: "Salah input? Ketuk Batalkan.",
    durationMs: 10_000,
    action: {
      label: "Batalkan",
      pendingLabel: "Membatalkan…",
      retryLabel: "Coba lagi",
      run: async () => {
        try {
          await undoCreatedMotifs(productId, motifs, key);
          await invalidateCatalogState(queryClient);
          return {
            doneTitle: count === 1 ? "Input motif dibatalkan" : `${count} motif dibatalkan`,
            doneDetail: "Stok awal ikut dibersihkan.",
          };
        } catch (error) {
          if (isInventoryConflict(error)) void invalidateCatalogState(queryClient);
          throw error;
        }
      },
    },
  });
}

export function emitUndoStockToast(queryClient: QueryClient, productId: number, title: string, receipts: readonly StockChangeReceipt[]) {
  if (!receipts.length) return;
  const key = generateRequestKey();
  emitToast({
    title,
    detail: "Salah jumlah? Ketuk Batalkan.",
    durationMs: 10_000,
    action: {
      label: "Batalkan",
      pendingLabel: "Membatalkan…",
      retryLabel: "Coba lagi",
      run: async () => {
        try {
          await undoStockChanges(productId, receipts, key);
          await invalidateCatalogState(queryClient);
          return {
            doneTitle: "Perubahan stok dibatalkan",
            doneDetail: "Stok dikembalikan dan tercatat di riwayat.",
          };
        } catch (error) {
          if (isInventoryConflict(error)) void invalidateCatalogState(queryClient);
          throw error;
        }
      },
    },
  });
}
