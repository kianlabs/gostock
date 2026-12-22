import { useEffect, useState } from "react";
import { wibDateValue } from "./order-schedule";

function currentClock() {
  const now = Date.now() / 1000;
  return { now, day: wibDateValue(now) };
}

// A slow heartbeat plus focus/visibility events keeps WIB date and validation
// time honest across midnight without aggressive polling or a new dependency.
export function useWibClock() {
  const [clock, setClock] = useState(currentClock);
  useEffect(() => {
    const refresh = () => setClock(currentClock());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return clock;
}

export function useWibDay() {
  return useWibClock().day;
}
