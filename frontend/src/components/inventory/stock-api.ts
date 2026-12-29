import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { dashboardKey } from "@/api/dashboard";
import { generateRequestKey, apiRequest, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";

export const stockReasons = {
  barang_masuk: "Barang masuk",
  koreksi: "Koreksi stok",
  rusak: "Barang rusak",
  retur_supplier: "Retur supplier",
} as const;

export type StockReason = keyof typeof stockReasons;
export const maxStock = 2_000_000_000;
export const maxStockChanges = 500;

export interface StockChange {
  variant_id: number;
  quantity: number;
  expected_physical?: number;
  expected_size: string;
}

interface StockRequest {
  reason: StockReason;
  changes: StockChange[];
}

export interface StockChangeReceipt {
  variant_id: number;
  size: string;
  movement_id: number;
  physical_before: number;
  physical_after: number;
  reserved_after: number;
}

export interface StockResult {
  updated: number;
  receipts?: StockChangeReceipt[];
}

export interface StockMovement {
  id: number;
  variant_id: number;
  size: string;
  reason: string;
  order_id?: number;
  physical_before: number;
  physical_after: number;
  reserved_before: number;
  reserved_after: number;
  created_at: string;
}

interface HistoryPage {
  movements: StockMovement[];
  next_before?: number;
}

const stockHistoryKey = ["stock-history"] as const;

export function stockHistoryQueryKey(productId: number, motifId: number, type = "") {
  return [...stockHistoryKey, productId, motifId, type] as const;
}

export function fetchStockHistory(productId: number, motifId: number, before: number, signal: AbortSignal, type = "") {
  const params = new URLSearchParams();
  if (before) params.set("before", String(before));
  if (type && type !== "all") params.set("type", type);
  const query = params.toString();
  const path = `/api/products/${productId}/motifs/${motifId}/history`;
  return apiRequest<HistoryPage>(query ? `${path}?${query}` : path, { signal }, 15_000);
}

const isAmbiguous = isUncertainMutationError;

type StockPendingRequest = { productId: number; body: string; key: string };

// Simpan request yang hasilnya belum pasti selama sesi tab agar retry setelah muat ulang
// atau buka ulang panel tetap menggunakan isi dan kunci yang sama.
const pendingStorageKey = (productId: number) => `gostock-stock-pending-${productId}`;

function readPending(productId: number): StockPendingRequest | undefined {
  try {
    const raw = sessionStorage.getItem(pendingStorageKey(productId));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as StockPendingRequest;
    return parsed.productId === productId && parsed.body && parsed.key ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writePending(request: StockPendingRequest | undefined, productId: number) {
  try {
    if (request) sessionStorage.setItem(pendingStorageKey(productId), JSON.stringify(request));
    else sessionStorage.removeItem(pendingStorageKey(productId));
  } catch {
    // Jika penyimpanan gagal, retry masih tersedia selama komponen terpasang.
  }
}

export function useStockMutation(productId: number, onSaved: (count: number, receipts: StockChangeReceipt[]) => void) {
  const queryClient = useQueryClient();
  const active = useRef(false);
  const [restored, setRestored] = useState(() => readPending(productId));
  const lastRequest = useRef<StockPendingRequest | undefined>(restored);
  const mutation = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: ({ productId, body, key }: NonNullable<typeof lastRequest.current>) =>
      apiRequest<StockResult>(`/api/products/${productId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body,
      }),
    onSuccess: () => {
      lastRequest.current = undefined;
      setRestored(undefined);
      writePending(undefined, productId);
      void queryClient.invalidateQueries({ queryKey: productsQueryKey });
      void queryClient.invalidateQueries({ queryKey: stockHistoryKey });
      void queryClient.invalidateQueries({ queryKey: dashboardKey });
    },
    onError: async (error) => {
      if (!isAmbiguous(error)) {
        lastRequest.current = undefined;
        setRestored(undefined);
        writePending(undefined, productId);
      }
      if (isInventoryConflict(error)) await queryClient.invalidateQueries({ queryKey: productsQueryKey });
    },
    onSettled: () => { active.current = false; },
  });

  function send(input: NonNullable<typeof lastRequest.current>) {
    if (active.current) return;
    active.current = true;
    lastRequest.current = input;
    writePending(input, productId);
    mutation.mutate(input, { onSuccess: ({ updated, receipts }) => onSaved(updated, receipts ?? []) });
  }

  function save(request: StockRequest) {
    if (!request.changes.length || isAmbiguous(mutation.error) || lastRequest.current) return;
    send({ productId, body: JSON.stringify(request), key: generateRequestKey() });
  }

  function retry() {
    // Request yang dipulihkan setelah muat ulang belum memiliki error pada komponen ini.
    if (lastRequest.current && (isAmbiguous(mutation.error) || restored)) send(lastRequest.current);
  }

  return {
    save,
    retry,
    pending: mutation.isPending,
    conflict: isInventoryConflict(mutation.error),
    uncertain: isAmbiguous(mutation.error) || (!!restored && !mutation.isSuccess && !mutation.error),
    error: mutation.error ?? (restored
      ? new Error("Hasil penyimpanan sebelumnya belum terkonfirmasi.")
      : null),
    // Reset saat hasil belum pasti bisa menggandakan transaksi dengan kunci baru.
    reset: () => { if (!isAmbiguous(mutation.error)) mutation.reset(); },
  };
}
