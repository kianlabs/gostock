import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

type Handler = (event: Record<string, unknown>) => void;

async function loadServiceWorker() {
  const handlers = new Map<string, Handler>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const clients: Record<string, unknown>[] = [];
  const selfMock = {
    location: { origin: "https://stok.example" },
    skipWaiting: async () => undefined,
    clients: {
      claim: async () => undefined,
      matchAll: async () => clients,
      openWindow: async (url: string) => { opened.push(url); },
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
      pushManager: {
        subscribe: async () => ({
          toJSON: () => ({
            endpoint: "https://fcm.googleapis.com/fcm/send/baru",
            keys: { p256dh: "kunci", auth: "rahasia" },
          }),
        }),
      },
    },
    addEventListener: (name: string, handler: Handler) => { handlers.set(name, handler); },
  };
  Object.defineProperty(globalThis, "self", { value: selfMock, configurable: true, writable: true });
  const source = await readFile(new URL("./public/sw.js", import.meta.url), "utf8");
  // Jalankan berkas yang sama persis dengan yang dikirim ke browser.
  new Function(source)();
  return { handlers, shown, opened, clients, source };
}

function waitableEvent(extra: Record<string, unknown> = {}) {
  let waited: Promise<unknown> | undefined;
  return {
    event: {
      ...extra,
      waitUntil: (promise: Promise<unknown>) => { waited = promise; },
    },
    done: async () => { await waited; },
  };
}

test("service worker menampilkan notifikasi payload dan menolak URL asing", async () => {
  const { handlers, shown } = await loadServiceWorker();
  const push = handlers.get("push");
  assert.ok(push);
  const first = waitableEvent({
    data: {
      json: () => ({
        title: "Pesanan masuk atas nama Sari",
        body: "",
        order_id: 42,
        event_type: "order_created",
        url: "/#/pesanan/42",
      }),
    },
  });
  push(first.event);
  await first.done();
  assert.equal(shown[0].title, "Pesanan masuk atas nama Sari");
  assert.equal(shown[0].options.body, "");
  assert.equal(shown[0].options.icon, "/assets/icon-192-v2.png");
  assert.deepEqual(shown[0].options.data, { url: "/#/pesanan/42" });

  const foreign = waitableEvent({
    data: { json: () => ({ title: "X", body: "Y", url: "https://jahat.example/curi" }) },
  });
  push(foreign.event);
  await foreign.done();
  assert.deepEqual(shown[1].options.data, { url: "/#/pesanan" });
});

test("klik notifikasi memfokuskan jendela lama dan membuka detail pesanan", async () => {
  const { handlers, opened, clients } = await loadServiceWorker();
  const navigated: string[] = [];
  let focused = false;
  clients.push({
    url: "https://stok.example/#/beranda",
    focused: false,
    visibilityState: "visible",
    focus: async () => { focused = true; },
    navigate: async (url: string) => { navigated.push(url); },
    postMessage: () => undefined,
  });
  const click = handlers.get("notificationclick");
  assert.ok(click);
  const existing = waitableEvent({
    notification: { close: () => undefined, data: { url: "/#/pesanan/42" } },
  });
  click(existing.event);
  await existing.done();
  assert.equal(focused, true);
  assert.deepEqual(navigated, ["https://stok.example/#/pesanan/42"]);
  assert.deepEqual(opened, []);

  clients.length = 0;
  const fresh = waitableEvent({
    notification: { close: () => undefined, data: { url: "/#/pesanan/7" } },
  });
  click(fresh.event);
  await fresh.done();
  assert.deepEqual(opened, ["https://stok.example/#/pesanan/7"]);
});

test("service worker tanpa cache dan tanpa fetch handler", async () => {
  const { handlers, source } = await loadServiceWorker();
  assert.equal(handlers.has("fetch"), false);
  assert.doesNotMatch(source, /caches\./);
  assert.ok(handlers.has("pushsubscriptionchange"));
});

test("service worker memakai fallback hanya bila body tidak ada", async () => {
  const { handlers, shown } = await loadServiceWorker();
  const push = handlers.get("push");
  assert.ok(push);
  const rusak = waitableEvent({ data: { json: () => ({ title: "GoStock" }) } });
  push(rusak.event);
  await rusak.done();
  assert.equal(shown[0].options.body, "Ada pembaruan pesanan.");
});
