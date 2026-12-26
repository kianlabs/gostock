import { useCallback, useEffect, useRef, useState } from "react";
import {
  disableNotifications,
  enableNotifications,
  getNotificationServerStatus,
  getNotificationStatus,
  sendTestNotification,
  type NotificationServerStatus,
  type NotificationStatus,
} from "@/api/notifications";

export interface NotificationToggleState {
  status: NotificationStatus | undefined;
  serverStatus: NotificationServerStatus | undefined;
  busy: boolean;
  testing: boolean;
  message: string | undefined;
  error: string | undefined;
  testMessage: string | undefined;
  testError: string | undefined;
  toggle: () => Promise<void>;
  sendTest: () => Promise<void>;
  refresh: () => Promise<void>;
}

// Satu sumber status untuk ikon lonceng dan isi panelnya: status dibaca saat
// komponen dipasang dan disegarkan setiap panel dibuka, agar perubahan izin
// di pengaturan browser langsung terlihat. Izin hanya diminta dari toggle.
export function useNotificationToggle(): NotificationToggleState {
  const [status, setStatus] = useState<NotificationStatus>();
  const [serverStatus, setServerStatus] = useState<NotificationServerStatus>();
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [testMessage, setTestMessage] = useState<string>();
  const [testError, setTestError] = useState<string>();
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const testBusyRef = useRef(false);

  const refresh = useCallback(async () => {
    const [next, nextServer] = await Promise.all([
      getNotificationStatus().catch(() => undefined),
      getNotificationServerStatus().catch(() => undefined),
    ]);
    if (mounted.current && next) setStatus(next);
    if (mounted.current && nextServer) setServerStatus(nextServer);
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
    setTestMessage(undefined);
    setTestError(undefined);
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

  const sendTest = useCallback(async () => {
    if (testBusyRef.current || busyRef.current || !enabled) return;
    testBusyRef.current = true;
    setTesting(true);
    setTestMessage(undefined);
    setTestError(undefined);
    try {
      const result = await sendTestNotification();
      if (mounted.current) setTestMessage(result.message);
    } catch (cause) {
      if (mounted.current) {
        setTestError(cause instanceof Error ? cause.message : "Notifikasi tes belum bisa dikirim. Coba lagi.");
      }
      await refresh();
    } finally {
      testBusyRef.current = false;
      if (mounted.current) setTesting(false);
    }
  }, [enabled, refresh]);

  return { status, serverStatus, busy, testing, message, error, testMessage, testError, toggle, sendTest, refresh };
}

