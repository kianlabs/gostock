import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { generateRequestKey, InventoryRequestError } from "@/api/inventory";
import { dashboardKey } from "@/api/dashboard";
import { orderWrite, ordersKey, type OrderAction, type OrderInput } from "@/api/orders";
import { productsQueryKey } from "@/api/products";

type Request = { path: string; body: OrderInput | OrderAction; key: string };

function rejectedRequest(error: unknown) {
  return error instanceof InventoryRequestError && error.status >= 400 && error.status < 500 && error.status !== 408;
}

export function useOrderWrite(onSaved?: (id: number) => void) {
  const pending = useRef<Request>(undefined);
  const sending = useRef(false);
  const query = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ path, body, key }: Request) => orderWrite(path, body, key),
    onSuccess: async ({ id }) => {
      pending.current = undefined;
      await Promise.all([
        query.invalidateQueries({ queryKey: ordersKey }),
        query.invalidateQueries({ queryKey: productsQueryKey }),
        query.invalidateQueries({ queryKey: dashboardKey }),
        query.invalidateQueries({ queryKey: ["stock-history"] }),
      ]);
      onSaved?.(id);
    },
    onError: (error) => {
      if (rejectedRequest(error)) {
        pending.current = undefined;
        if (error instanceof InventoryRequestError && error.status === 409) {
          void Promise.all([
            query.invalidateQueries({ queryKey: productsQueryKey }),
            query.invalidateQueries({ queryKey: ordersKey }),
            query.invalidateQueries({ queryKey: dashboardKey }),
          ]);
        }
      }
    },
    onSettled: () => { sending.current = false; },
  });
  function send(path: string, body: OrderInput | OrderAction) {
    if (sending.current) return;
    const request = pending.current ?? { path, body, key: generateRequestKey() };
    pending.current = request;
    sending.current = true;
    mutation.mutate(request);
  }
  return { send, busy: mutation.isPending, error: mutation.error, retryOnly: !!mutation.error && !rejectedRequest(mutation.error), reset: mutation.reset };
}
