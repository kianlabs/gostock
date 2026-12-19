import { useEffect, useState } from "react";

export function useOrderTime(serverNow?: number) {
  const [offset] = useState(() => (serverNow ? serverNow - Math.floor(Date.now() / 1000) : 0));
  const effectiveOffset = serverNow ? serverNow - Math.floor(Date.now() / 1000) : offset;
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000) + effectiveOffset);

  useEffect(() => {
    const baseOffset = serverNow ? serverNow - Math.floor(Date.now() / 1000) : 0;
    const sync = () => setNow(Math.floor(Date.now() / 1000) + baseOffset);
    sync();
    const timer = window.setInterval(sync, 15_000);
    return () => window.clearInterval(timer);
  }, [serverNow]);

  return now;
}
