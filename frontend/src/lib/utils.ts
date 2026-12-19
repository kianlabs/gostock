export { cn } from "cn"

export function replaceHashParams(path: string, values: Record<string, string>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  const next = `#${path}${query ? `?${query}` : ""}`;
  if (window.location.hash !== next) {
    window.history.replaceState(null, "", next);
  }
}
