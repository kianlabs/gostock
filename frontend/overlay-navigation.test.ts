import assert from "node:assert/strict";
import test from "node:test";

interface HistoryEntry {
  state: Record<string, unknown> | null;
  href: string;
}

function installFakeBrowser(initialHref = "http://localhost/#/stok") {
  const entries: HistoryEntry[] = [{ state: { catalogParent: "http://localhost/#/beranda" }, href: initialHref }];
  let cursor = 0;
  let backCalls = 0;
  const captureListeners: ((event: { stopImmediatePropagation: () => void }) => void)[] = [];
  const bubbleListeners: ((event: { stopImmediatePropagation: () => void }) => void)[] = [];
  const queue: (() => void)[] = [];

  const location = {
    get href() { return entries[cursor].href; },
    set href(next: string) {
      entries.splice(cursor + 1);
      entries.push({ state: null, href: next });
      cursor = entries.length - 1;
    },
  };

  function dispatchPopstate() {
    let stopped = false;
    const event = { stopImmediatePropagation() { stopped = true; } };
    for (const fn of captureListeners) {
      fn(event);
      if (stopped) return;
    }
    for (const fn of bubbleListeners) {
      fn(event);
      if (stopped) return;
    }
  }

  const history = {
    get state() { return entries[cursor].state; },
    pushState(state: Record<string, unknown> | null, _title: string, url?: string) {
      entries.splice(cursor + 1);
      entries.push({ state, href: url ?? entries[cursor].href });
      cursor = entries.length - 1;
    },
    replaceState(state: Record<string, unknown> | null, _title: string, url?: string) {
      entries[cursor] = { state, href: url ?? entries[cursor].href };
    },
    back() {
      backCalls++;
      queue.push(() => {
        if (cursor > 0) {
          cursor--;
          dispatchPopstate();
        }
      });
    },
    go(delta: number) {
      queue.push(() => {
        const next = Math.max(0, Math.min(entries.length - 1, cursor + delta));
        if (next !== cursor) {
          cursor = next;
          dispatchPopstate();
        }
      });
    },
  };

  const windowObj = {
    addEventListener(type: string, fn: (event: { stopImmediatePropagation: () => void }) => void, capture?: boolean) {
      if (type !== "popstate") return;
      if (capture) captureListeners.push(fn);
      else bubbleListeners.push(fn);
    },
    removeEventListener() {},
  };

  Object.defineProperty(globalThis, "window", { value: windowObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, "history", { value: history, configurable: true, writable: true });
  Object.defineProperty(globalThis, "location", { value: location, configurable: true, writable: true });

  return {
    entries,
    get cursor() { return cursor; },
    get backCalls() { return backCalls; },
    onBubble(fn: () => void) { bubbleListeners.push(fn); },
    flush() {
      while (queue.length) {
        const task = queue.shift()!;
        task();
      }
    },
    triggerBack() {
      history.back();
      this.flush();
    },
  };
}

const overlay = await import("./src/lib/use-overlay-back.ts");

test("sentinel strips catalogParent so back navigation cannot mistake sentinel for parent", () => {
  overlay.resetOverlayBackForTests();
  const browser = installFakeBrowser("#/stok/1?aksi=restock");
  browser.entries[0].state = { catalogParent: "#/stok" };

  const unregister = overlay.registerOverlayForTests(async () => true);
  assert.equal(browser.entries.length, 2);
  assert.equal(browser.entries[1].state?.gostockOverlay, true);
  assert.equal("catalogParent" in (browser.entries[1].state ?? {}), false);

  unregister();
  browser.flush();
  assert.equal(browser.cursor, 0);
  assert.equal(browser.entries[0].state?.catalogParent, "#/stok");
});

test("claimOverlaySentinel prevents unmount cleanup from firing history.back", () => {
  overlay.resetOverlayBackForTests();
  const browser = installFakeBrowser("#/stok/1");

  const unregister = overlay.registerOverlayForTests(async () => true);
  assert.equal(browser.entries.length, 2);
  assert.equal(overlay.claimOverlaySentinel(), true);
  browser.entries[1] = { state: { catalogParent: "#/stok/1" }, href: "#/stok/1?aksi=single" };

  unregister();
  browser.flush();
  assert.equal(browser.backCalls, 0);
  assert.equal(browser.cursor, 1);
  assert.equal(browser.entries[1].href, "#/stok/1?aksi=single");
});

test("consumeOverlaySentinel awaits popstate deterministically and hides popstate from routers", async () => {
  overlay.resetOverlayBackForTests();
  const browser = installFakeBrowser("#/stok/1");
  let bubbleCount = 0;
  browser.onBubble(() => { bubbleCount++; });

  const unregister = overlay.registerOverlayForTests(async () => true);
  let settled = false;
  const p = overlay.consumeOverlaySentinel().then(() => { settled = true; });
  assert.equal(settled, false);
  assert.equal(browser.backCalls, 1);

  browser.flush();
  await p;
  assert.equal(settled, true);
  assert.equal(bubbleCount, 0);
  assert.equal(browser.cursor, 0);

  // Pelepasan komponen lama tidak boleh memicu Back kedua.
  unregister();
  browser.flush();
  assert.equal(browser.backCalls, 1);
});

test("notifyOverlayUrlReplaced preserves filter URL on both UI close and Browser Back", async () => {
  overlay.resetOverlayBackForTests();
  const browser = installFakeBrowser("#/pesanan");

  // Tutup lewat tombol.
  const unregister = overlay.registerOverlayForTests(async () => true);
  browser.entries[1].href = "#/pesanan?payment=unpaid";
  overlay.notifyOverlayUrlReplaced("#/pesanan?payment=unpaid");
  unregister();
  browser.flush();
  assert.equal(browser.cursor, 0);
  assert.equal(browser.entries[0].href, "#/pesanan?payment=unpaid");

  // Tutup lewat Back.
  const unregister2 = overlay.registerOverlayForTests(async () => true);
  browser.entries[1].href = "#/pesanan?payment=paid";
  overlay.notifyOverlayUrlReplaced("#/pesanan?payment=paid");
  browser.triggerBack();
  await new Promise((r) => setImmediate(r));
  unregister2();
  browser.flush();
  assert.equal(browser.cursor, 0);
  assert.equal(browser.entries[0].href, "#/pesanan?payment=paid");
});

test("nested overlays close only the topmost overlay on Browser Back", async () => {
  overlay.resetOverlayBackForTests();
  const browser = installFakeBrowser("#/pesanan/catat");
  const closed: string[] = [];

  const unregParent = overlay.registerOverlayForTests(async () => { closed.push("parent"); return true; });
  const unregChild = overlay.registerOverlayForTests(async () => { closed.push("child"); return true; });

  browser.triggerBack();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(closed, ["child"]);
  assert.equal(overlay.isOverlaySentinelActive(), true);

  browser.triggerBack();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(closed, ["child", "parent"]);
  unregChild();
  unregParent();
  browser.flush();
  assert.equal(browser.cursor, 0);
});
