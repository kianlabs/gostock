import { Bell, BellOff } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  disableNotifications,
  enableNotifications,
  getNotificationStatus,
  type NotificationStatus,
} from "@/api/notifications";
import { cn } from "@/lib/utils";

function statusDescription(status: NotificationStatus | undefined, busy: boolean): string {
  if (busy) return "Memproses…";
  if (!status) return "Memeriksa status notifikasi di perangkat ini…";
  if (status.support === "ios-install-required") {
    return "Di iPhone, ketuk Bagikan lalu “Tambah ke Layar Utama”. Buka GoStock dari ikon itu untuk mengaktifkan notifikasi.";
  }
  if (status.support === "unsupported") {
    return "Browser ini belum mendukung notifikasi. Coba Chrome atau Safari versi terbaru.";
  }
  if (status.permission === "denied") {
    return "Izin notifikasi ditolak. Aktifkan lewat pengaturan browser atau situs, lalu kembali ke sini.";
  }
  if (status.enabled) {
    return "Aktif di perangkat ini. Pesanan baru dan perubahan penting akan muncul sebagai notifikasi.";
  }
  if (status.permission === "granted") {
    return "Izin sudah diberikan, tetapi notifikasi perangkat ini nonaktif.";
  }
  return "Dapatkan pemberitahuan saat ada pesanan baru atau perubahan pesanan.";
}

export function NotificationToggle({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const [status, setStatus] = useState<NotificationStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  const descriptionId = useId();
  const labelId = useId();

  useEffect(() => {
    mounted.current = true;
    void getNotificationStatus().then((next) => {
      if (mounted.current) setStatus(next);
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  const enabled = status?.enabled ?? false;
  const unavailable = !status || status.support !== "supported" || status.permission === "denied";

  async function toggle() {
    if (busy || unavailable) return;
    setBusy(true);
    onBusyChange(true);
    setMessage(undefined);
    setError(undefined);
    try {
      if (enabled) {
        const result = await disableNotifications();
        if (result.partialMessage) setMessage(result.partialMessage);
        else setMessage("Notifikasi dimatikan di perangkat ini.");
      } else {
        await enableNotifications();
        setMessage("Notifikasi aktif di perangkat ini.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Notifikasi belum bisa diubah. Coba lagi.");
    } finally {
      const next = await getNotificationStatus().catch(() => undefined);
      if (mounted.current) {
        if (next) setStatus(next);
        setBusy(false);
      }
      onBusyChange(false);
    }
  }

  return (
    <div className="rounded-[26px] bg-[#25282c] px-4 py-3.5">
      <div className="flex items-center gap-3">
        {enabled
          ? <Bell aria-hidden="true" className="size-5! shrink-0" />
          : <BellOff aria-hidden="true" className="size-5! shrink-0 text-muted-foreground" />}
        <span id={labelId} className="min-w-0 flex-1 text-base">Notifikasi pesanan</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          disabled={busy || unavailable}
          onClick={() => { void toggle(); }}
          className={cn(
            "relative h-8 w-[52px] shrink-0 touch-manipulation rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
            enabled ? "bg-ready" : "bg-[#3a3e44]",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "absolute top-1 left-1 size-6 rounded-full bg-white shadow transition-transform",
              enabled && "translate-x-5",
            )}
          />
        </button>
      </div>
      <p id={descriptionId} className="mt-2 text-sm text-muted-foreground">
        {statusDescription(status, busy)}
      </p>
      {message && <p role="status" className="mt-2 text-sm text-ready">{message}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}
