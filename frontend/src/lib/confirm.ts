// In-app confirmation queue replacing window.confirm, which some mobile
// browsers suppress silently and would leave close buttons dead. Requests
// resolve one at a time; without a mounted provider the safe answer is
// "no", resolved immediately, never a native dialog and never a Promise
// left pending in the queue.
export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ConfirmRequest extends Required<ConfirmOptions> {
  id: number;
  settled: boolean;
  resolve: (answer: boolean) => void;
}

export const confirmQueue: ConfirmRequest[] = [];
let notify: (() => void) | undefined;
let providerCount = 0;
let sequence = 0;

export function registerConfirmProvider(callback: () => void): () => void {
  providerCount++;
  notify = callback;
  return () => {
    providerCount = Math.max(0, providerCount - 1);
    if (providerCount === 0) {
      notify = undefined;
      // Provider unmounted: settle every pending request with the safe
      // answer so no caller hangs and no stale confirmation can run an
      // action for a component that is already gone.
      for (const request of confirmQueue.splice(0)) settleConfirm(request, false);
    }
  };
}

export function settleConfirm(request: ConfirmRequest, answer: boolean): boolean {
  if (request.settled) return false;
  request.settled = true;
  const index = confirmQueue.indexOf(request);
  if (index >= 0) confirmQueue.splice(index, 1);
  request.resolve(answer);
  notify?.();
  return true;
}

export function confirmAction(
  message: string,
  options: string | Partial<ConfirmOptions> = {},
): Promise<boolean> {
  if (providerCount === 0) return Promise.resolve(false);
  const opts = typeof options === "string" ? { confirmLabel: options } : options;
  return new Promise((resolve) => {
    confirmQueue.push({
      id: ++sequence,
      title: opts.title ?? "Konfirmasi",
      message,
      confirmLabel: opts.confirmLabel ?? "Ya, lanjutkan",
      cancelLabel: opts.cancelLabel ?? "Batal",
      settled: false,
      resolve,
    });
    notify?.();
  });
}
