import { ArrowLeft } from "lucide-react";
import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useSlowPending } from "@/lib/use-slow-pending";
import { cn } from "@/lib/utils";

export const fieldClass = "min-h-11 w-full min-w-0 rounded-search border border-border/70 bg-secondary px-3 py-2 text-base text-foreground dark:border-transparent focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-45";
export const actionClass = "h-11 rounded-full px-4";
export const panelClass = "rounded-[14px] border border-border/80 bg-card p-4 dark:border-border/50";

export interface BackAction {
  onClick: () => void;
  label?: string;
  disabled?: boolean;
}

export function BackLink({ href, label = "Kembali" }: { href: string; label?: string }) {
  return <Button variant="secondary" className="size-10 rounded-full border border-border/80 bg-card dark:border-border/50" size="icon" nativeButton={false} render={<a href={href} aria-label={label} />}>
    <ArrowLeft aria-hidden="true" className="size-4.5" />
  </Button>;
}

export function ScreenHeader({ title, back, action, subtitle }: { title: string; back?: string | BackAction; action?: ReactNode; subtitle?: string }) {
  return <header className="mb-4 flex items-center gap-3">
    {typeof back === "string" ? <BackLink href={back} /> : back && (
      <Button type="button" variant="secondary" className="size-10 rounded-full border border-border/80 bg-card dark:border-border/50" size="icon"
        aria-label={back.label ?? "Kembali"} disabled={back.disabled} onClick={back.onClick}>
        <ArrowLeft aria-hidden="true" className="size-4.5" />
      </Button>
    )}
    <div className="min-w-0 flex-1"><h1 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] wrap-anywhere">{title}</h1>
      {subtitle && <p className="mt-0.5 text-[13px] text-muted-foreground">{subtitle}</p>}</div>
    {action}
  </header>;
}

export function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const generatedId = useId();
  const id = children.props.id ?? generatedId;
  return <div className="grid min-w-0 gap-1.5 text-sm text-muted-foreground">
    <label htmlFor={id}>{label}</label>
    {cloneElement(children, { id })}
  </div>;
}

export function PendingNotice({ pending, label = "Menyimpan perubahan…", className }: {
  pending: boolean;
  label?: string;
  className?: string;
}) {
  const slow = useSlowPending(pending);
  if (!pending) return null;
  return <p role="status" aria-live="polite" className={cn(
    "rounded-search bg-secondary px-3 py-2 text-xs",
    slow ? "text-keep" : "text-muted-foreground",
    className,
  )}>
    {slow ? "Koneksi lambat, permintaan masih diproses. Jangan tutup halaman atau kirim ulang." : label}
  </p>;
}

export function Feedback({ error, pending, pendingLabel }: {
  error: unknown;
  pending?: boolean;
  pendingLabel?: string;
}) {
  if (pending) return <PendingNotice pending={pending} label={pendingLabel} />;
  if (!error) return null;
  return <p role="alert" className="rounded-search bg-destructive/10 p-3 text-sm text-destructive">
    {error instanceof Error ? error.message : "Permintaan gagal."}
  </p>;
}

export function ActionBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className="app-bottom"><div className={cn("flex min-h-[72px] items-center gap-2 rounded-action-bar border bg-card px-3 py-2", className)}>
    {children}
  </div></div>;
}

// Refetch gagal tapi data lama masih ada: tampilkan banner, jangan sembunyikan data.
export function RefetchErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div role="alert" className="mb-3 flex items-center justify-between gap-3 rounded-search bg-destructive/10 px-3 py-2 text-sm text-destructive">
    <span>{message} Menampilkan data terakhir.</span>
    <Button type="button" variant="secondary" className="h-11 shrink-0 rounded-full px-4" onClick={onRetry}>Coba lagi</Button>
  </div>;
}
