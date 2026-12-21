import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { generateRequestKey, inventoryRequest, InventoryRequestError, isInventoryConflict } from "@/api/inventory";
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
  return inventoryRequest<HistoryPage>(query ? `${path}?${query}` : path, { signal });
}

function isAmbiguous(error: unknown) {
  return !!error && (!(error instanceof InventoryRequestError) || error.status === 0 || error.status === 408 || error.status >= 500);
}

export function useStockMutation(productId: number, onSaved: (count: number) => void) {
  const queryClient = useQueryClient();
  const active = useRef(false);
  const lastRequest = useRef<{ productId: number; body: string; key: string }>(undefined);
  const mutation = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: ({ productId, body, key }: NonNullable<typeof lastRequest.current>) =>
      inventoryRequest<{ updated: number }>(`/api/products/${productId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body,
      }),
    onSuccess: () => {
      lastRequest.current = undefined;
      void queryClient.invalidateQueries({ queryKey: productsQueryKey });
      void queryClient.invalidateQueries({ queryKey: stockHistoryKey });
    },
    onError: async (error) => {
      if (!isAmbiguous(error)) lastRequest.current = undefined;
      if (isInventoryConflict(error)) await queryClient.invalidateQueries({ queryKey: productsQueryKey });
    },
    onSettled: () => { active.current = false; },
  });

  function send(input: NonNullable<typeof lastRequest.current>) {
    if (active.current) return;
    active.current = true;
    lastRequest.current = input;
    mutation.mutate(input, { onSuccess: ({ updated }) => onSaved(updated) });
  }

  function save(request: StockRequest) {
    if (!request.changes.length || isAmbiguous(mutation.error)) return;
    send({ productId, body: JSON.stringify(request), key: generateRequestKey() });
  }

  function retry() {
    if (lastRequest.current && isAmbiguous(mutation.error)) send(lastRequest.current);
  }

  return {
    save,
    retry,
    pending: mutation.isPending,
    conflict: isInventoryConflict(mutation.error),
    uncertain: isAmbiguous(mutation.error),
    error: mutation.error,
    // Never clear an unconfirmed result: reset would let a fresh key
    // duplicate a request that may already have committed.
    reset: () => { if (!isAmbiguous(mutation.error)) mutation.reset(); },
  };
}
