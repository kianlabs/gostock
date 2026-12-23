import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { detectNotificationSupport, type NotificationStatus } from "./src/api/notifications.ts";
import {
  notificationBellLabel,
  notificationBellState,
  notificationStatusDescription,
} from "./src/lib/notification-bell.ts";

function status(overrides: Partial<NotificationStatus>): NotificationStatus {
  return {
    support: "supported",
    permission: "default",
    subscribed: false,
    enabled: false,
    intent: "unknown",
    ...overrides,
  };
}

test("ikon lonceng aktif hanya saat notifikasi benar-benar aktif", () => {
  assert.equal(
    notificationBellState(status({ permission: "granted", subscribed: true, enabled: true, intent: "enabled" })),
    "enabled",
  );
  assert.match(notificationBellLabel("enabled"), /aktif/);
});

test("ikon lonceng nonaktif saat didukung tetapi belum diaktifkan", () => {
  assert.equal(notificationBellState(status({})), "disabled");
  assert.equal(
    notificationBellState(status({ permission: "granted", subscribed: false, intent: "disabled" })),
    "disabled",
  );
  assert.equal(
    notificationBellState(status({ permission: "denied" })),
    "disabled",
  );
  assert.match(notificationBellLabel("disabled"), /nonaktif/);
});

test("ikon lonceng tetap ada dengan penjelasan saat tidak didukung", () => {
  assert.equal(
    notificationBellState(status({ support: "unsupported", permission: "unsupported" })),
    "unsupported",
  );
  assert.equal(
    notificationBellState(status({ support: "ios-install-required" })),
    "unsupported",
  );
  assert.match(notificationBellLabel("unsupported"), /tidak tersedia/);
});

test("status belum diketahui tidak diklaim aktif", () => {
  assert.equal(notificationBellState(undefined), "loading");
  assert.match(notificationBellLabel("loading"), /Memeriksa/);
});

test("pengaturan notifikasi tidak diduplikasi di menu Administrator", () => {
  const adminMenu = readFileSync(new URL("./src/components/auth/admin-menu.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(adminMenu, /NotificationToggle|notification-toggle|Notifikasi pesanan/);

  const headerActions = readFileSync(new URL("./src/components/auth/header-actions.tsx", import.meta.url), "utf8");
  assert.match(headerActions, /<NotificationBell \/>/);
  assert.match(headerActions, /<AdminMenu \/>/);
  assert.ok(
    headerActions.indexOf("<NotificationBell />") < headerActions.indexOf("<AdminMenu />"),
    "lonceng berada di sebelah tombol Administrator",
  );

  const bell = readFileSync(new URL("./src/components/auth/notification-bell.tsx", import.meta.url), "utf8");
  assert.match(bell, /aria-expanded/);
  assert.match(bell, /aria-controls/);
  assert.match(bell, /<NotificationToggle/);
});

test("deskripsi panel memakai copy final saat didukung, aktif maupun nonaktif", () => {
  const expected = "Terima pemberitahuan aktivitas pesanan dari perangkat lain.";
  assert.equal(notificationStatusDescription(status({}), false), expected);
  assert.equal(
    notificationStatusDescription(
      status({ permission: "granted", subscribed: true, enabled: true, intent: "enabled" }),
      false,
    ),
    expected,
  );
  assert.equal(
    notificationStatusDescription(status({ permission: "granted", intent: "disabled" }), false),
    expected,
  );
});

test("pesan tidak didukung membedakan browser tidak kompatibel dan iPhone belum memasang PWA", () => {
  const browser = notificationStatusDescription(
    status({ support: "unsupported", permission: "unsupported" }),
    false,
  );
  assert.equal(
    browser,
    "Browser ini tidak kompatibel dengan notifikasi pesanan. Coba Chrome atau Safari versi terbaru.",
  );
  assert.doesNotMatch(browser, /Tambah ke Layar Utama/);

  const iphone = notificationStatusDescription(
    status({ support: "ios-install-required", permission: "unsupported" }),
    false,
  );
  assert.equal(
    iphone,
    "Di iPhone, ketuk Bagikan lalu “Tambah ke Layar Utama”. Buka GoStock dari ikon itu untuk mengaktifkan notifikasi.",
  );
  assert.notEqual(browser, iphone);
});

test("deteksi iOS belum standalone mengarah ke panduan Layar Utama, bukan pesan browser", () => {
  const support = detectNotificationSupport({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    maxTouchPoints: 5,
    standalone: false,
    secureContext: true,
    hasServiceWorker: true,
    hasPushManager: false,
    hasNotification: false,
  });
  assert.equal(support, "ios-install-required");
  assert.match(
    notificationStatusDescription(status({ support, permission: "unsupported" }), false),
    /Tambah ke Layar Utama/,
  );
});
