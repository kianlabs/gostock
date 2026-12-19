import { X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "./stock-sheet.css";

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function InventorySheet({ title, onClose, dismissible = true, children, footer }: {
  title: string;
  onClose: () => void;
  dismissible?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const exitTimer = useRef<number | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  const titleId = useId();

  useLayoutEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      window.clearTimeout(exitTimer.current);
      dialog?.close();
      triggerRef.current?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  const requestClose = useCallback(() => {
    if (!dismissible || closing) return;
    if (prefersReducedMotion()) {
      onClose();
      return;
    }
    setClosing(true);
    exitTimer.current = window.setTimeout(onClose, 200);
  }, [closing, dismissible, onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      className={cn(
        "inventory-sheet fixed inset-x-0 top-auto bottom-0 mx-auto max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-(--radius-sheet) bg-card px-[max(17px,env(safe-area-inset-left,0px))] pt-3 pb-[max(32px,env(safe-area-inset-bottom,0px))] text-foreground backdrop:bg-[#07080a]/80 md:max-w-lg",
        closing ? "app-sheet-exit" : "motion-safe:animate-in motion-safe:slide-in-from-bottom-8 motion-safe:duration-200",
      )}
    >
      <div aria-hidden="true" className="mx-auto mb-4 h-1 w-10 rounded-full bg-muted-foreground/40" />
      <header className="flex min-h-11 items-center justify-between gap-3">
        <h2 id={titleId} className="text-xl font-semibold tracking-tight">{title}</h2>
        <Button type="button" variant="outline" size="icon" className="size-11 rounded-full bg-transparent" aria-label="Tutup" disabled={!dismissible || closing} onClick={requestClose}>
          <X aria-hidden="true" size={18} />
        </Button>
      </header>
      {children}
      {footer && <div className="mt-5">{footer}</div>}
    </dialog>
  );
}
