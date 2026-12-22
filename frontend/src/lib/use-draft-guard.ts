import { useLayoutEffect, useState } from "react";
import { confirmAction } from "./confirm.ts";
import { consumeOverlaySentinel } from "./use-overlay-back.ts";

// Setiap formulir memiliki draft sendiri. Membuang draft anak tidak boleh menghapus perlindungan induk.
const drafts = new Map<symbol, string>();
let previousURL = "";
let draftIndex = 0;
let legacyIndex = 0;

// Tanpa indeks Navigation API, tandai entri aktif tanpa mengubah state router agar arah navigasi tetap terdeteksi.
function entryIndex() {
  const entry = window.navigation?.currentEntry;
  if (entry) return entry.index;
  const index = history.state?.draftHistoryIndex;
  if (typeof index === "number") legacyIndex = index;
  else history.replaceState({ ...history.state, draftHistoryIndex: ++legacyIndex }, "");
  return legacyIndex;
}

// Saat sentinel aktif, layar asal berada satu indeks sebelumnya.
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

// Gunakan dialog yang terbuka jika semua draft yang diminta sudah tercakup.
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

// Simpan peringatan per formulir, termasuk pelanggan baru di pesanan. Jangan simpan isi privat draft.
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

// Pasang sebelum React berlangganan. Saat gerakan dikurangi, router bisa langsung melepas formulir.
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

  // Cegah hash baru memangkas riwayat Forward. Ulangi navigasi setelah konfirmasi.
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
  // Tunggu sampai posisi semula pulih agar sentinel konfirmasi tidak masuk pada indeks yang salah.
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
    // Satu perpindahan bisa memicu popstate dan hashchange. Abaikan hashchange tertunda
    // meski sentinel konfirmasi sudah menggeser indeks.
    if (event.type === "hashchange" && logicalIndex === rejectedIndex) {
      event.stopImmediatePropagation();
      rejectedIndex = undefined;
      return;
    }
    rejectedIndex = undefined;
    if (location.href === previousURL) {
      // Indeks sentinel tidak boleh menggantikan posisi asal formulir.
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
    // Pulihkan posisi agar formulir tetap terpasang saat dialog terbuka. Antrekan hanya tujuan terakhir.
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
