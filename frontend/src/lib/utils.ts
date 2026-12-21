import { useLayoutEffect, useState, type RefObject } from "react";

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
  }
}

// Wait for the dialog itself, excluding animations on controls inside it.
export function useDialogExit(dialog: RefObject<HTMLDialogElement | null>) {
  const [finish, setFinish] = useState<() => void>();

  useLayoutEffect(() => {
    if (!finish) return;
    const animations = dialog.current?.getAnimations() ?? [];
    let active = true;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!active) return;
      setFinish(undefined);
      finish();
    });
    return () => { active = false; };
  }, [dialog, finish]);

  return { closing: !!finish, closeAfterExit: (callback: () => void) => setFinish(() => callback) };
}
