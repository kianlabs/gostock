import { useLayoutEffect, useRef } from "react";
import { confirmAction } from "./confirm";

const drafts = new Map<symbol, string>();
let previousURL = "";
let draftIndex = 0;
let legacyIndex = 0;

// Older browsers lack Navigation API indices. Mark only the active entry,
// preserving router state, so Back and Forward can be reversed by distance.
function entryIndex() {
  const entry = window.navigation?.currentEntry;
  if (entry) return entry.index;
  const index = history.state?.draftHistoryIndex;
  if (typeof index === "number") legacyIndex = index;
  else history.replaceState({ ...history.state, draftHistoryIndex: ++legacyIndex }, "");
  return legacyIndex;
}

const defaultWarning = "Isian belum disimpan. Tinggalkan halaman dan buang isian?";

export async function confirmDiscardDraft() {
  if (!drafts.size) return true;
  const warnings = [...new Set(drafts.values())];
  if (!await confirmAction(warnings.join("\n"))) return false;
  drafts.clear();
  window.removeEventListener("beforeunload", beforeUnload);
  return true;
}

export function hasUnsavedDraft() {
  return drafts.size > 0;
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
    draftIndex = entryIndex();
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

export function pushDraftStepState(state: Record<string, unknown>) {
  const nextIndex = window.navigation?.currentEntry ? undefined : ++legacyIndex;
  const nextState = {
    ...history.state,
    ...state,
    ...(nextIndex !== undefined ? { draftHistoryIndex: nextIndex } : {}),
  };
  history.pushState(nextState, "", location.href);
  if (drafts.size) {
    previousURL = location.href;
    draftIndex = entryIndex();
  }
}

// Install before React subscribes. With reduced motion a router may synchronously
// unmount the form as soon as it receives the navigation event.
export function guardDraftNavigation() {
  entryIndex();
  let asking = false;
  let approvedTraversal = false;

  async function askDiscard() {
    if (asking) return false;
    asking = true;
    try {
      return await confirmDiscardDraft();
    } finally {
      asking = false;
    }
  }

  // Cancel before a new hash can truncate the forward history, then ask
  // with the in-app dialog and replay the navigation if approved.
  window.navigation?.addEventListener("navigate", (event) => {
    if (!drafts.size || asking || !event.cancelable || !event.destination.sameDocument ||
        !event.hashChange || event.navigationType === "traverse" ||
        event.destination.url === previousURL) return;
    event.preventDefault();
    const destination = event.destination.url;
    void askDiscard().then((approved) => {
      if (approved) location.href = destination;
    });
  });

  let rejectedIndex: number | undefined;
  function checkRoute(event: Event) {
    const index = entryIndex();
    // A traversal can emit both popstate and hashchange before go() returns.
    if (event.type === "hashchange" && index === rejectedIndex) {
      event.stopImmediatePropagation();
      rejectedIndex = undefined;
      return;
    }
    rejectedIndex = undefined;
    if (location.href === previousURL) {
      draftIndex = index;
      return;
    }
    if (!drafts.size) return;
    if (approvedTraversal) {
      approvedTraversal = false;
      return;
    }
    event.stopImmediatePropagation();
    const distance = draftIndex - index;
    if (!distance) return;
    // Reverse first so the form stays mounted while the dialog is open.
    rejectedIndex = index;
    history.go(distance);
    void askDiscard().then((approved) => {
      if (!approved) return;
      approvedTraversal = true;
      history.go(-distance);
    });
  }

  window.addEventListener("popstate", checkRoute, true);
  window.addEventListener("hashchange", checkRoute, true);
}
