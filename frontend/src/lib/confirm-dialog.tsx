import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { confirmQueue, setConfirmNotify } from "./confirm";

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [, setTick] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const current = confirmQueue[0];

  useEffect(() => {
    setConfirmNotify(() => setTick((tick) => tick + 1));
    return () => setConfirmNotify(undefined);
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (!current || !element) return;
    if (!element.open) element.showModal();
    cancelButton.current?.focus({ preventScroll: true });
  }, [current]);

  function answer(value: boolean) {
    const request = confirmQueue.shift();
    dialog.current?.close();
    request?.resolve(value);
    setTick((tick) => tick + 1);
  }

  return <>
    {children}
    {current && <dialog ref={dialog} aria-label="Konfirmasi"
      onCancel={(event) => { event.preventDefault(); answer(false); }}
      onClick={(event) => { if (event.target === dialog.current) answer(false); }}
      className="fixed inset-0 m-auto h-fit w-[calc(100%-32px)] max-w-[380px] rounded-[14px] bg-card p-[17px] text-foreground backdrop:bg-[#07080a]/80">
      <p className="text-base whitespace-pre-line">{current.message}</p>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button ref={cancelButton} type="button" variant="secondary" className="h-11 rounded-full" onClick={() => answer(false)}>
          Tetap di sini
        </Button>
        <Button type="button" variant="destructive" className="h-11 rounded-full" onClick={() => answer(true)}>
          {current.confirmLabel}
        </Button>
      </div>
    </dialog>}
  </>;
}
