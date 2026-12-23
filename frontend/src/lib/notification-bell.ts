import type { NotificationStatus } from "../api/notifications.ts";

// Keadaan ikon lonceng di header: Bell hanya saat notifikasi benar-benar
// aktif di perangkat ini; keadaan lain memakai BellOff, termasuk browser
// yang tidak mendukung Web Push dan iPhone yang belum memasang PWA.
export type NotificationBellState = "enabled" | "disabled" | "unsupported" | "loading";

export function notificationBellState(
  status: NotificationStatus | undefined,
): NotificationBellState {
  if (!status) return "loading";
  if (status.support !== "supported") return "unsupported";
  return status.enabled ? "enabled" : "disabled";
}

export function notificationBellLabel(state: NotificationBellState): string {
  switch (state) {
    case "enabled":
      return "Notifikasi pesanan aktif, buka pengaturan notifikasi";
    case "disabled":
      return "Notifikasi pesanan nonaktif, buka pengaturan notifikasi";
    case "unsupported":
      return "Notifikasi tidak tersedia di browser ini, buka penjelasan notifikasi";
    case "loading":
      return "Memeriksa status notifikasi, buka pengaturan notifikasi";
  }
}
