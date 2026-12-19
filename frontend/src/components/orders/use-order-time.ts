import { useEffect, useState } from "react";

export function useOrderTime(serverNow?: number) {
  const [now, setNow] = useState(() => serverNow ?? Math.floor(Date.now() / 1000));

  useEffect(() => {
    const baseOffset = serverNow ? serverNow - Math.floor(Date.now() / 1000) : 0;
    const timer = window.setInterval(() => {
      setNow(Math.floor(Date.now() / 1000) + baseOffset);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [serverNow]);

  return serverNow && Math.abs(now - serverNow) > 60 ? serverNow : now;
}
