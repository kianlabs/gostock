import { useLayoutEffect, useRef } from "react";

const drafts = new Map<symbol, string>();
let previousURL = "";
let previousState: unknown;
const defaultWarning = "Isian belum disimpan. Tinggalkan halaman dan buang isian?";

export function confirmDiscardDraft() {
  if (!drafts.size) return true;
  const warnings = [...new Set(drafts.values())];
  return window.confirm(warnings.join("\n"));
}

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// Each form owns its own entry, including nested forms such as a new
// customer inside Quick Order. Store only warnings, never private field values.
export function useDraftGuard(dirty: boolean, warning = defaultWarning) {
  const key = useRef(Symbol("draft"));
  useLayoutEffect(() => {
    if (!dirty) return;
    const id = key.current;
    previousURL = location.href;
    previousState = history.state;
    drafts.set(id, defaultWarning);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      drafts.delete(id);
      if (!drafts.size) window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [dirty]);

  useLayoutEffect(() => {
    const id = key.current;
    if (drafts.has(id)) drafts.set(id, warning);
  }, [dirty, warning]);

  return function releaseDraft() {
    drafts.delete(key.current);
    if (!drafts.size) window.removeEventListener("beforeunload", beforeUnload);
  };
}

// Install before React subscribes. With reduced motion a router may synchronously
// unmount the form as soon as it receives the navigation event.
export function guardDraftNavigation() {
  function checkRoute(event: Event) {
    if (!drafts.size || location.href === previousURL) return;
    if (!confirmDiscardDraft()) {
      event.stopImmediatePropagation();
      history.replaceState(previousState, "", previousURL);
      return;
    }
    drafts.clear();
    window.removeEventListener("beforeunload", beforeUnload);
  }

  window.addEventListener("popstate", checkRoute, true);
  window.addEventListener("hashchange", checkRoute, true);
}
