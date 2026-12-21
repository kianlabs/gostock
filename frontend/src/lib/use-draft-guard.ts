import { useLayoutEffect, useState } from "react";
import { confirmAction } from "./confirm.ts";
import { consumeOverlaySentinel } from "./use-overlay-back.ts";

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

// When an overlay sentinel is the active Navigation API entry, the
// underlying logical screen lives at index - 1. On browsers without
// window.navigation, pushSentinel copies draftHistoryIndex directly so
// entryIndex() already equals the logical origin.
function logicalEntryIndex() {
  const index = entryIndex();
  return window.navigation?.currentEntry && history.state?.gostockOverlay
    ? Math.max(0, index - 1)
    : index;
}

const defaultWarning = "Isian belum disimpan dan akan hilang.";

function removeBeforeUnloadIfIdle() {
  if (!drafts.size) window.removeEventListener("beforeunload", beforeUnload);
}

let discardInFlight: { targets: Set<symbol>; promise: Promise<boolean> } | undefined;

// Ask once about the given draft entries (all of them when keys is
// omitted). A concurrent call may share the open confirmation only when
// every draft it targets is already part of that question, so approving
// a child sheet can never approve discarding a parent draft that was not
// asked about. Wider or disjoint requests wait for the open dialog, then
// re-evaluate and ask about whatever targets remain. Only entries present
// when a question was asked are cleared on approval, so a draft
// registered while the dialog is open stays protected.
export function confirmDiscardDraft(keys?: symbol[]): Promise<boolean> {
  const targets = keys ? keys.filter((key) => drafts.has(key)) : [...drafts.keys()];
  if (!targets.length) return Promise.resolve(true);
  if (discardInFlight) {
    if (targets.every((key) => discardInFlight!.targets.has(key))) {
      return discardInFlight.promise;
    }
    return discardInFlight.promise.then(() => confirmDiscardDraft(keys));
  }
  const warnings = [...new Set(targets.map((key) => drafts.get(key)!))];
  const entry: { targets: Set<symbol>; promise: Promise<boolean> } = {
    targets: new Set(targets),
    promise: Promise.resolve(false),
  };
  entry.promise = (async () => {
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
      if (discardInFlight === entry) discardInFlight = undefined;
    }
  })();
  discardInFlight = entry;
  return entry.promise;
}

export function registerDraft(key: symbol, warning = defaultWarning) {
  drafts.set(key, warning);
  return () => {
    drafts.delete(key);
    removeBeforeUnloadIfIdle();
  };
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
    if (!drafts.size || location.href !== previousURL) {
      previousURL = location.href;
      draftIndex = logicalEntryIndex();
    }
    const unregister = registerDraft(id, warning);
    window.addEventListener("beforeunload", beforeUnload);
    return unregister;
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
    void askDiscard().then(async (approved) => {
      const destination = pendingDestination;
      pendingDestination = undefined;
      if (!approved || !destination || destination === location.href) return;
      await consumeOverlaySentinel();
      location.href = destination;
    });
  });

  let rejectedIndex: number | undefined;
  // While a rejected traversal is being reversed, the confirmation must
  // not open yet: its overlay sentinel would be pushed at the traversed
  // URL and truncate the forward entry the reversal still needs, trapping
  // Back in a loop. Ask only once the reversal has landed back on the
  // form entry.
  let reversing = false;
  let queuedReversal = 0;
  let askAfterReversal = false;
  let pendingForwardUrl: string | undefined;

  function startAsk() {
    void askDiscard().then(async (approved) => {
      const replay = pendingDistance;
      const forwardUrl = pendingForwardUrl;
      pendingDistance = 0;
      pendingForwardUrl = undefined;
      if (!approved || !replay) return;
      await consumeOverlaySentinel();
      if (replay < 0 && forwardUrl) {
        location.href = forwardUrl;
        return;
      }
      approvedTraversal = true;
      history.go(-replay);
    });
  }

  function checkRoute(event: Event) {
    const index = entryIndex();
    const logicalIndex = logicalEntryIndex();
    // A traversal can emit both popstate and hashchange before go() returns.
    // A queued hashchange may arrive after ConfirmOverlayEntry already pushed
    // a sentinel entry, so compare against logicalIndex.
    if (event.type === "hashchange" && logicalIndex === rejectedIndex) {
      event.stopImmediatePropagation();
      rejectedIndex = undefined;
      return;
    }
    rejectedIndex = undefined;
    if (location.href === previousURL) {
      // Never overwrite the form's logical origin with an overlay sentinel's index.
      if (!history.state?.gostockOverlay) draftIndex = index;
      if (reversing) {
        reversing = false;
        queuedReversal = 0;
        rejectedIndex = logicalIndex;
        if (askAfterReversal) {
          askAfterReversal = false;
          if (!asking) startAsk();
        }
      }
      return;
    }
    if (approvedTraversal) {
      approvedTraversal = false;
      return;
    }
    if (!drafts.size) return;
    event.stopImmediatePropagation();
    const distance = draftIndex - index;
    if (!distance) return;
    // Reverse first so the form stays mounted while the dialog is open.
    // A second traversal before the reversal lands queues only the extra
    // distance still needed, and only the latest distance is replayed on
    // approval.
    rejectedIndex = index;
    pendingDistance = distance;
    pendingForwardUrl = distance < 0 ? location.href : undefined;
    if (reversing) {
      const extra = distance - queuedReversal;
      if (extra > 0) {
        queuedReversal = distance;
        history.go(extra);
      }
      return;
    }
    reversing = true;
    queuedReversal = distance;
    history.go(distance);
    if (!asking) askAfterReversal = true;
  }

  window.addEventListener("popstate", checkRoute, true);
  window.addEventListener("hashchange", checkRoute, true);
}

export function setDraftOriginForTests(href: string, index: number) {
  previousURL = href;
  draftIndex = index;
}
