import { ChevronRight, KeyRound, LockKeyhole, LogOut, UserRound, X } from "lucide-react";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { AuthError, endAdminSession } from "@/api/auth";
import { Button } from "@/components/ui/button";
import { confirmDiscardDraft } from "@/lib/use-draft-guard";
import { cn, useDialogExit } from "@/lib/utils";
import { useOverlayBack } from "@/lib/use-overlay-back";
import { AdminContext } from "./auth-context";
import { NotificationToggle } from "./notification-toggle";

export function AdminMenu() {
  const admin = useContext(AdminContext);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const sending = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const { closing, closeAfterExit } = useDialogExit(dialog);

  useLayoutEffect(() => {
    if (!open) return;
    const element = dialog.current;
    const trigger = triggerRef.current;
    element?.showModal();
    return () => {
      element?.close();
      trigger?.focus({ preventScroll: true });
    };
  }, [open]);

  const consumeOverlayEntry = useOverlayBack(async () => dismiss(), open);
  if (!admin) return null;
  const context = admin;

  function dismiss(after?: () => void): boolean {
    if (sending.current || notificationBusy || closing) return false;
    setError(undefined);
    consumeOverlayEntry();
    closeAfterExit(() => {
      setOpen(false);
      after?.();
    });
    return true;
  }

  async function end(action: "lock" | "logout") {
    if (sending.current || !await confirmDiscardDraft()) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await endAdminSession(action);
      context.endLocalSession(action === "lock" ? "locked" : "logout");
    } catch (error) {
      if (error instanceof AuthError && error.code === "session") context.endLocalSession("expired");
      else setError(error instanceof Error ? error.message : "Sesi belum ditutup.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <>
    <Button ref={triggerRef} aria-label="Pengaturan administrator" size="icon" variant="secondary" className="size-11 shrink-0 rounded-full bg-card" onClick={() => setOpen(true)}>
      <UserRound aria-hidden="true" className="size-5!" />
    </Button>
    {open && <dialog ref={dialog} inert={closing} aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); dismiss(); }} onClick={(event) => { if (event.target === dialog.current) dismiss(); }}
      className={cn(
        "inventory-sheet fixed inset-x-0 top-auto bottom-[max(24px,env(safe-area-inset-bottom))] mx-auto max-h-[85dvh] min-h-[min(373px,85dvh)] w-[calc(100%-32px)] max-w-[380px] overflow-y-auto overscroll-contain rounded-[30px] border bg-card px-[15px] pt-[9px] pb-6 text-foreground backdrop:bg-[#07080a]/[0.788]",
        closing ? "app-menu-exit" : "app-menu-enter",
      )}>
      <header className="mb-[29px] flex items-center justify-between gap-1 px-1.5">
        <h2 id={heading} className="text-[clamp(20px,6.4vw,26px)] font-semibold">Administrator</h2>
        <Button type="button" size="icon" variant="secondary" aria-label="Tutup" className="size-12 rounded-full border border-border bg-[#25282c]" disabled={busy || notificationBusy || closing} onClick={() => dismiss()}>
          <X aria-hidden="true" className="size-3.5!" />
        </Button>
      </header>
      <div className="grid gap-3.5">
        <NotificationToggle onBusyChange={setNotificationBusy} />
        <AdminAction label="Ganti PIN" icon={KeyRound} disabled={busy || notificationBusy || closing} onClick={() => {
          void confirmDiscardDraft().then((approved) => { if (approved) dismiss(() => context.openPINChange()); });
        }} />
        <AdminAction label="Kunci aplikasi" icon={LockKeyhole} disabled={busy || notificationBusy || closing} onClick={() => { void end("lock"); }} />
        <AdminAction label="Keluar" icon={LogOut} disabled={busy || notificationBusy || closing} destructive onClick={() => { void end("logout"); }} />
      </div>
      {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
    </dialog>}
  </>;
}

function AdminAction({ label, icon: Icon, onClick, disabled, destructive }: {
  label: string; icon: typeof KeyRound; onClick: () => void; disabled: boolean; destructive?: boolean;
}) {
  return <Button type="button" variant="secondary" disabled={disabled} onClick={onClick}
    className={cn("h-[52px] w-full justify-start gap-3 rounded-full bg-[#25282c] px-4 text-base", destructive && "text-destructive")}>
    <Icon aria-hidden="true" className="size-5!" />
    {label}
    {!destructive && <ChevronRight aria-hidden="true" className="ml-auto size-4 text-muted-foreground" />}
  </Button>;
}
