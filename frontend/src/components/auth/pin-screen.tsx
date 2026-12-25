import { ArrowLeft, Delete } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "./pin-screen.css";

type PinFrameProps = {
  title: string;
  subtitle?: string;
  emphasis?: "prompt" | "heading";
  onBack?: () => void;
  enter?: boolean;
  children?: ReactNode;
};

export function PinFrame({
  title,
  subtitle,
  emphasis = "prompt",
  onBack,
  enter = true,
  children,
}: PinFrameProps) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [title]);

  return (
    <main
      className={cn("pin-screen", enter && "pin-screen-enter")}
      aria-labelledby={titleId}
    >
      {onBack && (
        <Button
          type="button"
          aria-label="Kembali"
          variant="secondary"
          size="icon"
          className="pin-back"
          onClick={onBack}
        >
          <ArrowLeft className="size-5!" aria-hidden="true" />
        </Button>
      )}
      <div className="pin-inner">
        <div className="pin-brand">
          <div className="pin-wordmark">gostock.</div>
          <div className="pin-subbrand">DANS LABEL</div>
        </div>
        <h1
          tabIndex={-1}
          ref={heading}
          id={titleId}
          className={cn(
            "pin-title focus:outline-none",
            emphasis === "heading" && "pin-title-strong",
          )}
        >
          {title}
        </h1>
        {subtitle && <p className="pin-subtitle">{subtitle}</p>}
        {children}
      </div>
    </main>
  );
}

type DotsState = "idle" | "busy" | "error" | "success";

export function PINDots({
  length,
  error,
  busy,
  success,
}: {
  length: number;
  error?: string;
  busy?: boolean;
  success?: boolean;
}) {
  const state: DotsState = success
    ? "success"
    : error
      ? "error"
      : busy
        ? "busy"
        : "idle";

  return (
    <div
      className="pin-dots-row"
      data-state={state}
      aria-hidden="true"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <span
          key={index}
          className="pin-dot"
          data-filled={index < length ? "true" : "false"}
        />
      ))}
    </div>
  );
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

export function PINKeypad({
  length,
  disabled,
  error,
  notice,
  busy,
  onDigit,
  onDelete,
}: KeypadProps) {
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

  return (
    <div aria-busy={busy} className="pin-interaction">
      <PINDots length={length} error={error} busy={busy} />
      <p className="sr-only" role="status">{length} dari 6 digit terisi</p>
      <div className="pin-message">
        {busy ? (
          <p role="status" className="text-muted-foreground">Memeriksa PIN…</p>
        ) : error ? (
          <p role="alert" className="text-destructive">{error}</p>
        ) : notice ? (
          <p role="status" className="text-muted-foreground">{notice}</p>
        ) : null}
      </div>
      <div className="pin-keypad-wrap" data-busy={busy ? "true" : "false"}>
        <fieldset disabled={disabled} aria-label="Keypad PIN" className="pin-keys">
          {"123456789".split("").map((digit) => (
            <Key key={digit} label={digit} onClick={() => onDigit(digit)}>
              {digit}
            </Key>
          ))}
          <span aria-hidden="true" />
          <Key label="0" onClick={() => onDigit("0")}>0</Key>
          <button
            type="button"
            aria-label="Hapus digit"
            onClick={onDelete}
            data-empty={length === 0 ? "true" : "false"}
            className="pin-key pin-key-backspace"
          >
            <Delete size={24} strokeWidth={1.65} aria-hidden="true" />
          </button>
        </fieldset>
      </div>
    </div>
  );
}

function Key({
  label,
  children,
  onClick,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="pin-key"
    >
      {children}
    </button>
  );
}

export function PINResult({ onContinue }: { onContinue: () => void }) {
  return (
    <PinFrame
      title="PIN berhasil diperbarui"
      subtitle="Masuk kembali menggunakan PIN baru Anda."
      emphasis="heading"
    >
      <div className="pin-interaction">
        <PINDots length={6} success />
      </div>
      <div className="pin-bottom">
        <Button
          type="button"
          className="h-[52px] w-full rounded-full text-[15px] font-semibold"
          onClick={onContinue}
        >
          Masuk kembali
        </Button>
      </div>
    </PinFrame>
  );
}
