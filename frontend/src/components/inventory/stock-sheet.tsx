import { TriangleAlert, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn, useDialogExit } from "@/lib/utils";
import { useOverlayBack } from "@/lib/use-overlay-back";
import "./stock-sheet.css";

export function InventorySheet({ title, onClose, beforeClose, dismissible = true, centered = false, children, footer }: {
  title: string;
  onClose: () => void;
  beforeClose?: () => boolean | Promise<boolean>;
  dismissible?: boolean;
  centered?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const { closing, closeAfterExit } = useDialogExit(ref);
  const titleId = useId();

  useLayoutEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      triggerRef.current?.focus({ preventScroll: true });
    };
  }, []);

  const askingRef = useRef(false);
  const consumeOverlayEntry = useOverlayBack(requestClose);
  async function requestClose(): Promise<boolean> {
    if (!dismissible || closing || askingRef.current) return false;
    askingRef.current = true;
    try {
      if (!await (beforeClose?.() ?? true)) return false;
    } finally {
      askingRef.current = false;
    }
    consumeOverlayEntry();
    closeAfterExit(onClose);
    return true;
  }

  return (
    <dialog
      ref={ref}
      inert={closing}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
      onClick={(event) => {
        // Ketukan latar mengikuti konfirmasi draft yang sama dengan tombol tutup dan Escape.
        if (event.target === ref.current) void requestClose();
      }}
      className={cn(
        "inventory-sheet fixed inset-x-0 mx-auto max-h-[90dvh] overflow-y-auto overscroll-contain border border-border/80 bg-card text-foreground dark:border-border/50 backdrop:bg-black/50 dark:backdrop:bg-[#07080a]/80",
        centered ? "inset-y-0 my-auto w-[calc(100%-32px)] max-w-[380px] rounded-[16px] p-[17px]" :
          "top-auto bottom-0 w-full max-w-md rounded-t-(--radius-sheet) border-b-0 px-[max(17px,env(safe-area-inset-left,0px))] pt-2.5 pb-[max(32px,env(safe-area-inset-bottom,0px))] md:max-w-lg",
        centered ? (closing ? "app-menu-exit" : "app-menu-enter") :
          closing ? "app-sheet-exit" : "app-sheet-enter",
      )}
    >
      {!centered && <div aria-hidden="true" className="mx-auto mb-2.5 h-1 w-9 rounded-full bg-muted-foreground/30" />}
      <header className="flex min-h-11 items-center gap-3">
        {centered && <span className="grid size-11 shrink-0 place-items-center rounded-full border border-destructive bg-secondary text-destructive">
          <TriangleAlert aria-hidden="true" size={20} />
        </span>}
        <h2 id={titleId} className="min-w-0 flex-1 text-xl font-semibold tracking-tight wrap-anywhere">{title}</h2>
        <Button type="button" variant="outline" size="icon" className="size-11 rounded-full bg-transparent" aria-label="Tutup" disabled={!dismissible || closing} onClick={() => void requestClose()}>
          <X aria-hidden="true" size={18} />
        </Button>
      </header>
      {children}
      {footer && <div className="mt-5">{footer}</div>}
    </dialog>
  );
}
