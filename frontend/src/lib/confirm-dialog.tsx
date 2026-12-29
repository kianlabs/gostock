import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  confirmQueue, registerConfirmProvider, settleConfirm, type ConfirmRequest,
} from "./confirm";
import { useOverlayBack } from "./use-overlay-back";

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [, setTick] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const current = confirmQueue[0];

  useEffect(() => registerConfirmProvider(() => setTick((tick) => tick + 1)), []);

  useEffect(() => {
    const element = dialog.current;
    if (!current || !element) return;
    if (!element.open) {
      returnFocus.current = document.activeElement instanceof HTMLElement
        ? document.activeElement : null;
      element.showModal();
    }
    // Fokus awal pada pilihan yang aman.
    cancelButton.current?.focus({ preventScroll: true });
    return () => {
      if (returnFocus.current?.isConnected) {
        const target = returnFocus.current;
        returnFocus.current = null;
        target.focus({ preventScroll: true });
      }
    };
  }, [current]);

  // Daftarkan setiap konfirmasi agar Back menutup dialog teratas tanpa menutup panel di bawahnya.

  function answer(value: boolean) {
    if (!current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    dialog.current?.close();
    settleConfirm(current, value);
    if (target?.isConnected) target.focus({ preventScroll: true });
  }

  return <>
    {children}
    {current && <ConfirmOverlayEntry key={current.id} request={current} />}
    {current && <dialog ref={dialog} role="alertdialog"
      aria-labelledby={titleId} aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); answer(false); }}
      onClick={(event) => { if (event.target === dialog.current) answer(false); }}
      className="fixed inset-0 m-auto h-fit w-[calc(100%-32px)] max-w-[380px] rounded-[16px] border border-border/80 bg-card p-[17px] text-foreground dark:border-border/50 backdrop:bg-black/50 dark:backdrop:bg-[#07080a]/80">
      <h2 id={titleId} className="text-lg font-semibold">{current.title}</h2>
      <p id={descriptionId} className="mt-1 text-base whitespace-pre-line">{current.message}</p>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button ref={cancelButton} type="button" variant="secondary" className="h-11 rounded-full" onClick={() => answer(false)}>
          {current.cancelLabel}
        </Button>
        <Button type="button" variant="destructive" className="h-11 rounded-full" onClick={() => answer(true)}>
          {current.confirmLabel}
        </Button>
      </div>
    </dialog>}
  </>;
}

function ConfirmOverlayEntry({ request }: { request: ConfirmRequest }) {
  useOverlayBack(async () => {
    settleConfirm(request, false);
    return true;
  });
  return null;
}
