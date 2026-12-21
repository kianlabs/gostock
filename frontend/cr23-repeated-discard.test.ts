import assert from "node:assert/strict";
import test from "node:test";

interface HistoryEntry {
  state: Record<string, unknown> | null;
  href: string;
}

type Listener = (event: { type: string; stopImmediatePropagation: () => void }) => void;

function installSimulatedBrowser(initialUrls: string[], startCursor: number) {
  const entries: HistoryEntry[] = initialUrls.map((href) => ({ state: null, href }));
  let cursor = startCursor;
  const goCalls: number[] = [];
  const captureListeners = new Map<string, Listener[]>();
  const bubbleListeners = new Map<string, Listener[]>();
  const queue: (() => void)[] = [];
  let onOpenConfirm: (() => void) | undefined;

  function emit(type: string) {
    let stopped = false;
    const event = {
      type,
      stopImmediatePropagation() { stopped = true; },
    };
    for (const fn of captureListeners.get(type) ?? []) {
      fn(event);
      if (stopped) return;
    }
    for (const fn of bubbleListeners.get(type) ?? []) {
      fn(event);
      if (stopped) return;
    }
  }

  const location = {
    get href() { return entries[cursor].href; },
    set href(next: string) {
      entries.splice(cursor + 1);
      entries.push({ state: null, href: next });
      cursor = entries.length - 1;
    },
  };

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
      history.go(-1);
    },
    go(delta: number) {
      goCalls.push(delta);
      queue.push(() => {
        const prev = entries[cursor].href;
        const next = Math.max(0, Math.min(entries.length - 1, cursor + delta));
        if (next === cursor) return;
        cursor = next;
        emit("popstate");
        // Match Chromium: ConfirmOverlayEntry mounts and pushes its sentinel
        // (advancing currentEntry.index from 2 to 3) BEFORE the queued
        // hashchange from go(+1) fires.
        if (delta > 0 && onOpenConfirm) onOpenConfirm();
        if (entries[cursor].href !== prev) {
          queue.push(() => emit("hashchange"));
        }
      });
    },
  };

  const windowObj = {
    navigation: {
      get currentEntry() { return { index: cursor }; },
      addEventListener() {},
    },
    addEventListener(type: string, fn: Listener, capture?: boolean) {
      const target = capture ? captureListeners : bubbleListeners;
      const list = target.get(type) ?? [];
      list.push(fn);
      target.set(type, list);
    },
    removeEventListener() {},
  };

  Object.defineProperty(globalThis, "window", { value: windowObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, "history", { value: history, configurable: true, writable: true });
  Object.defineProperty(globalThis, "location", { value: location, configurable: true, writable: true });

  return {
    entries,
    goCalls,
    get cursor() { return cursor; },
    get href() { return entries[cursor].href; },
    setOnOpenConfirm(fn: (() => void) | undefined) { onOpenConfirm = fn; },
    async flush() {
      while (queue.length) {
        queue.shift()!();
        await new Promise((r) => setImmediate(r));
      }
    },
  };
}

const { confirmQueue, registerConfirmProvider, settleConfirm } =
  await import("./src/lib/confirm.ts");
const overlay = await import("./src/lib/use-overlay-back.ts");
const draftGuard = await import("./src/lib/use-draft-guard.ts");

async function runScenario(urls: [string, string, string], cancelCount: number) {
  overlay.resetOverlayBackForTests();
  const browser = installSimulatedBrowser(urls, 2);
  overlay.installOverlayBackListener();
  draftGuard.guardDraftNavigation();
  const unregisterConfirm = registerConfirmProvider(() => {});
  const unregisterDraft = draftGuard.registerDraft(Symbol("editor"), "Draft belum disimpan.");
  draftGuard.setDraftOriginForTests(urls[2], 2);

  let activeUnreg: (() => void) | undefined;
  let sentinelPushesBeforeHashchange = 0;
  browser.setOnOpenConfirm(() => {
    if (!confirmQueue.length || activeUnreg) return;
    const req = confirmQueue[0];
    sentinelPushesBeforeHashchange++;
    activeUnreg = overlay.registerOverlayForTests(async () => {
      settleConfirm(req, false);
      return true;
    });
  });

  // Cancel N times: each time Back #i opens confirm, sentinel advances
  // currentEntry.index to 3 BEFORE the delayed hashchange fires at index 3.
  for (let i = 0; i < cancelCount; i++) {
    browser.goCalls.length = 0;
    (globalThis.history as { back: () => void }).back();
    await browser.flush();
    assert.equal(confirmQueue.length, 1, `confirm should open on cancel #${i + 1}`);
    assert.equal(browser.cursor, 3, "sentinel should be active at index 3");
    assert.equal(browser.entries[3].state?.gostockOverlay, true);

    const req = confirmQueue[0];
    settleConfirm(req, false);
    activeUnreg?.();
    activeUnreg = undefined;
    await browser.flush();

    assert.equal(browser.cursor, 2, "cancel must return to editor entry index 2");
    assert.equal(browser.href, urls[2], "cancel must stay on editor URL");
    assert.equal(draftGuard.hasUnsavedDraft(), true, "cancel must preserve dirty draft");
  }

  // Final Back -> Approve ("Buang perubahan").
  browser.goCalls.length = 0;
  (globalThis.history as { back: () => void }).back();
  await browser.flush();
  assert.equal(confirmQueue.length, 1, "confirm should open on final Back");
  assert.equal(browser.goCalls.includes(2), false, "must reverse by +1, never stale +2");

  const req = confirmQueue[0];
  settleConfirm(req, true);
  activeUnreg?.();
  activeUnreg = undefined;
  await browser.flush();

  assert.equal(browser.cursor, 1, "approve must land exactly on gallery entry index 1");
  assert.equal(browser.href, urls[1], `expected ${urls[1]}, got ${browser.href}`);
  assert.equal(browser.goCalls.includes(-2), false, "must never replay go(-2)");
  assert.equal(sentinelPushesBeforeHashchange, cancelCount + 1);
  assert.equal(draftGuard.hasUnsavedDraft(), false);

  unregisterDraft();
  unregisterConfirm();
}

test("CR-23 shallow history: cancel then approve returns to gallery, never about:blank", async () => {
  await runScenario(
    ["about:blank", "http://localhost/#/stok/2", "http://localhost/#/stok/2?aksi=single"],
    1,
  );
});

test("CR-23 deep history: repeated cancel then approve returns to gallery, never #/stok", async () => {
  await runScenario(
    ["http://localhost/#/stok", "http://localhost/#/stok/2", "http://localhost/#/stok/2?aksi=single"],
    3,
  );
});
