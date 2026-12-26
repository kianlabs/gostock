// Rekonsiliasi langganan Web Push: izin browser, service worker, dan server
// harus sepakat. Izin hanya diminta dari tindakan eksplisit pengguna
// (enableNotifications); rekonsiliasi saat aplikasi dibuka tidak pernah
// meminta izin dan hanya menyinkronkan langganan yang sudah ada atau yang
// memang pernah diaktifkan di perangkat ini.
import { getDeviceId } from "../lib/device-id.ts";
import { apiRequest } from "./inventory.ts";

export type NotificationSupport = "supported" | "unsupported" | "ios-install-required";
export type NotificationIntent = "enabled" | "disabled" | "unknown";

export interface NotificationStatus {
  support: NotificationSupport;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
  enabled: boolean;
  intent: NotificationIntent;
}

export class NotificationActionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "NotificationActionError";
    this.code = code;
  }
}

const INTENT_STORAGE_KEY = "gostock:notifications-enabled";
const CLEANUP_STORAGE_KEY = "gostock:notifications-cleanup";

export interface SupportInput {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  secureContext: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
}

export function detectNotificationSupport(input: SupportInput): NotificationSupport {
  const ios = /iPad|iPhone|iPod/.test(input.userAgent) ||
    (/Macintosh/.test(input.userAgent) && input.maxTouchPoints > 1);
  // Web Push iOS hanya tersedia untuk aplikasi yang ditambahkan ke Layar Utama.
  if (ios && !input.standalone) return "ios-install-required";
  if (!input.secureContext || !input.hasServiceWorker || !input.hasPushManager || !input.hasNotification) {
    return "unsupported";
  }
  return "supported";
}

export function currentNotificationSupport(): NotificationSupport {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const standalone = (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches) ||
    Boolean((nav as { standalone?: boolean } | undefined)?.standalone);
  return detectNotificationSupport({
    userAgent: nav?.userAgent ?? "",
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    standalone,
    secureContext: typeof isSecureContext !== "undefined" && isSecureContext,
    hasServiceWorker: Boolean(nav && "serviceWorker" in nav),
    hasPushManager: typeof PushManager !== "undefined",
    hasNotification: typeof Notification !== "undefined",
  });
}

function readIntent(): NotificationIntent {
  try {
    const value = localStorage.getItem(INTENT_STORAGE_KEY);
    if (value === "1") return "enabled";
    if (value === "0") return "disabled";
  } catch {
    // Penyimpanan tidak tersedia dianggap belum pernah memilih.
  }
  return "unknown";
}

// Penanda pembersihan tertunda: penonaktifan yang baru berhasil sebagian
// dicoba lagi pada pembukaan aplikasi berikutnya, bukan setiap pembukaan.
function readCleanupPending(): boolean {
  try {
    return localStorage.getItem(CLEANUP_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCleanupPending(pending: boolean) {
  try {
    if (pending) localStorage.setItem(CLEANUP_STORAGE_KEY, "1");
    else localStorage.removeItem(CLEANUP_STORAGE_KEY);
  } catch {
    // Tanpa penyimpanan, status langganan browser tetap menjadi acuan.
  }
}

function writeIntent(intent: NotificationIntent) {
  try {
    if (intent === "unknown") localStorage.removeItem(INTENT_STORAGE_KEY);
    else localStorage.setItem(INTENT_STORAGE_KEY, intent === "enabled" ? "1" : "0");
  } catch {
    // Pilihan tetap berlaku selama sesi lewat status langganan browser.
  }
}

// Hanya jalur detail pesanan internal yang boleh dibuka dari notifikasi.
export function resolveNotificationPath(value: unknown): string {
  return typeof value === "string" && /^\/#\/pesanan\/[1-9]\d*$/.test(value)
    ? value
    : "/#/pesanan";
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// null berarti browser tidak mengekspos kunci langganan; langganan dipakai
// ulang dan disinkronkan, hanya ketidakcocokan terbukti yang memicu daftar ulang.
export function applicationServerKeyMatches(
  subscription: Pick<PushSubscription, "options">,
  vapidPublicKey: string,
): boolean | null {
  const current = subscription.options.applicationServerKey;
  if (!current) return null;
  let expected: Uint8Array;
  try {
    expected = urlBase64ToUint8Array(vapidPublicKey);
  } catch {
    return false;
  }
  const actual = new Uint8Array(current);
  return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
}

export interface SubscriptionPayload {
  device_id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function serializeSubscription(
  subscription: Pick<PushSubscription, "endpoint" | "toJSON" | "getKey">,
  deviceId: string,
): SubscriptionPayload {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh ??
    (subscription.getKey("p256dh") ? base64UrlEncode(subscription.getKey("p256dh")!) : undefined);
  const auth = json.keys?.auth ??
    (subscription.getKey("auth") ? base64UrlEncode(subscription.getKey("auth")!) : undefined);
  if (!subscription.endpoint || !p256dh || !auth) {
    throw new NotificationActionError("subscription", "Langganan notifikasi dari browser tidak lengkap. Coba lagi.");
  }
  return { device_id: deviceId, endpoint: subscription.endpoint, keys: { p256dh, auth } };
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return undefined;
  return navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
}

async function existingRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return undefined;
  return navigator.serviceWorker.getRegistration("/");
}

async function fetchVapidPublicKey(): Promise<string> {
  const config = await apiRequest<{ vapid_public_key?: unknown }>(
    "/api/notifications/config",
    { cache: "no-store" },
    15_000,
  );
  if (typeof config.vapid_public_key !== "string" || config.vapid_public_key.length < 20) {
    throw new NotificationActionError("config", "Konfigurasi notifikasi server belum tersedia. Coba lagi nanti.");
  }
  return config.vapid_public_key;
}

async function saveSubscription(subscription: PushSubscription): Promise<void> {
  const result = await apiRequest<{ enabled?: unknown }>("/api/notifications/subscriptions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(serializeSubscription(subscription, getDeviceId())),
  }, 15_000);
  if (result.enabled !== true) {
    throw new NotificationActionError("save", "Server belum mengonfirmasi notifikasi aktif. Coba lagi.");
  }
}

async function disableOnServer(): Promise<void> {
  const result = await apiRequest<{ enabled?: unknown }>("/api/notifications/subscriptions/disable", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device_id: getDeviceId() }),
  }, 15_000);
  if (result.enabled !== false) {
    throw new NotificationActionError("disable", "Server belum mengonfirmasi notifikasi nonaktif. Coba lagi.");
  }
}

// Service worker tidak bisa membaca localStorage. ID perangkat disimpan juga
// di IndexedDB agar pushsubscriptionchange dapat mengirim langganan baru ke
// server; bila gagal, rekonsiliasi saat aplikasi dibuka memperbaikinya.
function rememberDeviceIdForServiceWorker(): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve();
      const open = indexedDB.open("gostock-notifications", 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains("state")) open.result.createObjectStore("state");
      };
      open.onerror = () => resolve();
      open.onsuccess = () => {
        try {
          const transaction = open.result.transaction("state", "readwrite");
          transaction.objectStore("state").put(getDeviceId(), "device-id");
          transaction.oncomplete = () => { open.result.close(); resolve(); };
          transaction.onerror = () => { open.result.close(); resolve(); };
        } catch {
          open.result.close();
          resolve();
        }
      };
    } catch {
      resolve();
    }
  });
}

async function subscribeWithKey(
  registration: ServiceWorkerRegistration,
  vapidPublicKey: string,
): Promise<{ subscription: PushSubscription; created: boolean }> {
  const existing = await registration.pushManager.getSubscription();
  if (existing && applicationServerKeyMatches(existing, vapidPublicKey) !== false) {
    return { subscription: existing, created: false };
  }
  if (existing) {
    const removed = await existing.unsubscribe();
    if (!removed) {
      throw new NotificationActionError("resubscribe", "Langganan lama belum bisa diganti. Tutup lalu buka lagi aplikasi, kemudian coba lagi.");
    }
  }
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });
  return { subscription, created: true };
}

export async function getNotificationStatus(): Promise<NotificationStatus> {
  const support = currentNotificationSupport();
  const permission = typeof Notification === "undefined" ? "unsupported" : Notification.permission;
  const intent = readIntent();
  let subscribed = false;
  if (support === "supported") {
    try {
      const registration = await existingRegistration();
      subscribed = Boolean(await registration?.pushManager.getSubscription());
    } catch {
      subscribed = false;
    }
  }
  return {
    support,
    permission,
    subscribed,
    intent,
    enabled: support === "supported" && permission === "granted" && subscribed && intent !== "disabled",
  };
}

function friendlyEnableError(error: unknown): Error {
  if (error instanceof NotificationActionError) return error;
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return new NotificationActionError("denied", "Izin notifikasi ditolak. Aktifkan lewat pengaturan browser atau situs, lalu coba lagi.");
  }
  if (error instanceof Error && error.message) return error;
  return new NotificationActionError("enable", "Notifikasi belum bisa diaktifkan. Periksa koneksi lalu coba lagi.");
}

export async function enableNotifications(): Promise<void> {
  const support = currentNotificationSupport();
  if (support === "ios-install-required") {
    throw new NotificationActionError("ios-install-required", "Tambahkan GoStock ke Layar Utama dulu, lalu buka dari ikon tersebut untuk mengaktifkan notifikasi.");
  }
  if (support !== "supported") {
    throw new NotificationActionError("unsupported", "Browser ini belum mendukung notifikasi. Coba Chrome atau Safari versi terbaru.");
  }
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new NotificationActionError("denied", "Izin notifikasi ditolak. Aktifkan lewat pengaturan browser atau situs, lalu coba lagi.");
  }
  try {
    const registered = await registerServiceWorker();
    if (!registered) throw new NotificationActionError("unsupported", "Browser ini belum mendukung notifikasi.");
    const registration = await navigator.serviceWorker.ready.catch(() => registered);
    const vapidPublicKey = await fetchVapidPublicKey();
    const { subscription, created } = await subscribeWithKey(registration, vapidPublicKey);
    try {
      await saveSubscription(subscription);
    } catch (error) {
      // Langganan baru yang belum tercatat di server dibatalkan agar status
      // tombol tetap jujur; langganan lama dibiarkan untuk rekonsiliasi.
      if (created) await subscription.unsubscribe().catch(() => false);
      throw error;
    }
    writeIntent("enabled");
    writeCleanupPending(false);
    await rememberDeviceIdForServiceWorker();
  } catch (error) {
    throw friendlyEnableError(error);
  }
}

export interface DisableResult {
  partialMessage?: string;
}

export interface NotificationServerStatus {
  server_subscribed: boolean;
  active_devices: number;
  vapid_configured: boolean;
}

export async function getNotificationServerStatus(): Promise<NotificationServerStatus | undefined> {
  try {
    const deviceId = encodeURIComponent(getDeviceId());
    return await apiRequest<NotificationServerStatus>(
      `/api/notifications/status?device_id=${deviceId}`,
      { cache: "no-store" },
      10_000,
    );
  } catch {
    return undefined;
  }
}

export interface TestNotificationResult {
  accepted: boolean;
  status: number;
  message: string;
}

export async function sendTestNotification(): Promise<TestNotificationResult> {
  const result = await apiRequest<Partial<TestNotificationResult>>("/api/notifications/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device_id: getDeviceId() }),
  }, 15_000);
  if (result.accepted !== true || typeof result.status !== "number" || typeof result.message !== "string") {
    throw new NotificationActionError("test", "Server belum mengonfirmasi penerimaan notifikasi tes.");
  }
  return { accepted: true, status: result.status, message: result.message };
}

export async function disableNotifications(): Promise<DisableResult> {
  const previousIntent = readIntent();
  writeIntent("disabled");
  let serverError: unknown;
  let localError: unknown;
  // Server dimatikan lebih dulu agar pengiriman berhenti meski pembatalan
  // lokal gagal; kedua langkah tetap dicoba apa pun hasil langkah pertama.
  try {
    await disableOnServer();
  } catch (error) {
    serverError = error;
  }
  try {
    const registration = await existingRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription && !(await subscription.unsubscribe())) {
      throw new NotificationActionError("unsubscribe", "Langganan di perangkat belum bisa dibatalkan.");
    }
  } catch (error) {
    localError = error;
  }
  if (serverError && localError) {
    writeIntent(previousIntent);
    throw new NotificationActionError("disable", "Notifikasi belum bisa dimatikan. Periksa koneksi lalu coba lagi.");
  }
  writeCleanupPending(Boolean(serverError || localError));
  if (serverError) {
    return { partialMessage: "Notifikasi di perangkat ini sudah mati, tetapi server belum terkonfirmasi. Aplikasi akan mencobanya lagi saat dibuka." };
  }
  if (localError) {
    return { partialMessage: "Server sudah berhenti mengirim notifikasi ke perangkat ini, tetapi langganan lokal belum bersih. Aplikasi akan mencobanya lagi saat dibuka." };
  }
  return {};
}

export type ReconciliationDecision = "none" | "sync" | "subscribe" | "unsubscribe";

export function reconciliationDecision(input: {
  permission: NotificationPermission | "unsupported";
  intent: NotificationIntent;
  subscribed: boolean;
}): ReconciliationDecision {
  if (input.permission !== "granted") return "none";
  if (input.intent === "disabled") return input.subscribed ? "unsubscribe" : "none";
  if (input.subscribed) return "sync";
  // Tanpa catatan pilihan dan tanpa langganan, jangan mengaktifkan diam-diam:
  // izin yang tersisa bisa berasal dari pilihan lama yang sudah dimatikan.
  return input.intent === "enabled" ? "subscribe" : "none";
}

let reconciliationInFlight: Promise<ReconciliationDecision> | undefined;

export function reconcileNotifications(): Promise<ReconciliationDecision> {
  reconciliationInFlight ??= reconcileOnce().finally(() => {
    reconciliationInFlight = undefined;
  });
  return reconciliationInFlight;
}

async function reconcileOnce(): Promise<ReconciliationDecision> {
  const intent = readIntent();
  if (intent === "disabled" && readCleanupPending()) {
    const registration = await existingRegistration().catch(() => undefined);
    const subscription = await registration?.pushManager.getSubscription().catch(() => null);
    const results = await Promise.allSettled([disableOnServer(), subscription?.unsubscribe()]);
    if (results.every((result) => result.status === "fulfilled")) writeCleanupPending(false);
    return "unsubscribe";
  }
  if (currentNotificationSupport() !== "supported") return "none";
  const permission = Notification.permission;
  if (permission !== "granted") return "none";
  let registration = await existingRegistration();
  let subscription = await registration?.pushManager.getSubscription() ?? null;
  const decision = reconciliationDecision({ permission, intent, subscribed: Boolean(subscription) });
  if (decision === "none") return decision;
  if (decision === "unsubscribe") {
    const results = await Promise.allSettled([disableOnServer(), subscription?.unsubscribe()]);
    writeCleanupPending(results.some((result) => result.status === "rejected"));
    return decision;
  }
  registration ??= await registerServiceWorker();
  if (!registration) return "none";
  registration = await navigator.serviceWorker.ready.catch(() => registration!);
  const vapidPublicKey = await fetchVapidPublicKey();
  subscription = (await subscribeWithKey(registration, vapidPublicKey)).subscription;
  await saveSubscription(subscription);
  writeIntent("enabled");
  await rememberDeviceIdForServiceWorker();
  return decision;
}
