import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { customerKey } from "@/api/customers";
import { dailyReportKey } from "@/api/daily-report";
import { dashboardKey } from "@/api/dashboard";
import { financeKey } from "@/api/finance";
import { orderWrite, ordersKey, type OrderAction, type OrderInput } from "@/api/orders";
import { productsQueryKey } from "@/api/products";
import { synergyKey } from "@/api/synergy";
import { useDraftGuard } from "@/lib/use-draft-guard";
import {
  hasBlockingPendingMutation, markPendingActive, markPendingUncertain,
  changePendingStorage, removePendingMutation, reservePendingMutation,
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
  extraInvalidate: readonly (readonly unknown[])[] = [], onRecoveredCommit?: (orderId?: number) => void | Promise<void>) {
  const sending = useRef(false);
  const activeRequest = useRef<string | undefined>(undefined);
  const reconciledInFlight = useRef(new Set<string>());
  const [reserving, setReserving] = useState(false);
  const [preSendError, setPreSendError] = useState<Error>();
  const onRecoveredCommitRef = useRef(onRecoveredCommit);
  useEffect(() => {
    onRecoveredCommitRef.current = onRecoveredCommit;
  });
  const query = useQueryClient();
  const hasDurablePending = useSyncExternalStore(
    subscribePendingMutations,
    () => hasBlockingPendingMutation(),
    () => false,
  );
  function refresh() {
    return Promise.all([ordersKey, productsQueryKey, dashboardKey, financeKey, synergyKey, dailyReportKey,
      ["stock-history"], [...customerKey, "list"], ...extraInvalidate]
      .map((queryKey) => query.invalidateQueries({ queryKey: queryKey as never })));
  }

  const mutation = useMutation({
    mutationFn: ({ path, body, key }: Request) => orderWrite(path, body, key),
    retry: false,
    networkMode: "always",
    onSuccess: async (_data, request) => {
      const meta = orderPersistMeta(request.path);
      await changePendingStorage(() => removePendingMutation(meta.scope, request.key));
      return refresh();
    },
    onError: async (error, request) => {
      const meta = orderPersistMeta(request.path);
      if (reconciledInFlight.current.has(request.key)) return;
      await changePendingStorage(() => {
        if (isUncertainMutationError(error)) markPendingUncertain(request.key);
        else removePendingMutation(meta.scope, request.key);
      });
      if (isInventoryConflict(error)) await refresh();
    },
    onSettled: (_data, _error, request) => {
      if (activeRequest.current === request.key) {
        sending.current = false;
        activeRequest.current = undefined;
      }
      reconciledInFlight.current.delete(request.key);
      markPendingActive(request.key, false);
    },
  });

  const { error, variables } = mutation;
  const retryOnly = isUncertainMutationError(error);
  const busy = mutation.isPending || reserving;
  const blockedByPending = !busy && !retryOnly && hasDurablePending;
  const uncertain = busy || retryOnly || blockedByPending;
  const releaseDraft = useDraftGuard(hasDraft || busy || retryOnly, busy || retryOnly
    ? "Hasil penyimpanan belum terkonfirmasi. Jika keluar sekarang, periksa status server di banner pemulihan sebelum mencatat ulang. Tetap keluar?"
    : undefined);

  const recoveryRef = useRef({ mutation, releaseDraft, refresh });
  useEffect(() => { recoveryRef.current = { mutation, releaseDraft, refresh }; });
  useEffect(() => {
    return subscribePendingResolved(({ opId, outcome, orderId }) => {
      const current = recoveryRef.current;
      if (opId !== current.mutation.variables?.key) return;
      if (current.mutation.isPending) reconciledInFlight.current.add(opId);
      activeRequest.current = undefined;
      sending.current = false;
      setPreSendError(undefined);
      current.mutation.reset();
      if (outcome === "committed") {
        current.releaseDraft();
        void current.refresh();
        void onRecoveredCommitRef.current?.(orderId);
      }
    });
  }, []);

  async function submit(request: Request, isRetry: boolean) {
    if (sending.current) return;
    sending.current = true;
    if (!isRetry) {
      setReserving(true);
      const meta = orderPersistMeta(request.path);
      const saved = await reservePendingMutation({
        opId: request.key,
        scope: meta.scope,
        kindLabel: meta.kindLabel,
      });
      setReserving(false);
      if (!saved.ok) {
        sending.current = false;
        setPreSendError(new Error(saved.error));
        return;
      }
    }
    setPreSendError(undefined);
    activeRequest.current = request.key;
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
    busy,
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
