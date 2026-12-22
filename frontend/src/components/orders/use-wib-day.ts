import { useEffect, useState } from "react";
import { wibDateValue } from "./order-schedule";

function currentClock() {
  const now = Date.now() / 1000;
  return { now, day: wibDateValue(now) };
}

// Periksa pergantian hari WIB saat tab kembali aktif dan setiap menit selama terbuka.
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
