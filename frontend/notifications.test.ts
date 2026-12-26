import assert from "node:assert/strict";
import test from "node:test";
import {
  applicationServerKeyMatches,
  detectNotificationSupport,
  disableNotifications,
  enableNotifications,
  getNotificationServerStatus,
  getNotificationStatus,
  reconcileNotifications,
  reconciliationDecision,
  registerServiceWorker,
  resolveNotificationPath,
  sendTestNotification,
  serializeSubscription,
  urlBase64ToUint8Array,
} from "./src/api/notifications.ts";
import { getDeviceId, isValidDeviceId } from "./src/lib/device-id.ts";

const DEVICE_ID = "123e4567-e89b-42d3-a456-426614174000";
const VAPID_KEY = Buffer.alloc(65, 7).toString("base64url");

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function defineGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

interface BrowserMock {
  permission: NotificationPermission;
  subscription: Record<string, unknown> | null;
  subscribeCalls: unknown[];
  unsubscribeCalls: number;
  requestPermissionCalls: number;
  registerCalls: unknown[][];
  fetchCalls: { url: string; init?: RequestInit }[];
  storage: ReturnType<typeof fakeStorage>;
  fetchHandler: (url: string, init?: RequestInit) => Response;
}

function makeSubscription(endpoint = "https://fcm.googleapis.com/fcm/send/abc", key: Uint8Array | null = urlBase64ToUint8Array(VAPID_KEY)) {
  return {
    endpoint,
    options: { applicationServerKey: key ? key.buffer : null, userVisibleOnly: true },
    toJSON: () => ({
      endpoint,
      keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 5).toString("base64url") },
    }),
    getKey: () => null,
    unsubscribe: async () => true,
  };
}

function installBrowser(t: { after: (fn: () => void) => void }, overrides: Partial<BrowserMock> = {}): BrowserMock {
  const mock: BrowserMock = {
    permission: "granted",
    subscription: null,
    subscribeCalls: [],
    unsubscribeCalls: 0,
    requestPermissionCalls: 0,
    registerCalls: [],
    fetchCalls: [],
    storage: fakeStorage({ "gostock:device-id": DEVICE_ID }),
    fetchHandler: (url, init) => {
      if (url.endsWith("/config")) return Response.json({ vapid_public_key: VAPID_KEY });
      if (init?.method === "PUT") return Response.json({ enabled: true });
      return Response.json({ enabled: false });
    },
    ...overrides,
  };
  const registration = {
    scope: "http://localhost/",
    pushManager: {
      getSubscription: async () => mock.subscription,
      subscribe: async (options: unknown) => {
        mock.subscribeCalls.push(options);
        const created = makeSubscription();
        const unsubscribe = created.unsubscribe.bind(created);
        created.unsubscribe = async () => {
          mock.unsubscribeCalls += 1;
          const result = await unsubscribe();
          if (result) mock.subscription = null;
          return result;
        };
        mock.subscription = created;
        return mock.subscription;
      },
    },
  };
  const originalSubscription = mock.subscription as { unsubscribe?: () => Promise<boolean> } | null;
  if (originalSubscription?.unsubscribe) {
    const unsubscribe = originalSubscription.unsubscribe.bind(originalSubscription);
    originalSubscription.unsubscribe = async () => {
      mock.unsubscribeCalls += 1;
      const result = await unsubscribe();
      if (result) mock.subscription = null;
      return result;
    };
  }
  defineGlobal("localStorage", mock.storage);
  defineGlobal("isSecureContext", true);
  defineGlobal("PushManager", class PushManager {});
  defineGlobal("Notification", {
    get permission() { return mock.permission; },
    requestPermission: async () => {
      mock.requestPermissionCalls += 1;
      return mock.permission;
    },
  });
  defineGlobal("window", { matchMedia: () => ({ matches: false }) });
  defineGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130",
    maxTouchPoints: 5,
    serviceWorker: {
      register: async (...args: unknown[]) => {
        mock.registerCalls.push(args);
        return registration;
      },
      getRegistration: async () => registration,
      ready: Promise.resolve(registration),
    },
  });
  defineGlobal("fetch", async (url: string, init?: RequestInit) => {
    mock.fetchCalls.push({ url, init });
    return mock.fetchHandler(url, init);
  });
  t.after(() => {
    for (const name of ["localStorage", "PushManager", "Notification", "window", "navigator", "fetch"]) {
      Reflect.deleteProperty(globalThis, name);
    }
    defineGlobal("isSecureContext", undefined);
  });
  return mock;
}

test("dukungan terdeteksi untuk iOS belum terpasang, tidak aman, dan browser lengkap", () => {
  const base = {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    maxTouchPoints: 5,
    standalone: false,
    secureContext: true,
    hasServiceWorker: true,
    hasPushManager: false,
    hasNotification: false,
  };
  assert.equal(detectNotificationSupport(base), "ios-install-required");
  assert.equal(detectNotificationSupport({ ...base, standalone: true, hasPushManager: true, hasNotification: true }), "supported");
  assert.equal(detectNotificationSupport({ ...base, standalone: true }), "unsupported");
  assert.equal(detectNotificationSupport({ ...base, userAgent: "Chrome", secureContext: false, hasPushManager: true, hasNotification: true }), "unsupported");
});

test("ID perangkat persisten, valid, dan nilai rusak diganti", () => {
  const storage = fakeStorage();
  let generated = 0;
  const generate = () => {
    generated += 1;
    return DEVICE_ID;
  };
  assert.equal(getDeviceId(storage, generate), DEVICE_ID);
  assert.equal(getDeviceId(storage, generate), DEVICE_ID);
  assert.equal(generated, 1);
  assert.equal(isValidDeviceId(DEVICE_ID), true);
  assert.equal(isValidDeviceId("bukan-uuid"), false);
  const broken = fakeStorage({ "gostock:device-id": "rusak" });
  assert.equal(getDeviceId(broken, generate), DEVICE_ID);
  assert.equal(broken.values.get("gostock:device-id"), DEVICE_ID);
});

test("payload langganan dan jalur klik sesuai kontrak backend", () => {
  const payload = serializeSubscription(makeSubscription() as never, DEVICE_ID);
  assert.equal(payload.device_id, DEVICE_ID);
  assert.equal(payload.endpoint, "https://fcm.googleapis.com/fcm/send/abc");
  assert.equal(Buffer.from(payload.keys.p256dh, "base64url").length, 65);
  assert.equal(Buffer.from(payload.keys.auth, "base64url").length, 16);
  assert.equal(resolveNotificationPath("/#/pesanan/42"), "/#/pesanan/42");
  assert.equal(resolveNotificationPath("https://jahat.example/#/pesanan/42"), "/#/pesanan");
  assert.equal(resolveNotificationPath("/#/pesanan/0"), "/#/pesanan");
  assert.equal(resolveNotificationPath(undefined), "/#/pesanan");
});

test("kecocokan kunci VAPID membedakan sama, beda, dan tidak terekspos", () => {
  assert.equal(applicationServerKeyMatches(makeSubscription() as never, VAPID_KEY), true);
  const otherKey = Buffer.alloc(65, 9).toString("base64url");
  assert.equal(applicationServerKeyMatches(makeSubscription() as never, otherKey), false);
  assert.equal(applicationServerKeyMatches(makeSubscription("https://fcm.googleapis.com/x", null) as never, VAPID_KEY), null);
});

test("keputusan rekonsiliasi tidak pernah mengaktifkan tanpa pilihan pengguna", () => {
  assert.equal(reconciliationDecision({ permission: "default", intent: "enabled", subscribed: false }), "none");
  assert.equal(reconciliationDecision({ permission: "denied", intent: "enabled", subscribed: true }), "none");
  assert.equal(reconciliationDecision({ permission: "granted", intent: "unknown", subscribed: false }), "none");
  assert.equal(reconciliationDecision({ permission: "granted", intent: "unknown", subscribed: true }), "sync");
  assert.equal(reconciliationDecision({ permission: "granted", intent: "enabled", subscribed: false }), "subscribe");
  assert.equal(reconciliationDecision({ permission: "granted", intent: "disabled", subscribed: true }), "unsubscribe");
  assert.equal(reconciliationDecision({ permission: "granted", intent: "disabled", subscribed: false }), "none");
});

test("registrasi service worker memakai cakupan akar", async (t) => {
  const mock = installBrowser(t);
  await registerServiceWorker();
  assert.deepEqual(mock.registerCalls, [["/sw.js", { scope: "/", updateViaCache: "none" }]]);
});

test("mengaktifkan meminta izin hanya saat tindakan eksplisit lalu menyimpan langganan", async (t) => {
  const mock = installBrowser(t, { permission: "default" });
  mock.permission = "default";
  // Izin berubah menjadi granted sebagai hasil permintaan pengguna.
  const notification = (globalThis as { Notification: { requestPermission: () => Promise<string> } }).Notification;
  notification.requestPermission = async () => {
    mock.requestPermissionCalls += 1;
    mock.permission = "granted";
    return "granted";
  };
  await enableNotifications();
  assert.equal(mock.requestPermissionCalls, 1);
  assert.equal(mock.subscribeCalls.length, 1);
  const put = mock.fetchCalls.find((call) => call.init?.method === "PUT");
  assert.ok(put);
  const body = JSON.parse(String(put.init?.body)) as { device_id: string };
  assert.equal(body.device_id, DEVICE_ID);
  assert.equal(mock.storage.values.get("gostock:notifications-enabled"), "1");
  const status = await getNotificationStatus();
  assert.equal(status.enabled, true);
});

test("izin ditolak menghasilkan pesan Indonesia dan tidak berlangganan", async (t) => {
  const mock = installBrowser(t, { permission: "denied" });
  await assert.rejects(enableNotifications(), /Izin notifikasi ditolak/);
  assert.equal(mock.subscribeCalls.length, 0);
  assert.equal(mock.requestPermissionCalls, 0);
  const status = await getNotificationStatus();
  assert.equal(status.permission, "denied");
  assert.equal(status.enabled, false);
});

test("kegagalan simpan server membatalkan langganan baru agar tombol tidak nyangkut", async (t) => {
  const mock = installBrowser(t, {
    fetchHandler: (url) => url.endsWith("/config")
      ? Response.json({ vapid_public_key: VAPID_KEY })
      : Response.json({ error: "Server sibuk." }, { status: 500 }),
  });
  await assert.rejects(enableNotifications(), /Server sibuk/);
  assert.equal(mock.subscription, null);
  assert.equal(mock.storage.values.get("gostock:notifications-enabled"), undefined);
});

test("menonaktifkan mencoba server dan lokal meski salah satu gagal", async (t) => {
  const subscription = makeSubscription();
  const mock = installBrowser(t, {
    subscription: subscription as never,
    storage: fakeStorage({ "gostock:device-id": DEVICE_ID, "gostock:notifications-enabled": "1" }),
    fetchHandler: () => Response.json({ error: "Server sibuk." }, { status: 500 }),
  });
  const result = await disableNotifications();
  assert.match(result.partialMessage ?? "", /server belum terkonfirmasi/);
  assert.equal(mock.unsubscribeCalls, 1);
  assert.equal(mock.storage.values.get("gostock:notifications-enabled"), "0");
  assert.equal(mock.storage.values.get("gostock:notifications-cleanup"), "1");
});

test("rekonsiliasi menyinkronkan langganan lama dan mengganti kunci VAPID yang berubah", async (t) => {
  const oldKey = urlBase64ToUint8Array(Buffer.alloc(65, 9).toString("base64url"));
  const mock = installBrowser(t, {
    subscription: makeSubscription("https://fcm.googleapis.com/fcm/send/lama", oldKey) as never,
    storage: fakeStorage({ "gostock:device-id": DEVICE_ID, "gostock:notifications-enabled": "1" }),
  });
  const decision = await reconcileNotifications();
  assert.equal(decision, "sync");
  assert.equal(mock.unsubscribeCalls, 1);
  assert.equal(mock.subscribeCalls.length, 1);
  assert.equal(mock.requestPermissionCalls, 0);
  assert.ok(mock.fetchCalls.some((call) => call.init?.method === "PUT"));
});

test("rekonsiliasi tanpa pilihan pengguna tidak berlangganan diam-diam", async (t) => {
  const mock = installBrowser(t);
  assert.equal(await reconcileNotifications(), "none");
  assert.equal(mock.subscribeCalls.length, 0);
  assert.equal(mock.fetchCalls.length, 0);
});

test("status server dan notifikasi tes mengembalikan hasil jujur", async (t) => {
  installBrowser(t, {
    fetchHandler: (url) => {
      if (url.includes("/status")) {
        return Response.json({ server_subscribed: true, active_devices: 2, vapid_configured: true });
      }
      if (url.endsWith("/test")) {
        return Response.json({ accepted: true, status: 201, message: "Diterima layanan push (HTTP 201)." });
      }
      return Response.json({ vapid_public_key: VAPID_KEY });
    },
  });
  const server = await getNotificationServerStatus();
  assert.deepEqual(server, { server_subscribed: true, active_devices: 2, vapid_configured: true });

  const testResult = await sendTestNotification();
  assert.equal(testResult.accepted, true);
  assert.equal(testResult.status, 201);
});
