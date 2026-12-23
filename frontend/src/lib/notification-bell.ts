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

// Deskripsi panel lonceng (popover desktop dan bottom sheet mobile memakai
// teks yang sama). Browser yang tidak kompatibel dan iPhone yang belum
// memasang PWA mendapat penjelasan berbeda; keadaan didukung lainnya memakai
// deskripsi umum yang sama, aktif maupun nonaktif.
export function notificationStatusDescription(
  status: NotificationStatus | undefined,
  busy: boolean,
): string {
  if (busy) return "Memproses…";
  if (!status) return "Memeriksa status notifikasi di perangkat ini…";
  if (status.support === "ios-install-required") {
    return "Di iPhone, ketuk Bagikan lalu “Tambah ke Layar Utama”. Buka GoStock dari ikon itu untuk mengaktifkan notifikasi.";
  }
  if (status.support === "unsupported") {
    return "Browser ini tidak kompatibel dengan notifikasi pesanan. Coba Chrome atau Safari versi terbaru.";
  }
  if (status.permission === "denied") {
    return "Izin notifikasi ditolak. Aktifkan lewat pengaturan browser atau situs, lalu kembali ke sini.";
  }
  return "Terima pemberitahuan aktivitas pesanan dari perangkat lain.";
}
