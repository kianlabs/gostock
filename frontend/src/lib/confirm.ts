// In-app confirmation queue replacing window.confirm, which some mobile
// browsers suppress silently and would leave close buttons dead. Requests
// resolve one at a time; without a mounted provider the safe answer is
// "no", never a native dialog.
export interface ConfirmRequest {
  message: string;
  confirmLabel: string;
  resolve: (answer: boolean) => void;
}

export const confirmQueue: ConfirmRequest[] = [];
let notify: (() => void) | undefined;

export function setConfirmNotify(callback: (() => void) | undefined) {
  notify = callback;
}

export function confirmAction(message: string, confirmLabel = "Buang isian"): Promise<boolean> {
  return new Promise((resolve) => {
    confirmQueue.push({ message, confirmLabel, resolve });
    notify?.();
  });
}
