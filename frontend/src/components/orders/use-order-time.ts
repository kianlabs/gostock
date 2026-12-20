import { useEffect, useState } from "react";

export function useOrderTime(serverNow?: number) {
  const [clock, setClock] = useState(() => ({ serverNow, now: serverNow ?? Math.floor(Date.now() / 1000) }));

  useEffect(() => {
    const start = performance.now();
    const base = serverNow ?? Math.floor(Date.now() / 1000);
    const timer = window.setInterval(() => {
      setClock({ serverNow, now: base + Math.floor((performance.now() - start) / 1000) });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [serverNow]);

  return serverNow !== clock.serverNow ? (serverNow ?? clock.now) : clock.now;
}
