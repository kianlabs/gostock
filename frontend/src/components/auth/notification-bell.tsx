import { Bell, BellOff, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { notificationBellLabel, notificationBellState } from "@/lib/notification-bell";
import { cn, useDialogExit } from "@/lib/utils";
import { useOverlayBack } from "@/lib/use-overlay-back";
import { NotificationToggle } from "./notification-toggle";
import { useNotificationToggle } from "./use-notification-toggle";

const DESKTOP_QUERY = "(min-width: 768px)";
const POPOVER_WIDTH = 340;

// Ikon lonceng di header, di sebelah tombol Administrator. Selalu terlihat,
// termasuk saat browser tidak mendukung Web Push: panelnya menjelaskan
// keterbatasannya. Desktop memakai popover, mobile bottom sheet; isi
// keduanya sama (toggle, status izin/langganan, panduan instalasi PWA).
export function NotificationBell() {
  const { status, serverStatus, busy, testing, message, error, testMessage, testError, toggle, sendTest, refresh } = useNotificationToggle();
  const [open, setOpen] = useState(false);
  const [desktop, setDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia(DESKTOP_QUERY).matches,
  );
  const [popoverPosition, setPopoverPosition] = useState<{ top: number; left: number }>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const panelId = useId();
  const { closing, closeAfterExit } = useDialogExit(dialogRef);

  const bellState = notificationBellState(status);
  const enabled = bellState === "enabled";

  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setDesktop(event.matches);
      setOpen(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const consumeOverlayEntry = useOverlayBack(async () => dismiss(), open && !desktop);

  function dismiss(returnFocus = true): boolean {
    if (busy || closing) return false;
    consumeOverlayEntry();
    if (desktop) {
      setOpen(false);
      if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
    } else {
      closeAfterExit(() => {
        setOpen(false);
        if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
      });
    }
    return true;
  }

  function openPanel() {
    if (desktop) {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) {
        setPopoverPosition({
          top: rect.bottom + 8,
          left: Math.max(16, Math.min(rect.right - POPOVER_WIDTH, window.innerWidth - POPOVER_WIDTH - 16)),
        });
      }
    }
    void refresh();
    setOpen(true);
  }

  // Bottom sheet mobile memakai dialog modal yang sama polanya dengan menu
  // Administrator; popover desktop memindahkan fokus ke panelnya.
  useLayoutEffect(() => {
    if (!open) return;
    if (desktop) {
      panelRef.current?.focus({ preventScroll: true });
      return;
    }
    const element = dialogRef.current;
    element?.showModal();
    return () => element?.close();
  }, [open, desktop]);

  // Popover desktop: Escape dan ketukan di luar menutup; gulir/ubah ukuran
  // menutup karena posisi tetapnya tidak lagi menempel pada ikon.
  useEffect(() => {
    if (!open || !desktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        dismiss(false);
      }
    };
    const onViewportChange = () => dismiss(false);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
    // dismiss membaca busy/closing terbaru lewat closure render ini.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, desktop, busy, closing]);

  const content = (
    <>
      <header className="mb-4 flex items-center justify-between gap-1 px-1.5">
        <h2 id={headingId} className="text-xl font-semibold">Notifikasi</h2>
        <Button
          type="button"
          size="icon"
          variant="secondary"
          aria-label="Tutup pengaturan notifikasi"
          className="size-11 rounded-full border border-border"
          disabled={busy || closing}
          onClick={() => dismiss()}
        >
          <X aria-hidden="true" className="size-3.5!" />
        </Button>
      </header>
      <NotificationToggle
        status={status}
        serverStatus={serverStatus}
        busy={busy}
        testing={testing}
        message={message}
        error={error}
        testMessage={testMessage}
        testError={testError}
        onToggle={toggle}
        onSendTest={sendTest}
      />
    </>
  );

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        aria-label={notificationBellLabel(bellState)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        size="icon"
        variant="secondary"
        className="size-11 shrink-0 rounded-full bg-card"
        onClick={() => (open ? dismiss() : openPanel())}
      >
        {enabled
          ? <Bell aria-hidden="true" className="size-5!" />
          : <BellOff aria-hidden="true" className="size-5! text-muted-foreground" />}
      </Button>
      {open && desktop && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-labelledby={headingId}
          tabIndex={-1}
          style={popoverPosition}
          className="app-menu-enter fixed z-40 w-[340px] max-w-[calc(100vw-32px)] rounded-[26px] border bg-card p-4 text-card-foreground shadow-xl outline-none"
        >
          {content}
        </div>
      )}
      {open && !desktop && (
        <dialog
          ref={dialogRef}
          id={panelId}
          inert={closing}
          aria-labelledby={headingId}
          onCancel={(event) => { event.preventDefault(); dismiss(); }}
          onClick={(event) => { if (event.target === dialogRef.current) dismiss(); }}
          className={cn(
            "inventory-sheet fixed inset-x-0 top-auto bottom-[max(24px,env(safe-area-inset-bottom))] mx-auto max-h-[85dvh] w-[calc(100%-32px)] max-w-[380px] overflow-y-auto overscroll-contain rounded-[30px] border bg-card px-[15px] pt-[9px] pb-6 text-foreground backdrop:bg-[#07080a]/[0.788]",
            closing ? "app-menu-exit" : "app-menu-enter",
          )}
        >
          {content}
        </dialog>
      )}
    </>
  );
}
