import { useSyncExternalStore } from "react";

export type ThemeMode = "dark" | "light";

export const THEME_STORAGE_KEY = "gostock:theme:v1";

const listeners = new Set<() => void>();

export function parseTheme(raw: unknown): ThemeMode {
  return raw === "light" ? "light" : "dark";
}

export function getTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Abaikan jika storage tidak tersedia (private mode).
  }
  if (typeof document !== "undefined") {
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
  }
  return "dark";
}

export function applyThemeToDocument(mode: ThemeMode) {
  if (typeof document === "undefined") return;
  const dark = mode === "dark";
  document.documentElement.classList.toggle("dark", dark);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#101010" : "#F7F6F3");
}

export function setTheme(mode: ThemeMode) {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
  } catch {
    // Tetap terapkan tema pada DOM walau penyimpanan gagal.
  }
  applyThemeToDocument(mode);
  for (const notify of listeners) notify();
}

export function subscribeTheme(notify: () => void) {
  listeners.add(notify);
  if (typeof window === "undefined") return () => { listeners.delete(notify); };
  function onStorage(event: StorageEvent) {
    if (event.key !== THEME_STORAGE_KEY) return;
    applyThemeToDocument(parseTheme(event.newValue));
    notify();
  }
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", onStorage);
  };
}

export function useTheme(): readonly [ThemeMode, (mode: ThemeMode) => void] {
  const mode = useSyncExternalStore<ThemeMode>(subscribeTheme, getTheme, () => "dark");
  return [mode, setTheme] as const;
}
