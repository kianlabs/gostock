import { useEffect, useRef } from "react";

let overlaySequence = 0;

// Browser Back closes the topmost overlay instead of leaving the page.
// Each overlay owns one history entry (same URL); nested overlays stack
// entries, so Back pops only the top one. attemptClose resolves true when
// the overlay actually closed; on false (draft kept, busy) the entry is
// restored so the next Back tries again.
export function useOverlayBack(attemptClose: () => Promise<boolean>, enabled = true) {
  const attemptRef = useRef(attemptClose);
  useEffect(() => { attemptRef.current = attemptClose; });
  const entryRef = useRef<{ id: number; popped: boolean }>(undefined);

  useEffect(() => {
    if (!enabled) return;
    const id = ++overlaySequence;
    const entry = { id, popped: false };
    entryRef.current = entry;
    history.pushState({ ...history.state, gostockOverlay: id }, "", location.href);

    function onPopState() {
      if (entry.popped || history.state?.gostockOverlay === id) return;
      entry.popped = true;
      void attemptRef.current().then((closed) => {
        if (!closed) {
          entry.popped = false;
          history.pushState({ ...history.state, gostockOverlay: id }, "", location.href);
        }
      });
    }
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      // Unmounted for another reason (route change, save): drop our marker
      // so a later Back does not land on a dead entry.
      if (!entry.popped && history.state?.gostockOverlay === id) {
        const rest = { ...history.state };
        delete rest.gostockOverlay;
        history.replaceState(rest, "", location.href);
      }
    };
  }, [enabled]);

  // Call after a UI-initiated close is approved, before unmounting, so the
  // overlay entry does not linger in history.
  return function consumeOverlayEntry() {
    const entry = entryRef.current;
    if (!entry || entry.popped) return;
    entry.popped = true;
    if (history.state?.gostockOverlay === entry.id) history.back();
  };
}
