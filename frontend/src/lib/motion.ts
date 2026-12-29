import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

const settle = "cubic-bezier(.2,.8,.24,1)";
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function isIOSWebKit(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && (navigator.maxTouchPoints ?? 0) > 1);
}

let programmaticBackUntil = 0;
export function markProgrammaticNavigation() {
  programmaticBackUntil = Date.now() + 250;
}

export function consumeProgrammaticNavigation(): boolean {
  if (Date.now() <= programmaticBackUntil) {
    programmaticBackUntil = 0;
    return true;
  }
  return false;
}

export function transitionPage(back: boolean, update: () => void, tabs = false) {
  if (isIOSWebKit()) {
    if (current) {
      try { current.skipTransition?.(); } catch { /* already finished */ }
      current = undefined;
    }
    delete document.documentElement.dataset.travel;
    update();
    return;
  }
  if (!document.startViewTransition || reducedMotion() || document.hidden) {
    update();
    return;
  }
  // Batalkan transisi sebelumnya agar navigasi cepat tidak menumpuk snapshot dan berkedip.
  if (current) {
    try { current.skipTransition?.(); } catch { /* ignore */ }
    current = undefined;
  }
  const root = document.documentElement;
  root.dataset.travel = tabs ? "tabs" : back ? "back" : "forward";
  const width = innerWidth, height = innerHeight;
  const transition = document.startViewTransition(() => flushSync(update));
  // Transisi yang terputus tidak boleh menghapus arah transisi berikutnya.
  current = transition;
  // Navigasi cepat bisa melewati animasi meski pembaruan DOM berhasil.
  function reportTransitionError(error: unknown) {
    if (!(error instanceof DOMException && error.name === "AbortError")) window.reportError(error);
  }
  void transition.ready.catch((error: unknown) => {
    // WebKit bisa melewati animasi saat layar berputar selama pengambilan gambar.
    if (error instanceof DOMException && error.name === "InvalidStateError" &&
        (width !== innerWidth || height !== innerHeight)) return;
    reportTransitionError(error);
  });
  void transition.finished.finally(() => {
    if (current === transition) {
      delete root.dataset.travel;
      current = undefined;
    }
  }).catch(reportTransitionError);
}

let current: ViewTransition | undefined;

// Ukur semua elemen yang tersisa sebelum menulis transformasi. Abaikan selisih akibat scroll.
export function useMovingList() {
  const ref = useRef<HTMLUListElement>(null);
  const previous = useRef(new Map<HTMLElement, { x: number; y: number }>());
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || isIOSWebKit() || reducedMotion() || !Element.prototype.animate) {
      previous.current.clear();
      return;
    }
    const next = new Map<HTMLElement, { x: number; y: number }>();
    for (const row of list.children) {
      if (!(row instanceof HTMLElement)) continue;
      const box = row.getBoundingClientRect();
      if (box.top > innerHeight) break;
      if (box.bottom >= 0) next.set(row, { x: row.offsetLeft, y: row.offsetTop });
    }
    for (const [row, box] of next) {
      const old = previous.current.get(row);
      if (!old || row.getAnimations().length) continue;
      const x = old.x - box.x, y = old.y - box.y;
      if (Math.abs(x) + Math.abs(y) < 1) continue;
      row.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: "none" }],
        { duration: 200, easing: settle });
    }
    previous.current = next;
  });
  return ref;
}

export function useQuantityMotion(value: string) {
  const input = useRef<HTMLInputElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = value;
    const node = input.current;
    if (!node || before === value || reducedMotion() || !node.animate || node === document.activeElement) return;
    node.animate([
      { transform: `translateY(${Number(value) > Number(before) ? 4 : -4}px) scale(.94)` },
      { transform: "scale(1.09)", offset: .48 },
      { transform: "none" },
    ], { duration: 180, easing: settle });
  }, [value]);
  return input;
}
