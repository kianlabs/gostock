// Service worker GoStock hanya untuk Web Push. Tidak ada fetch handler dan
// tidak ada cache: data terautentikasi tidak pernah disimpan di perangkat
// oleh service worker, dan aplikasi selalu membaca data terbaru dari server.

const ICON_URL = "/assets/icon-192-v2.png";
const BADGE_URL = "/assets/badge-96-v2.png";
const FALLBACK_PATH = "/#/pesanan";

// Hanya jalur detail pesanan internal yang boleh dibuka dari notifikasi,
// apa pun isi payload yang diterima.
function resolveNotificationPath(value) {
  return typeof value === "string" && /^\/#\/pesanan\/[1-9]\d*$/.test(value)
    ? value
    : FALLBACK_PATH;
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const title = typeof payload.title === "string" && payload.title.trim()
    ? payload.title.trim()
    : "GoStock";
  // Body string kosong memang disengaja (pesanan masuk hanya satu kalimat
  // judul); fallback hanya untuk payload rusak/tanpa body.
  const body = typeof payload.body === "string"
    ? payload.body.trim()
    : "Ada pembaruan pesanan.";
  const path = resolveNotificationPath(payload.url);
  const tag = Number.isSafeInteger(payload.order_id) && payload.order_id > 0
    ? `gostock-order-${payload.order_id}-${typeof payload.event_type === "string" ? payload.event_type : "update"}`
    : "gostock-update";
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: ICON_URL,
    badge: BADGE_URL,
    tag,
    renotify: true,
    data: { url: path },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = resolveNotificationPath(event.notification.data?.url);
  const targetUrl = new URL(path, self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const sameOrigin = windows.filter((client) => {
      try {
        return new URL(client.url).origin === self.location.origin;
      } catch {
        return false;
      }
    });
    const client = sameOrigin.find((candidate) => candidate.focused) ??
      sameOrigin.find((candidate) => candidate.visibilityState === "visible") ??
      sameOrigin[0];
    if (!client) {
      await self.clients.openWindow(targetUrl);
      return;
    }
    await client.focus();
    // Navigasi hash melewati penjaga draft aplikasi: formulir yang belum
    // disimpan tetap meminta konfirmasi sebelum ditinggalkan.
    if (typeof client.navigate === "function") {
      try {
        await client.navigate(targetUrl);
        return;
      } catch {
        // Lanjut ke pesan ke halaman di bawah.
      }
    }
    client.postMessage({ type: "gostock:notification-click", url: path });
  })());
});

// ID perangkat dibaca dari IndexedDB (ditulis halaman saat notifikasi
// diaktifkan) karena service worker tidak bisa membaca localStorage.
function readDeviceId() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(undefined);
      const open = indexedDB.open("gostock-notifications", 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains("state")) open.result.createObjectStore("state");
      };
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        try {
          const request = open.result.transaction("state", "readonly").objectStore("state").get("device-id");
          request.onsuccess = () => {
            const value = request.result;
            open.result.close();
            resolve(typeof value === "string" ? value : undefined);
          };
          request.onerror = () => { open.result.close(); resolve(undefined); };
        } catch {
          open.result.close();
          resolve(undefined);
        }
      };
    } catch {
      resolve(undefined);
    }
  });
}

function urlBase64ToUint8Array(base64Url) {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

async function saveSubscription(subscription) {
  const deviceId = await readDeviceId();
  if (!deviceId) return false;
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false;
  // Cookie sesi ikut terkirim same-origin; bila sesi sudah berakhir server
  // menolak dan rekonsiliasi saat aplikasi dibuka memperbaiki langganan.
  const response = await fetch("/api/notifications/subscriptions", {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      device_id: deviceId,
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    }),
  });
  return response.ok;
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    try {
      let subscription = event.newSubscription ?? null;
      if (!subscription) {
        let applicationServerKey = event.oldSubscription?.options?.applicationServerKey ?? null;
        if (!applicationServerKey) {
          const response = await fetch("/api/notifications/config", {
            credentials: "same-origin",
            cache: "no-store",
          });
          if (!response.ok) return;
          const config = await response.json();
          if (typeof config.vapid_public_key !== "string") return;
          applicationServerKey = urlBase64ToUint8Array(config.vapid_public_key);
        }
        subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
      }
      const saved = await saveSubscription(subscription).catch(() => false);
      if (!saved) {
        const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of windows) client.postMessage({ type: "gostock:subscription-changed" });
      }
    } catch {
      // Rekonsiliasi saat aplikasi berikutnya dibuka memulihkan langganan.
    }
  })());
});
