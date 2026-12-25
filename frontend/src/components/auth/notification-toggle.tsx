import { Bell, BellOff } from "lucide-react";
import { useId } from "react";
import type { NotificationStatus } from "@/api/notifications";
import { notificationStatusDescription } from "@/lib/notification-bell";
import { cn } from "@/lib/utils";

export function NotificationToggle({ status, busy, message, error, onToggle, embedded }: {
  status: NotificationStatus | undefined;
  busy: boolean;
  message: string | undefined;
  error: string | undefined;
  onToggle: () => Promise<void>;
  embedded?: boolean;
}) {
  const descriptionId = useId();
  const labelId = useId();
  const enabled = status?.enabled ?? false;
  const unavailable = !status || status.support !== "supported" || status.permission === "denied";

  return (
    <div className={cn(embedded ? "px-4 py-3.5 text-foreground" : "rounded-[26px] bg-secondary px-4 py-3.5 text-secondary-foreground")}>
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
        {notificationStatusDescription(status, busy)}
      </p>
      {message && <p role="status" className="mt-2 text-sm text-ready">{message}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}
