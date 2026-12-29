export interface ToastAction {
  label: string;
  pendingLabel?: string;
  retryLabel?: string;
  run: () => Promise<{ doneTitle?: string; doneDetail?: string } | void>;
}

export interface ToastMessage {
  id: number;
  title: string;
  detail?: string;
  href?: string;
  tone?: "ready" | "destructive" | "keep";
  durationMs?: number;
  action?: ToastAction;
}

const TOAST_EVENT = "gostock:toast";
const TOAST_DISMISS_EVENT = "gostock:toast-dismiss-idle";
let nextToastId = 1;

export function emitToast(toast: Omit<ToastMessage, "id">) {
  window.dispatchEvent(new CustomEvent<ToastMessage>(TOAST_EVENT, { detail: { ...toast, id: nextToastId++ } }));
}

export function dismissIdleToast() {
  window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT));
}

export function subscribeToast(handler: (toast: ToastMessage) => void, onDismissIdle?: () => void) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<ToastMessage>).detail;
    if (detail) handler(detail);
  };
  const dismissListener = () => onDismissIdle?.();
  window.addEventListener(TOAST_EVENT, listener);
  window.addEventListener(TOAST_DISMISS_EVENT, dismissListener);
  return () => {
    window.removeEventListener(TOAST_EVENT, listener);
    window.removeEventListener(TOAST_DISMISS_EVENT, dismissListener);
  };
}
