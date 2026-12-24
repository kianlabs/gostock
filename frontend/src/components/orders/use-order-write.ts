import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { customerKey } from "@/api/customers";
import { dashboardKey } from "@/api/dashboard";
import { orderWrite, ordersKey, type OrderAction, type OrderInput } from "@/api/orders";
import { productsQueryKey } from "@/api/products";
import { useDraftGuard } from "@/lib/use-draft-guard";
import {
  hasBlockingPendingMutation, markPendingActive, markPendingUncertain,
  PENDING_BLOCKED_MESSAGE, removePendingMutation, savePendingMutation,
  subscribePendingMutations, subscribePendingResolved,
} from "@/lib/uncertain-storage";
import { sendBlockedUntilReview } from "@/lib/use-uncertain-mutation";

type Request = { path: string; body: OrderInput | OrderAction; key: string };

// Selaraskan persis dengan scope inventory_requests di backend (internal/orders/order_http.go)
// dan gunakan label generik tanpa data pribadi/nominal (EXT006-PRIV).
function orderPersistMeta(path: string) {
  if (path === "/api/orders") {
    return { scope: "orders:create", kindLabel: "Pencatatan pesanan" };
  }
  const match = /^\/api\/orders\/(\d+)\/actions$/.exec(path);
  if (match) {
    return { scope: `orders:action:${match[1]}`, kindLabel: "Tindakan pesanan" };
  }
  return { scope: "orders:action", kindLabel: "Tindakan pesanan" };
}

export function useOrderWrite(onSaved?: (id: number) => void, hasDraft = false,
  extraInvalidate: readonly (readonly unknown[])[] = []) {
  const sending = useRef(false);
  const [preSendError, setPreSendError] = useState<Error>();
  const query = useQueryClient();
  const hasDurablePending = useSyncExternalStore(
    subscribePendingMutations,
    () => hasBlockingPendingMutation(),
    () => false,
  );
  function refresh() {
    return Promise.all([ordersKey, productsQueryKey, dashboardKey, ["stock-history"], [...customerKey, "list"],
      ...extraInvalidate]
      .map((queryKey) => query.invalidateQueries({ queryKey: queryKey as never })));
  }

  const mutation = useMutation({
    mutationFn: ({ path, body, key }: Request) => orderWrite(path, body, key),
    retry: false,
    networkMode: "always",
    onSuccess: (_data, request) => {
      const meta = orderPersistMeta(request.path);
      removePendingMutation(meta.scope, request.key);
      return refresh();
    },
    onError: async (error, request) => {
      const meta = orderPersistMeta(request.path);
      if (isUncertainMutationError(error)) markPendingUncertain(request.key);
      else removePendingMutation(meta.scope, request.key);
      if (isInventoryConflict(error)) await refresh();
    },
    onSettled: (_data, _error, request) => {
      sending.current = false;
      markPendingActive(request.key, false);
    },
  });

  const { error, variables } = mutation;
  const activeOpKey = variables?.key;
  useEffect(() => {
    if (!activeOpKey) return;
    return subscribePendingResolved((resolvedKey) => {
      if (resolvedKey === activeOpKey) {
        sending.current = false;
        setPreSendError(undefined);
        mutation.reset();
      }
    });
  }, [activeOpKey, mutation]);

  const retryOnly = isUncertainMutationError(error);
  const blockedByPending = !mutation.isPending && !retryOnly && hasDurablePending;
  const uncertain = mutation.isPending || retryOnly || blockedByPending;
  const releaseDraft = useDraftGuard(hasDraft || mutation.isPending || retryOnly, mutation.isPending || retryOnly
    ? "Hasil penyimpanan belum terkonfirmasi. Jika keluar sekarang, periksa status server di banner pemulihan sebelum mencatat ulang. Tetap keluar?"
    : undefined);

  function submit(request: Request, isRetry: boolean) {
    if (sending.current) return;
    if (!isRetry && hasBlockingPendingMutation()) {
      setPreSendError(new Error(PENDING_BLOCKED_MESSAGE));
      return;
    }
    if (!isRetry) {
      const meta = orderPersistMeta(request.path);
      const saved = savePendingMutation({
        opId: request.key,
        scope: meta.scope,
        kindLabel: meta.kindLabel,
      });
      if (!saved.ok) {
        setPreSendError(new Error(saved.error));
        return;
      }
    }
    setPreSendError(undefined);
    sending.current = true;
    markPendingActive(request.key, true);
    // Segarkan cache bersama setelah navigasi. Hanya layar pengirim yang boleh mengalihkan pengguna.
    mutation.mutate(request, { onSuccess: ({ id }) => {
      releaseDraft();
      onSaved?.(id);
    } });
  }
  function send(path: string, body: OrderInput | OrderAction) {
    // 409 bukan buntu: layar wajib menyediakan Tinjau ulang yang memanggil
    // reset() lalu memuat data terbaru sebelum kiriman berikutnya.
    if (sendBlockedUntilReview(error)) return;
    submit({ path, body, key: generateRequestKey() }, false);
  }
  function retry() {
    // Request sebelumnya mungkin sudah berhasil. Gunakan payload retry asli di memori.
    if (retryOnly && variables) submit(variables, true);
  }
  return {
    send,
    retry,
    busy: mutation.isPending,
    locked: uncertain,
    blockedByPending,
    error: preSendError ?? error,
    retryOnly,
    conflict: isInventoryConflict(error),
    reset: () => {
      if (!retryOnly) {
        setPreSendError(undefined);
        mutation.reset();
      }
    },
    confirmDiscard: releaseDraft.confirmDiscard,
  };
}
