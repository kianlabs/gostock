import { useCallback, useEffect, useRef, useState } from "react";
import {
  disableNotifications,
  enableNotifications,
  getNotificationStatus,
  type NotificationStatus,
} from "@/api/notifications";

export interface NotificationToggleState {
  status: NotificationStatus | undefined;
  busy: boolean;
  message: string | undefined;
  error: string | undefined;
  toggle: () => Promise<void>;
  refresh: () => Promise<void>;
}

// Satu sumber status untuk ikon lonceng dan isi panelnya: status dibaca saat
// komponen dipasang dan disegarkan setiap panel dibuka, agar perubahan izin
// di pengaturan browser langsung terlihat. Izin hanya diminta dari toggle.
export function useNotificationToggle(): NotificationToggleState {
  const [status, setStatus] = useState<NotificationStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  const busyRef = useRef(false);

  const refresh = useCallback(async () => {
    const next = await getNotificationStatus().catch(() => undefined);
    if (mounted.current && next) setStatus(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const enabled = status?.enabled ?? false;
  const unavailable = !status || status.support !== "supported" || status.permission === "denied";

  const toggle = useCallback(async () => {
    if (busyRef.current || unavailable) return;
    busyRef.current = true;
    setBusy(true);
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
      await refresh();
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [enabled, refresh, unavailable]);

  return { status, busy, message, error, toggle, refresh };
}

