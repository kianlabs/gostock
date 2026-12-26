import type { QueryClient } from "@tanstack/react-query";
import { dashboardKey } from "@/api/dashboard";
import { apiRequest, generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";
import type { StockChangeReceipt } from "@/components/inventory/stock-api";
import {
  markPendingUndoActive, markPendingUndoUncertain, removePendingUndo, savePendingUndo,
  type PendingUndoRecord,
} from "@/lib/pending-undo";
import { emitToast } from "@/lib/toast";
import type { Motif, Product } from "@/types/product";

function invalidateCatalogState(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: productsQueryKey }),
    queryClient.invalidateQueries({ queryKey: dashboardKey }),
    queryClient.invalidateQueries({ queryKey: ["stock-history"] }),
  ]);
}

// Jalankan pembatalan secara durabel: simpan payload + Idempotency-Key sebelum kirim.
// Jika respons hilang/timeout/5xx, rekaman TETAP tersimpan di localStorage agar dapat
// diulang dari PendingRecoveryBanner meski toast ditutup, berpindah layar, atau reload.
export async function executePendingUndo(
  queryClient: QueryClient,
  record: PendingUndoRecord,
): Promise<{ doneTitle: string; doneDetail?: string }> {
  savePendingUndo(record);
  markPendingUndoActive(record.id, true);
  try {
    await apiRequest<unknown>(record.path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": record.id },
      body: record.body,
    }, 15_000);
    removePendingUndo(record.id);
    await invalidateCatalogState(queryClient);
    if (record.kind === "product" && window.location.hash.startsWith(`#/stok/${record.productId}`)) {
      window.location.replace("#/stok");
    }
    return { doneTitle: record.doneTitle, doneDetail: record.doneDetail };
  } catch (error) {
    if (isUncertainMutationError(error)) {
      markPendingUndoUncertain(
        record.id,
        error instanceof Error ? error.message : "Hasil pembatalan belum terkonfirmasi.",
      );
    } else {
      removePendingUndo(record.id);
      if (isInventoryConflict(error)) void invalidateCatalogState(queryClient);
    }
    throw error;
  } finally {
    markPendingUndoActive(record.id, false);
  }
}

export function buildUndoProductRecord(product: Product, key = generateRequestKey()): PendingUndoRecord {
  return {
    id: key,
    kind: "product",
    path: `/api/products/${product.id}/undo`,
    body: JSON.stringify({
      name: product.name,
      price: product.price,
      image_url: product.image_url,
    }),
    label: `Pembatalan model ${product.name}`,
    doneTitle: "Input model dibatalkan",
    doneDetail: product.name,
    productId: product.id,
    createdAt: Date.now(),
  };
}

export function buildUndoMotifsRecord(productId: number, motifs: readonly Motif[], key = generateRequestKey()): PendingUndoRecord {
  const count = motifs.length;
  return {
    id: key,
    kind: "motifs",
    path: `/api/products/${productId}/motifs/undo`,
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
    label: count === 1 ? "Pembatalan 1 motif baru" : `Pembatalan ${count} motif baru`,
    doneTitle: count === 1 ? "Input motif dibatalkan" : `${count} motif dibatalkan`,
    doneDetail: "Stok awal ikut dibersihkan.",
    productId,
    createdAt: Date.now(),
  };
}

export function buildUndoStockRecord(productId: number, receipts: readonly StockChangeReceipt[], key = generateRequestKey()): PendingUndoRecord {
  return {
    id: key,
    kind: "stock",
    path: `/api/products/${productId}/stock/undo`,
    body: JSON.stringify({ changes: receipts }),
    label: `Pembatalan perubahan stok (${receipts.length} ukuran)`,
    doneTitle: "Perubahan stok dibatalkan",
    doneDetail: "Stok dikembalikan dan tercatat di riwayat.",
    productId,
    createdAt: Date.now(),
  };
}

function emitDurableUndoToast(queryClient: QueryClient, title: string, detail: string, record: PendingUndoRecord) {
  emitToast({
    title,
    detail,
    durationMs: 10_000,
    action: {
      label: "Batalkan",
      pendingLabel: "Membatalkan…",
      retryLabel: "Coba lagi",
      run: () => executePendingUndo(queryClient, record),
    },
  });
}

export function emitUndoProductToast(queryClient: QueryClient, product: Product) {
  const record = buildUndoProductRecord(product);
  emitDurableUndoToast(queryClient, `${product.name} disimpan`, "Salah input? Ketuk Batalkan.", record);
}

export function emitUndoMotifsToast(queryClient: QueryClient, productId: number, motifs: readonly Motif[]) {
  if (!motifs.length) return;
  const count = motifs.length;
  const record = buildUndoMotifsRecord(productId, motifs);
  emitDurableUndoToast(
    queryClient,
    count === 1 ? "Motif disimpan" : `${count} motif disimpan`,
    "Salah input? Ketuk Batalkan.",
    record,
  );
}

export function emitUndoStockToast(queryClient: QueryClient, productId: number, title: string, receipts: readonly StockChangeReceipt[]) {
  if (!receipts.length) return;
  const record = buildUndoStockRecord(productId, receipts);
  emitDurableUndoToast(queryClient, title, "Salah jumlah? Ketuk Batalkan.", record);
}
