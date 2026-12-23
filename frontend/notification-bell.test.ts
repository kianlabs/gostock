import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { NotificationStatus } from "./src/api/notifications.ts";
import { notificationBellLabel, notificationBellState } from "./src/lib/notification-bell.ts";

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
