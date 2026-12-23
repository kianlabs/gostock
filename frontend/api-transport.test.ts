import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { apiRequest, InventoryRequestError } from "./src/api/inventory.ts";
import { fetchAdminSession, AuthError } from "./src/api/auth.ts";

const realFetch = globalThis.fetch;
const realWindow = (globalThis as { window?: unknown }).window;

function stubFetch(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  globalThis.fetch = handler as typeof fetch;
  const events: string[] = [];
  (globalThis as { window?: unknown }).window = {
    dispatchEvent: (event: Event) => { events.push(event.type); return true; },
  };
  return events;
}

test.afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { window?: unknown }).window = realWindow;
});

test("apiRequest 204 dan JSON sukses", async () => {
  stubFetch(async () => new Response(null, { status: 204 }));
  assert.equal(await apiRequest("/api/x"), undefined);
  stubFetch(async () => Response.json({ ok: true }));
  assert.deepEqual(await apiRequest("/api/x"), { ok: true });
});

test("apiRequest 401 memicu session-expired, error non-JSON pakai pesan bawaan", async () => {
  const events = stubFetch(async () => new Response("bukan json", { status: 401 }));
  await assert.rejects(apiRequest("/api/orders"), (error: unknown) =>
    error instanceof InventoryRequestError && error.status === 401);
  assert.deepEqual(events, ["gostock:session-expired"]);
});

test("apiRequest jaringan putus dan abort pemanggil dibedakan", async () => {
  stubFetch(async (_url, init) => { throw init?.signal?.aborted ? init.signal.reason : new TypeError("putus"); });
  await assert.rejects(apiRequest("/api/orders"), (error: unknown) =>
    error instanceof InventoryRequestError && error.status === 0);
  const controller = new AbortController();
  controller.abort(new Error("dibatalkan"));
  await assert.rejects(apiRequest("/api/orders", { signal: controller.signal }), /dibatalkan/);
});

test("authRequest error membawa status, code, dan retry_after", async () => {
  stubFetch(async () => Response.json(
    { error: "Terkunci.", code: "locked", retry_after: 60 }, { status: 429 }));
  await assert.rejects(fetchAdminSession(), (error: unknown) =>
    error instanceof AuthError && error.status === 429 && error.code === "locked" && error.retryAfter === 60);
});

test("sukses non-JSON jadi error terbaca, bukan SyntaxError mentah", async () => {
  stubFetch(async () => new Response("<html>proxy</html>", { status: 200 }));
  await assert.rejects(apiRequest("/api/orders"), (error: unknown) =>
    error instanceof InventoryRequestError && error.status === 0);
});

test("arsip katalog memakai timeout 15 detik, bukan bawaan 90 detik", () => {
  const sheet = readFileSync(
    new URL("./src/components/inventory/archive-sheet.tsx", import.meta.url),
    "utf8",
  );
  assert.match(sheet, /apiRequest\(path, \{ method: "DELETE" \}, 15_000\)/);
});
