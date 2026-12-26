import { confirmDiscardDraft, hasUnsavedDraft } from "./use-draft-guard";
import {
  claimOverlaySentinel,
  consumeOverlaySentinel,
  isOverlaySentinelActive,
  isOverlaySentinelConsuming,
  whenOverlaySentinelSettled,
} from "./use-overlay-back";
import { consumeProgrammaticNavigation, isIOSWebKit, markProgrammaticNavigation, transitionPage } from "./motion";
import { recordNavigation, replaceCurrentNavigation, saveScrollPosition } from "./navigation";
import { dismissIdleToast } from "./toast";
import { useRef, useCallback, useEffect, useState, type MouseEventHandler } from "react";
import type { MotifFilter } from "@/components/catalog/motif-gallery-screen";

export interface CatalogLink {
  href: string;
  onClick: MouseEventHandler<HTMLAnchorElement>;
}

interface ModelRoute {
  kind: "models";
  modelSearch: string;
  view?: "restock" | "pilih-model" | "cocokkan";
}

interface ProductRoute {
  productId: number;
  modelSearch: string;
  motifSearch: string;
  filter: MotifFilter;
}

export type CatalogRoute =
  | ModelRoute
  | { kind: "create"; modelSearch: string }
  | (ProductRoute & { kind: "gallery"; view?: "single" | "bulk" | "restock" | "edit-model" })
  | (ProductRoute & { kind: "detail"; motifId: number; view?: "edit-motif" | "history" });

const rootHref = "#/stok";
const depth = { models: 0, create: 1, gallery: 1, detail: 2 };

function readRoute(hash: string): CatalogRoute | undefined {
  const [path, search] = (hash.slice(1) || "/stok").split("?", 2);
  const params = new URLSearchParams(search);
  const modelSearch = params.get("model") ?? "";
  if (path === "/stok/tambah-model") return { kind: "create", modelSearch };
  const match = path.match(/^\/stok(?:\/([1-9]\d*)(?:\/motif\/([1-9]\d*))?)?\/?$/);
  if (!match) return;
  const view = params.get("aksi");
  if (!match[1]) return { kind: "models", modelSearch, view: view === "restock" || view === "pilih-model" || view === "cocokkan" ? view : undefined };

  const productId = Number(match[1]);
  const motifId = Number(match[2]);
  if (!Number.isSafeInteger(productId) || (match[2] && !Number.isSafeInteger(motifId))) return;

  const status = params.get("status");
  const filter = status === "ready" || status === "out-of-stock" || status === "attention" ? status : "all";
  const product = { productId, modelSearch, motifSearch: params.get("motif") ?? "", filter } as const;
  if (match[2]) {
    return { ...product, kind: "detail", motifId, view: view === "edit-motif" || view === "history" ? view : undefined };
  }
  return {
    ...product, kind: "gallery",
    view: view === "single" || view === "bulk" || view === "restock" || view === "edit-model" ? view : undefined,
  };
}

export function catalogHref(route: CatalogRoute) {
  const params = new URLSearchParams();
  if (route.modelSearch) params.set("model", route.modelSearch);
  if ("view" in route && route.view) params.set("aksi", route.view);
  if (route.kind === "models") return params.size ? `${rootHref}?${params}` : rootHref;
  if (route.kind === "create") return `${rootHref}/tambah-model${params.size ? `?${params}` : ""}`;

  if (route.motifSearch) params.set("motif", route.motifSearch);
  if (route.filter !== "all") params.set("status", route.filter);
  const modelHref = `${rootHref}/${route.productId}`;
  const href = route.kind === "detail" ? `${modelHref}/motif/${route.motifId}` : modelHref;
  return params.size ? `${href}?${params}` : href;
}

interface CatalogLocation {
  hash: string;
  enterFrom?: "left" | "right";
}

function syncLocation(previous: CatalogLocation, hash: string, skipMotion = false): CatalogLocation {
  if (hash === previous.hash) return previous;
  const from = readRoute(previous.hash);
  const to = readRoute(hash);
  if (from && to && catalogHref(from).split("?")[0] === catalogHref(to).split("?")[0] &&
    (!("view" in from) || !("view" in to) || from.view === to.view)) {
    return { ...previous, hash };
  }
  if (skipMotion) return { hash, enterFrom: undefined };
  const isReturning = from && to && depth[to.kind] < depth[from.kind];
  return { hash, enterFrom: isReturning ? "left" : "right" };
}

export function useCatalogNavigation() {
  const [location, setLocation] = useState<CatalogLocation>(() => ({ hash: window.location.hash }));
  const lastHash = useRef(location.hash);
  const sync = useCallback((programmatic = false) => {
    const hash = window.location.hash;
    if (hash === lastHash.current) return;
    const from = readRoute(lastHash.current);
    const to = readRoute(hash);
    lastHash.current = hash;
    const isNativeHistorySwipe = !programmatic && !consumeProgrammaticNavigation() && isIOSWebKit();
    const update = () => setLocation((previous) => syncLocation(previous, hash, isNativeHistorySwipe));
    const oldView = from && "view" in from && from.view;
    const newView = to && "view" in to && to.view;
    // Pada iPhone Safari, gesture swipe back sudah menganimasikan perpindahan layar secara native.
    // Menjalankan View Transition di popstate akan memicu animasi ganda/flicker.
    if (!isNativeHistorySwipe && from && to && (from.kind !== to.kind || oldView !== newView)) {
      transitionPage(depth[to.kind] < depth[from.kind] || !!oldView && !newView, update);
    } else update();
  }, []);

  useEffect(() => {
    const onHistoryChange = () => sync(false);
    window.addEventListener("hashchange", onHistoryChange);
    window.addEventListener("popstate", onHistoryChange);
    return () => {
      window.removeEventListener("hashchange", onHistoryChange);
      window.removeEventListener("popstate", onHistoryChange);
    };
  }, [sync]);

  function applyReplace(route: CatalogRoute) {
    // Penanda overlay tidak boleh terbawa ke rute biasa.
    const state = window.history.state && typeof window.history.state === "object"
      ? { ...(window.history.state as Record<string, unknown>) }
      : {};
    delete state.gostockOverlay;
    const nextHref = catalogHref(route);
    window.history.replaceState(state, "", nextHref);
    replaceCurrentNavigation(nextHref);
    sync(true);
  }

  function replaceRoute(route: CatalogRoute) {
    if (isOverlaySentinelActive() || isOverlaySentinelConsuming()) {
      void consumeOverlaySentinel().then(() => applyReplace(route));
      return;
    }
    applyReplace(route);
  }

  async function navigate(route: CatalogRoute, back = false) {
    const href = catalogHref(route);
    const current = readRoute(window.location.hash);
    if (current && catalogHref(current) === href) return;
    if (hasUnsavedDraft() && !await confirmDiscardDraft()) return;
    if (!back) saveScrollPosition(window.location.hash, window.scrollY);
    if (back) {
      if (isOverlaySentinelActive() || isOverlaySentinelConsuming()) {
        await consumeOverlaySentinel();
      }
      if (window.history.state?.catalogParent === href) {
        markProgrammaticNavigation();
        window.history.back();
        return;
      }
      window.history.replaceState(null, "", href);
      recordNavigation(href);
      sync(true);
      return;
    }
    if (isOverlaySentinelConsuming()) {
      await whenOverlaySentinelSettled();
    }
    if (claimOverlaySentinel()) {
      // Ganti entri sentinel dengan tujuan agar Back tidak berhenti di overlay yang sudah ditutup.
      window.history.replaceState(
        { catalogParent: current && catalogHref(current) }, "", href);
    } else {
      window.history.pushState({ catalogParent: current && catalogHref(current) }, "", href);
    }
    dismissIdleToast();
    recordNavigation(href);
    sync(true);
  }

  function linkTo(route: CatalogRoute, back = false): CatalogLink {
    return {
      href: catalogHref(route),
      onClick(event) {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void navigate(route, back);
      },
    };
  }

  return { route: readRoute(location.hash), enterFrom: location.enterFrom, replaceRoute, navigate, linkTo };
}
