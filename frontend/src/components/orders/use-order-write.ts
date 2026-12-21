import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { generateRequestKey, InventoryRequestError } from "@/api/inventory";
import { customerKey } from "@/api/customers";
import { dashboardKey } from "@/api/dashboard";
import { orderWrite, ordersKey, type OrderAction, type OrderInput } from "@/api/orders";
import { productsQueryKey } from "@/api/products";
import { useDraftGuard } from "@/lib/use-draft-guard";

type Request = { path: string; body: OrderInput | OrderAction; key: string };

function conflict(error: unknown) {
  return error instanceof InventoryRequestError && error.status === 409;
}

export function useOrderWrite(onSaved?: (id: number) => void, hasDraft = false) {
  const sending = useRef(false);
  const query = useQueryClient();
  function refresh() {
    return Promise.all([ordersKey, productsQueryKey, dashboardKey, ["stock-history"], [...customerKey, "list"]]
      .map((queryKey) => query.invalidateQueries({ queryKey })));
  }

  const mutation = useMutation({
    mutationFn: ({ path, body, key }: Request) => orderWrite(path, body, key),
    retry: false,
    networkMode: "always",
    onSuccess: refresh,
    onError: async (error) => {
      if (conflict(error)) await refresh();
    },
    onSettled: () => { sending.current = false; },
  });

  const { error, variables } = mutation;
  const rejected = error instanceof InventoryRequestError && [400, 404, 409, 413, 415].includes(error.status);
  const retryOnly = !!error && !rejected;
  const uncertain = mutation.isPending || retryOnly;
  const releaseDraft = useDraftGuard(hasDraft || uncertain, uncertain
    ? "Hasil penyimpanan belum terkonfirmasi. Jika keluar sekarang, periksa daftar atau detail pesanan sebelum mencatat ulang. Tetap keluar?"
    : undefined);

  function submit(request: Request) {
    if (sending.current) return;
    sending.current = true;
    // Invalidate shared data even after navigation, but only redirect the submitting screen.
    mutation.mutate(request, { onSuccess: ({ id }) => {
      releaseDraft();
      onSaved?.(id);
    } });
  }
  function send(path: string, body: OrderInput | OrderAction) {
    if (retryOnly || conflict(error)) return;
    submit({ path, body, key: generateRequestKey() });
  }
  function retry() {
    // The first request may already have committed. Never rebuild it from a refreshed form.
    if (retryOnly && variables) submit(variables);
  }
  return { send, retry, busy: mutation.isPending, error, retryOnly, conflict: conflict(error), reset: () => { if (!retryOnly) mutation.reset(); }, confirmDiscard: releaseDraft.confirmDiscard };
}
