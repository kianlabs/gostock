// Progres Bagikan WhatsApp di perangkat ini. Hanya data katalog (nama model,
// motif, harga, URL foto); tidak ada data pelanggan. "opened" berarti share
// sheet sudah dibuka, BUKAN terkirim. Terkirim hanya dari konfirmasi pengguna.
import { useSyncExternalStore } from "react";
import type { ShareCandidate } from "./whatsapp-share.ts";

export const SHARE_PROGRESS_KEY = "gostock:whatsapp-share:v1";

export interface OpenedPhoto {
  item: ShareCandidate;
  confirmed: boolean;
}

export interface ShareProgress {
  selectedIds: number[];
  opened: OpenedPhoto[];
  startedAt?: number;
  // Ditulis sebelum share sheet dibuka. Bila aplikasi ditutup iOS di tengah
  // jalan, batch ini berstatus belum pasti dan tidak diulang diam-diam.
  attempt?: ShareCandidate[];
  caption?: { key: string; text: string };
}

const empty: ShareProgress = { selectedIds: [], opened: [] };

function isCandidate(value: unknown): value is ShareCandidate {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return Number.isSafeInteger(item.productId) && Number.isSafeInteger(item.motifId)
    && typeof item.productName === "string" && typeof item.motifName === "string"
    && typeof item.photoUrl === "string" && typeof item.ready === "number"
    && Array.isArray(item.sizes) && item.sizes.every((size) => size && typeof size.size === "string"
      && typeof size.ready === "number" && typeof size.price === "number");
}

export function parseShareProgress(raw: string | null): ShareProgress {
  if (!raw) return empty;
  try {
    const value = JSON.parse(raw) as Partial<ShareProgress> | null;
    if (!value || !Array.isArray(value.selectedIds) || !Array.isArray(value.opened)) return empty;
    const attempt = Array.isArray(value.attempt) ? value.attempt.filter(isCandidate) : [];
    return {
      selectedIds: value.selectedIds.filter((id) => Number.isSafeInteger(id)),
      opened: value.opened.filter((entry) => isCandidate(entry?.item))
        .map(({ item, confirmed }) => ({ item, confirmed: confirmed === true })),
      ...(typeof value.startedAt === "number" ? { startedAt: value.startedAt } : {}),
      ...(attempt.length ? { attempt } : {}),
      ...(typeof value.caption?.key === "string" && typeof value.caption.text === "string"
        ? { caption: { key: value.caption.key, text: value.caption.text } } : {}),
    };
  } catch {
    return empty;
  }
}

export function markOpened(progress: ShareProgress, items: readonly ShareCandidate[], confirmed: boolean, now = Date.now()): ShareProgress {
  const opened = new Map(progress.opened.map((entry) => [entry.item.motifId, entry]));
  for (const item of items) {
    opened.set(item.motifId, { item, confirmed: confirmed || opened.get(item.motifId)?.confirmed === true });
  }
  return { ...progress, opened: [...opened.values()], startedAt: progress.startedAt ?? now, attempt: undefined };
}

// Foto yang sudah dibuka tetap masuk teks penutup walau pilihannya dilepas atau
// stoknya habis sesudahnya, karena fotonya mungkin sudah ada di grup.
export function captionItems(selected: readonly ShareCandidate[], opened: readonly OpenedPhoto[]): ShareCandidate[] {
  const current = new Set(selected.map(({ motifId }) => motifId));
  return [...selected, ...opened.map(({ item }) => item).filter(({ motifId }) => !current.has(motifId))];
}

let cachedRaw: string | null | undefined;
let cached = empty;
let unsaved = false;
const listeners = new Set<() => void>();

function read(): ShareProgress {
  if (unsaved) return cached;
  let raw: string | null;
  try { raw = localStorage.getItem(SHARE_PROGRESS_KEY); }
  catch { return cached; }
  if (raw !== cachedRaw) { cachedRaw = raw; cached = parseShareProgress(raw); }
  return cached;
}

// Selalu mulai dari isi tersimpan terbaru agar hasil share sheet yang selesai
// setelah pindah halaman, atau dari tab lain, tidak saling menimpa.
export function changeShareProgress(update: (current: ShareProgress) => ShareProgress): boolean {
  const next = update(read());
  const raw = JSON.stringify(next);
  cached = next;
  try {
    localStorage.setItem(SHARE_PROGRESS_KEY, raw);
    cachedRaw = raw;
    unsaved = false;
  } catch {
    unsaved = true; // Progres tetap ada selama aplikasi terbuka.
  }
  for (const listener of listeners) listener();
  return !unsaved;
}

export const clearShareProgress = () => changeShareProgress(() => empty);

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === SHARE_PROGRESS_KEY || event.key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

export function useShareProgress(): ShareProgress {
  return useSyncExternalStore(subscribe, read);
}
