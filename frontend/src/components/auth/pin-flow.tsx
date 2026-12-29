import { useEffect, useRef, useState } from "react";
import { AuthError, changeAdminPIN, loginWithPIN, type AuthSession } from "@/api/auth";
import { PINKeypad, PinFrame } from "./pin-screen";

type Entry = { length: number; error?: string; busy: boolean };

function usePINEntry() {
  const value = useRef("");
  const [entry, setEntry] = useState<Entry>({ length: 0, busy: false });
  const pending = useRef(false);

  function clear(error?: string) {
    pending.current = false;
    value.current = "";
    setEntry({ length: 0, busy: false, error });
  }

  function add(digit: string, complete: (pin: string) => void) {
    if (pending.current || value.current.length >= 6) return;
    value.current += digit;
    const full = value.current.length === 6;
    pending.current = full;
    setEntry({ length: value.current.length, busy: full });
    if (full) complete(value.current);
  }

  function backspace() {
    if (pending.current) return;
    value.current = value.current.slice(0, -1);
    setEntry({ length: value.current.length, busy: false });
  }

  return { entry, clear, add, backspace };
}

function usePINLockout(initialDelay = 0, onExpired?: () => void) {
  const [lockUntil, setLockUntil] = useState(() => Date.now() + initialDelay * 1000);
  const [seconds, setSeconds] = useState(initialDelay);
  const expiredRef = useRef(onExpired);
  useEffect(() => { expiredRef.current = onExpired; }, [onExpired]);
  useEffect(() => {
    if (lockUntil <= Date.now()) return;
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000));
      setSeconds(left);
      if (!left) {
        clearInterval(timer);
        expiredRef.current?.();
      }
    }, 250);
    return () => clearInterval(timer);
  }, [lockUntil]);

  function activate(delay: number) {
    setLockUntil(Date.now() + delay * 1000);
    setSeconds(delay);
  }
  return { seconds, activate };
}

function LockedScreen({ seconds, onBack }: { seconds: number; onBack?: () => void }) {
  const duration = seconds >= 60 ? `${Math.ceil(seconds / 60)} menit` : `${seconds} detik`;
  return (
    <PinFrame
      title="Akses terkunci"
      subtitle="Terlalu banyak percobaan PIN. Coba lagi nanti."
      emphasis="heading"
      onBack={onBack}
    >
      <p role="status" className="mt-10 text-sm font-medium text-destructive">
        Coba lagi setelah {duration}.
      </p>
    </PinFrame>
  );
}

export function LoginScreen({ initialDelay, notice, onAuthenticated, onLockoutExpired }: {
  initialDelay: number;
  notice?: string;
  onAuthenticated: (session: AuthSession) => void;
  onLockoutExpired?: () => void;
}) {
  const pin = usePINEntry();
  const lockout = usePINLockout(initialDelay, onLockoutExpired);

  async function submit(value: string) {
    try {
      onAuthenticated(await loginWithPIN(value));
    } catch (error) {
      if (error instanceof AuthError && error.code === "locked") {
        lockout.activate(error.retryAfter);
        pin.clear();
        return;
      }
      pin.clear(error instanceof Error ? error.message : "PIN gagal diverifikasi.");
    }
  }

  if (lockout.seconds > 0) return <LockedScreen seconds={lockout.seconds} />;
  return (
    <PinFrame title="Masukkan PIN Anda">
      <PINKeypad
        length={pin.entry.length}
        busy={pin.entry.busy}
        disabled={pin.entry.busy}
        error={pin.entry.error}
        notice={pin.entry.length ? undefined : notice}
        onDelete={pin.backspace}
        onDigit={(digit) => pin.add(digit, (value) => { void submit(value); })}
      />
    </PinFrame>
  );
}

const changeTitles = ["Masukkan PIN saat ini", "Masukkan PIN baru", "Konfirmasi PIN baru"] as const;

export function PINChange({ onClose, onChanged, onExpired }: {
  onClose: () => void;
  onChanged: () => void;
  onExpired: () => void;
}) {
  const [step, setStep] = useState(0);
  const current = useRef("");
  const next = useRef("");
  const pin = usePINEntry();
  const lockout = usePINLockout();

  async function advance(value: string) {
    if (step === 0) {
      current.current = value;
      setStep(1);
      pin.clear();
      return;
    }
    if (step === 1) {
      if (value === current.current) {
        pin.clear("PIN baru harus berbeda dari PIN saat ini.");
        return;
      }
      next.current = value;
      setStep(2);
      pin.clear();
      return;
    }
    if (value !== next.current) {
      pin.clear("PIN baru tidak cocok. Coba lagi.");
      return;
    }
    try {
      await changeAdminPIN(current.current, next.current);
      current.current = "";
      next.current = "";
      pin.clear();
      onChanged();
    } catch (error) {
      if (error instanceof AuthError && error.code === "session") {
        onExpired();
        return;
      }
      if (error instanceof AuthError && error.code === "locked") {
        current.current = "";
        next.current = "";
        setStep(0);
        pin.clear();
        lockout.activate(error.retryAfter);
        return;
      }
      if (error instanceof AuthError && error.code === "pin") {
        current.current = "";
        next.current = "";
        setStep(0);
        pin.clear("PIN saat ini salah. Coba lagi.");
        return;
      }
      pin.clear(error instanceof Error ? error.message : "PIN gagal diperbarui.");
    }
  }

  function back() {
    if (step === 0) {
      onClose();
      return;
    }
    next.current = "";
    if (step === 1) current.current = "";
    setStep(step - 1);
    pin.clear();
  }

  if (lockout.seconds > 0) return <LockedScreen seconds={lockout.seconds} onBack={onClose} />;
  return (
    <PinFrame
      title={changeTitles[step]}
      subtitle={`Ganti PIN · Langkah ${step + 1} dari 3`}
      onBack={pin.entry.busy ? undefined : back}
    >
      <PINKeypad
        length={pin.entry.length}
        busy={pin.entry.busy}
        disabled={pin.entry.busy}
        error={pin.entry.error}
        onDelete={pin.backspace}
        onDigit={(digit) => pin.add(digit, (value) => { void advance(value); })}
      />
    </PinFrame>
  );
}
