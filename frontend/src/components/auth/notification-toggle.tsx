import { Bell, BellOff } from "lucide-react";
import { useId } from "react";
import type { NotificationStatus } from "@/api/notifications";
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

export function NotificationToggle({ status, busy, message, error, onToggle }: {
  status: NotificationStatus | undefined;
  busy: boolean;
  message: string | undefined;
  error: string | undefined;
  onToggle: () => Promise<void>;
}) {
  const descriptionId = useId();
  const labelId = useId();
  const enabled = status?.enabled ?? false;
  const unavailable = !status || status.support !== "supported" || status.permission === "denied";

  return (
    <div className="rounded-[26px] bg-secondary px-4 py-3.5 text-secondary-foreground">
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
          aria-busy={busy || undefined}
          disabled={busy || unavailable}
          onClick={() => { void onToggle(); }}
          className="relative h-11 w-[52px] shrink-0 touch-manipulation rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <span
            aria-hidden="true"
            className={cn(
              "absolute inset-x-0 top-1/2 h-8 -translate-y-1/2 rounded-full transition-colors",
              enabled ? "bg-ready" : "bg-muted-foreground/45",
            )}
          >
            <span
              className={cn(
                "absolute top-1 left-1 size-6 rounded-full bg-white shadow transition-transform",
                enabled && "translate-x-5",
              )}
            />
          </span>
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
