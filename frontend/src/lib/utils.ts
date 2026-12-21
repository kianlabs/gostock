import { useLayoutEffect, useState, type RefObject } from "react";
import { notifyOverlayUrlReplaced } from "./use-overlay-back";

export { cn } from "cn"

export function replaceHashParams(path: string, values: Record<string, string>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  const next = `#${path}${query ? `?${query}` : ""}`;
  if (window.location.hash !== next) {
    window.history.replaceState(window.history.state, "", next);
    notifyOverlayUrlReplaced(window.location.href);
  }
}

// Wait for the dialog itself, excluding animations on controls inside it.
export function useDialogExit(dialog: RefObject<HTMLDialogElement | null>) {
  const [finish, setFinish] = useState<() => void>();

  useLayoutEffect(() => {
    if (!finish) return;
    const animations = dialog.current?.getAnimations() ?? [];
    let active = true;
    // Bounded: a paused or never-finishing animation must not trap the
    // overlay; exit animations here are at most 250ms.
    const bounded = Promise.race([
      Promise.allSettled(animations.map((animation) => animation.finished)),
      new Promise((resolve) => setTimeout(resolve, 350)),
    ]);
    void bounded.then(() => {
      if (!active) return;
      setFinish(undefined);
      finish();
    });
    return () => { active = false; };
  }, [dialog, finish]);

  return { closing: !!finish, closeAfterExit: (callback: () => void) => setFinish(() => callback) };
}
