export interface ToastMessage {
  id: number;
  title: string;
  detail?: string;
  href?: string;
}

const TOAST_EVENT = "gostock:toast";
let nextToastId = 1;

export function emitToast(toast: Omit<ToastMessage, "id">) {
  window.dispatchEvent(new CustomEvent<ToastMessage>(TOAST_EVENT, { detail: { ...toast, id: nextToastId++ } }));
}

export function subscribeToast(handler: (toast: ToastMessage) => void) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<ToastMessage>).detail;
    if (detail) handler(detail);
  };
  window.addEventListener(TOAST_EVENT, listener);
  return () => window.removeEventListener(TOAST_EVENT, listener);
}
