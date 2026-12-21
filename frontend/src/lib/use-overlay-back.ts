import { useEffect, useLayoutEffect, useRef } from "react";

// Central overlay stack: Browser Back closes only the topmost overlay.
// One shared sentinel history entry (same URL, without catalogParent)
// represents the whole stack, so nested overlays never create duplicate
// same-URL entries and closing through the UI consumes the sentinel
// deterministically before any route traversal runs.
interface OverlayEntry {
  id: number;
  attemptClose: () => Promise<boolean>;
  closing: boolean;
}

const stack: OverlayEntry[] = [];
let sequence = 0;
let listening = false;
let sentinelActive = false;
let consuming = false;
let suppressRestoreBelowId = 0;
let sentinelBaseHref = "";
let sentinelReplacedHref: string | undefined;
let settleWaiters: (() => void)[] = [];

function resolveSettleWaiters() {
  if (!settleWaiters.length) return;
  const waiters = settleWaiters.splice(0);
  for (const resolve of waiters) resolve();
}

function pushSentinel() {
  const rawState = history.state && typeof history.state === "object"
    ? (history.state as Record<string, unknown>)
    : {};
  const { catalogParent: _omitParent, ...baseState } = rawState;
  void _omitParent;
  sentinelBaseHref = location.href;
  sentinelReplacedHref = undefined;
  history.pushState({ ...baseState, gostockOverlay: true }, "", location.href);
  sentinelActive = true;
}

function ensureSentinel() {
  if (stack.length && !sentinelActive) pushSentinel();
}

// Track URL parameter updates (e.g. Filter pesanan) made while a sentinel
// entry is on top of history so popping the sentinel restores the latest URL
// instead of reverting the user's filter selection.
export function notifyOverlayUrlReplaced(href: string) {
  if (sentinelActive || consuming) {
    sentinelReplacedHref = href;
  }
}

export function isOverlaySentinelActive(): boolean {
  return sentinelActive && !consuming && !!history.state?.gostockOverlay;
}

export function isOverlaySentinelConsuming(): boolean {
  return consuming;
}

// Convert the active overlay sentinel into a forward navigation destination
// via history.replaceState instead of pushing past it or firing history.back().
export function claimOverlaySentinel(): boolean {
  if (!sentinelActive || consuming || !history.state?.gostockOverlay) return false;
  sentinelActive = false;
  sentinelBaseHref = "";
  sentinelReplacedHref = undefined;
  return true;
}

export function whenOverlaySentinelSettled(): Promise<void> {
  if (!consuming) return Promise.resolve();
  return new Promise((resolve) => {
    settleWaiters.push(resolve);
  });
}

// Deterministically pop the active sentinel before a committed back
// navigation, history.go(-n) replay, location.href assignment, or
// replaceRoute. Entries registered at or before this call will not
// re-push a sentinel while their outgoing route unmounts.
export function consumeOverlaySentinel(): Promise<void> {
  if (consuming) {
    suppressRestoreBelowId = Math.max(suppressRestoreBelowId, sequence);
    return whenOverlaySentinelSettled();
  }
  if (sentinelActive && history.state?.gostockOverlay) {
    consuming = true;
    suppressRestoreBelowId = sequence;
    sentinelReplacedHref = undefined;
    const settled = new Promise<void>((resolve) => {
      settleWaiters.push(resolve);
    });
    history.back();
    return settled;
  }
  sentinelActive = false;
  sentinelBaseHref = "";
  sentinelReplacedHref = undefined;
  return Promise.resolve();
}

async function handlePopState(event: PopStateEvent) {
  const onSentinel = !!history.state?.gostockOverlay;
  if (consuming) {
    event.stopImmediatePropagation();
    consuming = false;
    sentinelActive = false;
    const restoreHref = sentinelReplacedHref;
    sentinelReplacedHref = undefined;
    sentinelBaseHref = "";
    if (restoreHref && location.href !== restoreHref) {
      history.replaceState(history.state, "", restoreHref);
    }
    const threshold = suppressRestoreBelowId;
    suppressRestoreBelowId = 0;
    resolveSettleWaiters();
    if (stack.some((entry) => entry.id > threshold)) ensureSentinel();
    return;
  }
  if (onSentinel) {
    event.stopImmediatePropagation();
    // Forward landed on a sentinel whose overlays are already closed:
    // step back off the dead entry without leaking popstate to routers.
    if (!stack.length) {
      consuming = true;
      history.back();
    }
    return;
  }
  if (!stack.length) {
    // Reconcile stale flags so the next overlay still gets a sentinel.
    sentinelActive = false;
    sentinelBaseHref = "";
    sentinelReplacedHref = undefined;
    return;
  }
  // If browser history jumped to a different URL past the sentinel,
  // allow normal navigation instead of trapping the user.
  if (sentinelBaseHref && location.href !== sentinelBaseHref) {
    sentinelActive = false;
    sentinelBaseHref = "";
    sentinelReplacedHref = undefined;
    return;
  }
  event.stopImmediatePropagation();
  sentinelActive = false;
  const restoreHref = sentinelReplacedHref;
  sentinelReplacedHref = undefined;
  if (restoreHref && location.href !== restoreHref) {
    history.replaceState(history.state, "", restoreHref);
    sentinelBaseHref = restoreHref;
  }
  const top = stack[stack.length - 1];
  if (top.closing) {
    // A close attempt (and its confirmation) is already running; restore
    // the sentinel so this Back press is not lost or doubled.
    pushSentinel();
    return;
  }
  top.closing = true;
  let closed = false;
  try {
    closed = await top.attemptClose();
  } catch {
    // A failed close attempt keeps the overlay and its Back protection.
  } finally {
    top.closing = false;
  }
  if (closed) {
    const index = stack.indexOf(top);
    if (index >= 0) stack.splice(index, 1);
  }
  if (!stack.length && history.state?.gostockOverlay && !consuming) {
    consuming = true;
    history.back();
    return;
  }
  if (stack.length) ensureSentinel();
}

export function installOverlayBackListener() {
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", (event) => {
    void handlePopState(event as PopStateEvent);
  }, true);
}

export function useOverlayBack(attemptClose: () => Promise<boolean>, enabled = true) {
  const attemptRef = useRef(attemptClose);
  useLayoutEffect(() => { attemptRef.current = attemptClose; });
  const entryRef = useRef<OverlayEntry>(undefined);

  useEffect(() => {
    if (!enabled) return;
    installOverlayBackListener();
    const entry: OverlayEntry = {
      id: ++sequence,
      attemptClose: () => attemptRef.current(),
      closing: false,
    };
    entryRef.current = entry;
    stack.push(entry);
    ensureSentinel();
    return () => {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      consumeSentinelIfIdle();
    };
  }, [enabled]);

  // Call after a UI-initiated close is approved, before unmounting, so the
  // sentinel does not linger as a dead history entry. When other overlays
  // remain, the sentinel stays for them.
  return function consumeOverlayEntry() {
    const entry = entryRef.current;
    if (entry) {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
    }
    consumeSentinelIfIdle();
  };
}

function consumeSentinelIfIdle() {
  if (stack.length || !sentinelActive || consuming) return;
  if (history.state?.gostockOverlay) {
    consuming = true;
    history.back();
  } else {
    sentinelActive = false;
    sentinelBaseHref = "";
    sentinelReplacedHref = undefined;
  }
}

export function resetOverlayBackForTests() {
  stack.length = 0;
  sequence = 0;
  listening = false;
  sentinelActive = false;
  consuming = false;
  suppressRestoreBelowId = 0;
  sentinelBaseHref = "";
  sentinelReplacedHref = undefined;
  settleWaiters = [];
}

export function registerOverlayForTests(attemptClose: () => Promise<boolean>) {
  installOverlayBackListener();
  const entry: OverlayEntry = {
    id: ++sequence,
    attemptClose,
    closing: false,
  };
  stack.push(entry);
  ensureSentinel();
  return () => {
    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    consumeSentinelIfIdle();
  };
}
