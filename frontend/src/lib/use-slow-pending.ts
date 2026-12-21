import { useEffect, useState } from "react";

export function useSlowPending(pending: boolean, delayMs = 3_000): boolean {
  const [prevPending, setPrevPending] = useState(pending);
  const [slow, setSlow] = useState(false);

  if (pending !== prevPending) {
    setPrevPending(pending);
    if (!pending) setSlow(false);
  }

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [pending, delayMs]);

  return pending && slow;
}
