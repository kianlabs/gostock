import { useEffect, useLayoutEffect, useRef } from "react";

// Satu sentinel bersama menjaga URL tetap sama. Back hanya menutup overlay teratas.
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

// Catat perubahan parameter selama sentinel aktif agar filter terbaru bertahan setelah Back.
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

// Gunakan replaceState agar navigasi maju tidak menyisakan sentinel di riwayat.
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

// Lepaskan sentinel sebelum navigasi agar jarak history.go tetap sesuai tujuan.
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
    // Jika Forward kembali ke sentinel tanpa overlay, mundur tanpa meneruskan popstate ke router.
    if (!stack.length) {
      consuming = true;
      history.back();
    }
    return;
  }
  if (!stack.length) {
    // Bersihkan status lama agar overlay berikutnya mendapat sentinel.
    sentinelActive = false;
    sentinelBaseHref = "";
    sentinelReplacedHref = undefined;
    return;
  }
  // Jika navigasi melewati sentinel ke URL lain, teruskan agar pengguna tidak terjebak.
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
    // Selama konfirmasi berjalan, pulihkan sentinel agar Back tidak memicu penutupan ganda.
    pushSentinel();
    return;
  }
  top.closing = true;
  let closed = false;
  try {
    closed = await top.attemptClose();
  } catch {
    // Jika gagal ditutup, overlay tetap memerlukan perlindungan Back.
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

  // Setelah penutupan lewat UI disetujui, lepaskan sentinel sebelum komponen terlepas.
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
