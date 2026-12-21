import { useEffect, useLayoutEffect, useRef } from "react";

// Central overlay stack: Browser Back closes only the topmost overlay.
// One shared sentinel history entry (same URL) represents the whole stack,
// so nested overlays never create duplicate same-URL entries and closing
// through the UI consumes the sentinel exactly once. attemptClose resolves
// true when the overlay actually closed; on false (draft kept, busy) the
// sentinel is restored so the next Back tries again.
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

function pushSentinel() {
  history.pushState({ ...history.state, gostockOverlay: true }, "", location.href);
  sentinelActive = true;
}

function ensureSentinel() {
  if (stack.length && !sentinelActive) pushSentinel();
}

async function handlePopState() {
  const onSentinel = !!history.state?.gostockOverlay;
  if (consuming) {
    consuming = false;
    sentinelActive = false;
    // A new overlay may have registered while the consume traversal was
    // in flight (React StrictMode remount): give it a fresh sentinel.
    ensureSentinel();
    return;
  }
  if (onSentinel) {
    // Forward landed on a sentinel whose overlays are already closed:
    // step back off the dead entry instead of trapping the user on it.
    if (!stack.length) history.back();
    return;
  }
  if (!stack.length) {
    // Reconcile a stale flag so the next overlay still gets a sentinel.
    sentinelActive = false;
    return;
  }
  sentinelActive = false;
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
    // An interim overlay pushed a sentinel while this close was pending
    // and has since gone: consume the dead entry instead of leaving
    // sentinelActive set with an empty stack.
    consuming = true;
    history.back();
    return;
  }
  // Remaining overlays (or a rejected close) still need Back protection.
  ensureSentinel();
}

function ensureListener() {
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", () => void handlePopState());
}

export function useOverlayBack(attemptClose: () => Promise<boolean>, enabled = true) {
  const attemptRef = useRef(attemptClose);
  useLayoutEffect(() => { attemptRef.current = attemptClose; });
  const entryRef = useRef<OverlayEntry>(undefined);

  useEffect(() => {
    if (!enabled) return;
    ensureListener();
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
  // A consume traversal may already be queued while the current entry is
  // still the sentinel; a second history.back() here would traverse one
  // entry too far.
  if (stack.length || !sentinelActive || consuming) return;
  if (history.state?.gostockOverlay) {
    consuming = true;
    history.back();
  } else {
    sentinelActive = false;
  }
}
