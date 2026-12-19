import { ChevronRight, KeyRound, LockKeyhole, LogOut, UserRound, X } from "lucide-react";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AuthError, endAdminSession } from "@/api/auth";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AdminContext } from "./auth-context";

export function AdminMenu() {
  const admin = useContext(AdminContext);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const exitTimer = useRef<number | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();

  useLayoutEffect(() => {
    if (!open) return;
    const element = dialog.current;
    const trigger = triggerRef.current;
    element?.showModal();
    return () => {
      window.clearTimeout(exitTimer.current);
      element?.close();
      trigger?.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  if (!admin) return null;
  const context = admin;

  function dismiss(after?: () => void) {
    if (sending.current || closing) return;
    setError(undefined);
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setOpen(false);
      after?.();
      return;
    }
    setClosing(true);
    exitTimer.current = window.setTimeout(() => {
      setClosing(false);
      setOpen(false);
      after?.();
    }, 160);
  }

  async function end(action: "lock" | "logout") {
    if (sending.current) return;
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
    <Button ref={triggerRef} aria-label="Pengaturan administrator" size="icon" variant="secondary" className="size-11 shrink-0 rounded-full" onClick={() => setOpen(true)}>
      <UserRound aria-hidden="true" className="size-5!" />
    </Button>
    {open && <dialog ref={dialog} aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); dismiss(); }}
      className={cn(
        "inventory-sheet fixed inset-x-0 top-auto bottom-[max(16px,env(safe-area-inset-bottom))] mx-auto max-h-[85dvh] w-[calc(100%-32px)] max-w-[380px] overflow-y-auto overscroll-contain rounded-[30px] border bg-card p-4 pb-10 text-foreground backdrop:bg-[#07080a]/80",
        closing ? "app-menu-exit" : "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150",
      )}>
      <div aria-hidden="true" className="mx-auto -mt-1 mb-3 h-1 w-10 rounded-full bg-muted-foreground/50" />
      <header className="mb-5 flex items-center justify-between px-1">
        <h2 id={heading} className="text-[26px] font-semibold tracking-tight">Administrator</h2>
        <Button type="button" size="icon" variant="secondary" aria-label="Tutup" className="size-12 rounded-full border" disabled={busy || closing} onClick={() => dismiss()}>
          <X aria-hidden="true" className="size-3.5!" />
        </Button>
      </header>
      <div className="grid gap-3">
        <AdminAction label="Ganti PIN" icon={KeyRound} disabled={busy || closing} onClick={() => dismiss(() => context.openPINChange())} />
        <AdminAction label="Kunci aplikasi" icon={LockKeyhole} disabled={busy || closing} onClick={() => { void end("lock"); }} />
        <AdminAction label="Keluar" icon={LogOut} disabled={busy || closing} destructive onClick={() => { void end("logout"); }} />
      </div>
      {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
    </dialog>}
  </>;
}

function AdminAction({ label, icon: Icon, onClick, disabled, destructive }: {
  label: string; icon: typeof KeyRound; onClick: () => void; disabled: boolean; destructive?: boolean;
}) {
  return <Button type="button" variant="secondary" disabled={disabled} onClick={onClick}
    className={cn("h-[52px] w-full justify-start gap-3 rounded-full px-4 text-base", destructive && "text-destructive")}>
    <Icon aria-hidden="true" className="size-5!" />
    {label}
    <ChevronRight aria-hidden="true" className="ml-auto size-4 text-muted-foreground" />
  </Button>;
}
