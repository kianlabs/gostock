import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { customerKey } from "@/api/customers";
import { dashboardKey } from "@/api/dashboard";
import { orderWrite, ordersKey, type OrderAction, type OrderInput } from "@/api/orders";
import { productsQueryKey } from "@/api/products";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { sendBlockedUntilReview } from "@/lib/use-uncertain-mutation";

type Request = { path: string; body: OrderInput | OrderAction; key: string };

export function useOrderWrite(onSaved?: (id: number) => void, hasDraft = false,
  extraInvalidate: readonly (readonly unknown[])[] = []) {
  const sending = useRef(false);
  const query = useQueryClient();
  function refresh() {
    return Promise.all([ordersKey, productsQueryKey, dashboardKey, ["stock-history"], [...customerKey, "list"],
      ...extraInvalidate]
      .map((queryKey) => query.invalidateQueries({ queryKey: queryKey as never })));
  }

  const mutation = useMutation({
    mutationFn: ({ path, body, key }: Request) => orderWrite(path, body, key),
    retry: false,
    networkMode: "always",
    onSuccess: refresh,
    onError: async (error) => {
      if (isInventoryConflict(error)) await refresh();
    },
    onSettled: () => { sending.current = false; },
  });

  const { error, variables } = mutation;
  const retryOnly = isUncertainMutationError(error);
  const uncertain = mutation.isPending || retryOnly;
  const releaseDraft = useDraftGuard(hasDraft || uncertain, uncertain
    ? "Hasil penyimpanan belum terkonfirmasi. Jika keluar sekarang, periksa daftar atau detail pesanan sebelum mencatat ulang. Tetap keluar?"
    : undefined);

  function submit(request: Request) {
    if (sending.current) return;
    sending.current = true;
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
    submit({ path, body, key: generateRequestKey() });
  }
  function retry() {
    // Request sebelumnya mungkin sudah berhasil. Gunakan payload retry asli.
    if (retryOnly && variables) submit(variables);
  }
  return { send, retry, busy: mutation.isPending, locked: uncertain, error, retryOnly, conflict: isInventoryConflict(error), reset: () => { if (!retryOnly) mutation.reset(); }, confirmDiscard: releaseDraft.confirmDiscard };
}
