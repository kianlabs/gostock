import { useLayoutEffect, useState } from "react";
import { confirmAction } from "./confirm";

// Draft registry with ownership: each form owns its entry. Discarding a
// child sheet's draft must never clear a parent form's protection, so
// scoped discard only removes the entries it asked about. Global discard
// (leaving the screen) asks about every registered draft.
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

const defaultWarning = "Isian belum disimpan dan akan hilang.";

function removeBeforeUnloadIfIdle() {
  if (!drafts.size) window.removeEventListener("beforeunload", beforeUnload);
}

let discardInFlight: Promise<boolean> | undefined;

// Ask once about the given draft entries (all of them when keys is
// omitted). Concurrent calls share the same confirmation; only entries
// present when the question was asked are cleared on approval, so a draft
// registered while the dialog is open stays protected.
export function confirmDiscardDraft(keys?: symbol[]): Promise<boolean> {
  const targets = keys ? keys.filter((key) => drafts.has(key)) : [...drafts.keys()];
  if (!targets.length) return Promise.resolve(true);
  if (discardInFlight) return discardInFlight;
  const warnings = [...new Set(targets.map((key) => drafts.get(key)!))];
  discardInFlight = (async () => {
    try {
      const approved = await confirmAction(warnings.join("\n"), {
        title: "Buang perubahan?",
        confirmLabel: "Buang perubahan",
        cancelLabel: "Lanjut mengedit",
      });
      if (!approved) return false;
      for (const key of targets) drafts.delete(key);
      removeBeforeUnloadIfIdle();
      return true;
    } finally {
      discardInFlight = undefined;
    }
  })();
  return discardInFlight;
}

export function hasUnsavedDraft() {
  return drafts.size > 0;
}

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// Each form owns its own entry, including nested forms such as a new
// customer inside Quick Order. Store only warnings, never private field
// values. The returned release function carries a scoped confirmDiscard
// that asks only about this form's draft.
export function useDraftGuard(dirty: boolean, warning = defaultWarning) {
  const [key] = useState(() => Symbol("draft"));
  useLayoutEffect(() => {
    if (!dirty) return;
    const id = key;
    previousURL = location.href;
    draftIndex = entryIndex();
    drafts.set(id, warning);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      drafts.delete(id);
      removeBeforeUnloadIfIdle();
    };
  }, [dirty, warning, key]);

  const release = Object.assign(
    function releaseDraft() {
      drafts.delete(key);
      removeBeforeUnloadIfIdle();
    },
    { confirmDiscard: () => confirmDiscardDraft([key]) },
  );
  return release;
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

// Install before React subscribes. With reduced motion a router may
// synchronously unmount the form as soon as it receives the navigation
// event.
export function guardDraftNavigation() {
  entryIndex();
  let asking = false;
  let approvedTraversal = false;
  let pendingDestination: string | undefined;
  let pendingDistance = 0;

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
  // with the in-app dialog and replay the navigation if approved. While a
  // confirmation is open, further navigation is still intercepted (never
  // bypassed); only the latest destination is replayed on approval, so a
  // stale destination cannot fire after a newer choice.
  window.navigation?.addEventListener("navigate", (event) => {
    if (!drafts.size || !event.cancelable || !event.destination.sameDocument ||
        !event.hashChange || event.navigationType === "traverse" ||
        event.destination.url === previousURL) return;
    event.preventDefault();
    pendingDestination = event.destination.url;
    if (asking) return;
    void askDiscard().then((approved) => {
      const destination = pendingDestination;
      pendingDestination = undefined;
      if (approved && destination && destination !== location.href) {
        location.href = destination;
      }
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
    // A second traversal during the confirmation is reversed the same way
    // and only the latest distance is replayed on approval.
    rejectedIndex = index;
    pendingDistance = distance;
    history.go(distance);
    if (asking) return;
    void askDiscard().then((approved) => {
      const replay = pendingDistance;
      pendingDistance = 0;
      if (!approved || !replay) return;
      approvedTraversal = true;
      history.go(-replay);
    });
  }

  window.addEventListener("popstate", checkRoute, true);
  window.addEventListener("hashchange", checkRoute, true);
}
