import { useEffect, useState } from "react";
import { wibDateValue } from "./order-schedule";

// A slow heartbeat plus focus/visibility events keeps "today" and "tomorrow"
// honest across a WIB midnight without aggressive polling or a new dependency.
export function useWibDay() {
  const [day, setDay] = useState(() => wibDateValue());
  useEffect(() => {
    const refresh = () => setDay(wibDateValue());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return day;
}
