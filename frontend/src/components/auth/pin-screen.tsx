import { ArrowLeft, Check, Delete, LoaderCircle, LockKeyhole, ShieldAlert } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "./pin-screen.css";

type PinFrameProps = {
  title: string;
  subtitle: string;
  icon?: "lock" | "success" | "warning" | "checking";
  onBack?: () => void;
  children?: ReactNode;
};

export function PinFrame({ title, subtitle, icon = "lock", onBack, children }: PinFrameProps) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [title]);
  const Icon = icon === "success" ? Check : icon === "warning" ? ShieldAlert : icon === "checking" ? LoaderCircle : LockKeyhole;
  return <main className="pin-screen relative mx-auto w-full max-w-md text-center" aria-labelledby={titleId}>
    {onBack && <Button aria-label="Kembali" variant="secondary" size="icon"
      className="pin-back absolute size-12 rounded-full border bg-card" onClick={onBack}>
      <ArrowLeft className="size-5!" aria-hidden="true" />
    </Button>}
    <div className="pin-wordmark font-bold">gostock.</div>
    <div className={cn("pin-icon mx-auto grid size-16 place-items-center rounded-full border bg-card",
      icon === "success" && "app-check text-ready", icon === "warning" && "text-destructive", icon === "checking" && "text-info motion-safe:animate-spin")}>
      <Icon size={25} aria-hidden="true" />
    </div>
    <h1 tabIndex={-1} ref={heading} id={titleId} className="pin-title px-4 font-semibold focus:outline-none">{title}</h1>
    <p className="pin-subtitle px-4 text-muted-foreground">{subtitle}</p>
    {children}
  </main>;
}

type KeypadProps = {
  length: number;
  disabled?: boolean;
  error?: string;
  notice?: string;
  busy?: boolean;
  onDigit: (digit: string) => void;
  onDelete: () => void;
};

export function PINDots({ length, error }: { length: number; error?: string }) {
  return <div className={cn("pin-dots flex justify-center gap-3.5", error && "pin-error-dots")} aria-hidden="true">
    {Array.from({ length: 6 }, (_, index) => <span key={index}
      className={cn("pin-dot size-4 shrink-0 rounded-full border", index < length ? "bg-foreground border-foreground" : "bg-secondary border-muted-foreground/60")} />)}
  </div>;
}

export function PINKeypad({ length, disabled, error, notice, busy, onDigit, onDelete }: KeypadProps) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (disabled || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        onDigit(event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        onDelete();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [disabled, onDigit, onDelete]);
  return <div aria-busy={busy} className="pin-interaction">
    <PINDots length={length} error={error} />
    <p className="sr-only" role="status">{length} dari 6 digit terisi</p>
    <div className="pin-message px-4 text-sm font-medium">
      {busy ? <p role="status" className="text-info">Memeriksa PIN…</p> :
        error ? <p role="alert" className="text-destructive">{error}</p> :
          notice ? <p role="status" className="text-info">{notice}</p> : null}
    </div>
    <div className="relative mx-auto w-fit">
      <fieldset disabled={disabled} aria-label="Keypad PIN" className="pin-keys mx-auto grid w-fit">
        {"123456789".split("").map((digit) => <Key key={digit} label={digit} onClick={() => onDigit(digit)}>{digit}</Key>)}
        <span aria-hidden="true" />
        <Key label="0" onClick={() => onDigit("0")}>0</Key>
        <Key label="Hapus digit" onClick={onDelete}><Delete className="size-7!" aria-hidden="true" /></Key>
      </fieldset>
      {busy && <div aria-hidden="true" className="absolute inset-0 rounded-[28px] bg-[#101113]/52" />}
    </div>
  </div>;
}

function Key({ label, children, onClick }: { label: string; children: ReactNode; onClick: () => void }) {
  return <Button type="button" variant="secondary" aria-label={label} onClick={onClick}
    className="pin-key rounded-full border border-border bg-card p-0 font-medium leading-none tabular-nums active:border-[#626a77] active:bg-[#424850] active:not-disabled:opacity-100 motion-safe:active:not-aria-[haspopup]:translate-y-0 disabled:opacity-100">{children}</Button>;
}

export function PINResult({ onContinue }: { onContinue: () => void }) {
  return <PinFrame title="PIN berhasil diperbarui" subtitle="Masuk kembali dengan PIN baru." icon="success">
    <div className="pin-bottom"><Button className="h-[52px] w-full rounded-full text-base font-semibold" onClick={onContinue}>Masuk kembali</Button></div>
  </PinFrame>;
}
