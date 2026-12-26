import { Bell, BellOff, Send } from "lucide-react";
import { useId } from "react";
import type { NotificationServerStatus, NotificationStatus } from "@/api/notifications";
import { Button } from "@/components/ui/button";
import { notificationStatusDescription } from "@/lib/notification-bell";
import { cn } from "@/lib/utils";

const supportedEvents = [
  "Pesanan baru masuk",
  "Barang ditambahkan",
  "Barang dikurangi",
  "Pesanan dibatalkan",
  "Pembayaran diterima / lunas",
] as const;

function permissionLabel(status: NotificationStatus | undefined): { text: string; tone: string } {
  if (!status) return { text: "Memeriksa…", tone: "text-muted-foreground" };
  if (status.support === "ios-install-required") return { text: "Perlu instal PWA", tone: "text-keep" };
  if (status.support === "unsupported") return { text: "Tidak didukung", tone: "text-muted-foreground" };
  if (status.permission === "granted") return { text: "Diizinkan", tone: "text-ready" };
  if (status.permission === "denied") return { text: "Ditolak", tone: "text-destructive" };
  return { text: "Belum diminta", tone: "text-muted-foreground" };
}

function pushLabel(
  status: NotificationStatus | undefined,
  serverStatus: NotificationServerStatus | undefined,
): { text: string; tone: string } {
  if (!status) return { text: "Memeriksa…", tone: "text-muted-foreground" };
  if (status.support !== "supported") return { text: "Tidak aktif", tone: "text-muted-foreground" };
  if (status.enabled && serverStatus?.server_subscribed === false) {
    return { text: "Perlu sinkron ulang", tone: "text-keep" };
  }
  if (status.enabled && serverStatus?.server_subscribed) {
    return { text: "Aktif & terdaftar", tone: "text-ready" };
  }
  if (status.enabled) return { text: "Aktif di browser", tone: "text-ready" };
  return { text: "Nonaktif", tone: "text-muted-foreground" };
}

export function NotificationToggle({
  status,
  serverStatus,
  busy,
  testing = false,
  message,
  error,
  testMessage,
  testError,
  onToggle,
  onSendTest,
  embedded,
}: {
  status: NotificationStatus | undefined;
  serverStatus?: NotificationServerStatus | undefined;
  busy: boolean;
  testing?: boolean;
  message: string | undefined;
  error: string | undefined;
  testMessage?: string | undefined;
  testError?: string | undefined;
  onToggle: () => Promise<void>;
  onSendTest?: () => Promise<void>;
  embedded?: boolean;
}) {
  const descriptionId = useId();
  const labelId = useId();
  const enabled = status?.enabled ?? false;
  const unavailable = !status || status.support !== "supported" || status.permission === "denied";
  const perm = permissionLabel(status);
  const push = pushLabel(status, serverStatus);
  const needsResync = enabled && serverStatus?.server_subscribed === false;
  const showRecovery = status && (
    status.permission === "denied" ||
    status.support === "ios-install-required" ||
    status.support === "unsupported" ||
    needsResync ||
    (status.support === "supported" && status.permission === "granted" && !enabled)
  );

  return (
    <div className={cn(embedded ? "px-4 py-3.5 text-foreground" : "rounded-[26px] bg-secondary px-4 py-3.5 text-secondary-foreground")}>
      <div className="flex items-center gap-3">
        {enabled
          ? <Bell aria-hidden="true" className="size-5! shrink-0 text-ready" />
          : <BellOff aria-hidden="true" className="size-5! shrink-0 text-muted-foreground" />}
        <span id={labelId} className="min-w-0 flex-1 text-base font-medium">Notifikasi pesanan</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          aria-busy={busy || undefined}
          disabled={busy || testing || unavailable}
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
        {notificationStatusDescription(status, busy)}
      </p>

      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/70 pt-2.5 text-xs">
        <div>
          <dt className="text-muted-foreground">Status push</dt>
          <dd className={cn("mt-0.5 font-semibold", push.tone)}>{push.text}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Izin browser/PWA</dt>
          <dd className={cn("mt-0.5 font-semibold", perm.tone)}>{perm.text}</dd>
        </div>
      </dl>

      {showRecovery && (
        <div className="mt-2.5 rounded-search border border-border/70 bg-background/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          {status.permission === "denied" ? (
            <>
              <p className="font-semibold text-foreground">Cara memulihkan izin:</p>
              <p className="mt-0.5">iPhone (PWA): buka Pengaturan iPhone → GoStock → Notifikasi → Izinkan. Chrome/Android: ketuk ikon setelan situs di address bar → Notifikasi → Izinkan, lalu muat ulang.</p>
            </>
          ) : status.support === "ios-install-required" ? (
            <p>Web Push di iPhone hanya aktif setelah GoStock dipasang ke Layar Utama lewat tombol Bagikan.</p>
          ) : status.support === "unsupported" ? (
            <p>Gunakan Safari (sebagai aplikasi Layar Utama di iPhone) atau Chrome terbaru melalui HTTPS.</p>
          ) : needsResync ? (
            <p>Perangkat ini belum tercatat aktif di server. Matikan lalu aktifkan kembali tombol di atas.</p>
          ) : (
            <p>Izin sudah ada tetapi langganan push belum aktif. Nyalakan tombol di atas untuk mengaktifkan.</p>
          )}
        </div>
      )}

      {onSendTest && status?.support === "supported" && (
        <div className="mt-3">
          <Button
            type="button"
            variant="secondary"
            className="h-11 w-full rounded-full border border-border/80 bg-card text-xs font-semibold text-foreground dark:border-border/50"
            disabled={!enabled || busy || testing || needsResync}
            onClick={() => { void onSendTest(); }}
          >
            <Send aria-hidden="true" className="size-3.5" />
            {testing ? "Mengirim tes…" : "Kirim notifikasi tes"}
          </Button>
          {!enabled && (
            <p className="mt-1 text-center text-[11px] text-muted-foreground">
              Aktifkan notifikasi dulu untuk mengirim tes ke perangkat ini.
            </p>
          )}
        </div>
      )}

      <details className="mt-3 border-t border-border/70 pt-2 text-xs text-muted-foreground">
        <summary className="flex min-h-[36px] cursor-pointer items-center font-medium text-foreground select-none">
          Jenis notifikasi yang didukung ({supportedEvents.length})
        </summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 pb-1">
          {supportedEvents.map((item) => <li key={item}>{item}</li>)}
        </ul>
        <p className="pb-1 text-[11px]">Dikirim ke perangkat aktif lain (bukan perangkat yang membuat perubahan).</p>
      </details>

      {message && <p role="status" className="mt-2 text-sm text-ready">{message}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      {testMessage && <p role="status" className="mt-2 text-xs leading-relaxed text-ready">{testMessage}</p>}
      {testError && <p role="alert" className="mt-2 text-xs leading-relaxed text-destructive">{testError}</p>}
    </div>
  );
}
