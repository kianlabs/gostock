// Beberapa browser seluler menekan window.confirm tanpa pemberitahuan. Antrekan dialog di aplikasi.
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
      // Saat provider dilepas, batalkan semua permintaan agar konfirmasi lama tidak dijalankan kemudian.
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
