export type NavigationTab = "home" | "stok" | "orders" | "menu";

export function activeTabFromHash(hash: string): NavigationTab {
  if (hash.startsWith("#/beranda")) return "home";
  if (hash.startsWith("#/pesanan")) return "orders";
  if (
    hash.startsWith("#/menu") ||
    hash.startsWith("#/pelanggan") ||
    hash.startsWith("#/sinergi") ||
    hash.startsWith("#/siapkan") ||
    hash.startsWith("#/kas") ||
    hash.startsWith("#/rekap") ||
    hash.startsWith("#/rekening") ||
    hash.startsWith("#/bagikan")
  ) {
    return "menu";
  }
  return "stok";
}

const ORDER_DETAIL_RE = /^#\/pesanan\/[1-9]\d*(?:\?.*)?$/;
const ORDER_ADD_ITEMS_RE = /^#\/pesanan\/[1-9]\d*\/tambah(?:\?.*)?$/;
const ORDER_CREATE_RE = /^#\/pesanan\/catat(?:\?.*)?$/;
const CUSTOMER_CREATE_RE = /^\/pelanggan\/tambah$/;
const CUSTOMER_EDIT_RE = /^\/pelanggan\/[1-9]\d*\/edit$/;
const CATALOG_PRODUCT_RE = /^\/stok\/[1-9]\d*$/;
const CATALOG_MOTIF_RE = /^\/stok\/[1-9]\d*\/motif\/[1-9]\d*$/;
const MAX_HISTORY_ENTRIES = 30;

export function isOrderDetailHash(hash: string): boolean {
  return ORDER_DETAIL_RE.test(hash);
}

export function normalizeHash(hash: string): string {
  return hash && hash.startsWith("#/") ? hash : "#/beranda";
}

function splitHash(hash: string): { path: string; params: URLSearchParams } {
  const [rawPath, query] = normalizeHash(hash).slice(1).split("?", 2);
  const path = rawPath.replace(/\/+$/, "") || "/beranda";
  return { path, params: new URLSearchParams(query) };
}

function sectionOf(hash: string): string {
  return splitHash(hash).path.split("/")[1] || "beranda";
}

// Kunci rute menyamakan perubahan filter query (mis. ?status=keep atau ?sumber=sinergi)
// pada layar yang sama, namun memisahkan sub-tampilan katalog (?aksi=restock/edit/single/bulk/history).
export function hashRouteKey(hash: string): string {
  const { path, params } = splitHash(hash);
  const aksi = params.get("aksi");
  if (path === "/stok" && (aksi === "restock" || aksi === "pilih-model")) {
    return `/stok?aksi=${aksi}`;
  }
  if (CATALOG_PRODUCT_RE.test(path) && aksi && ["single", "bulk", "restock", "edit-model"].includes(aksi)) {
    return `${path}?aksi=${aksi}`;
  }
  if (CATALOG_MOTIF_RE.test(path) && aksi && ["edit-motif", "history"].includes(aksi)) {
    return `${path}?aksi=${aksi}`;
  }
  return path;
}

export function isRootTabHash(hash: string): boolean {
  const key = hashRouteKey(hash);
  return key === "/beranda" || key === "/stok" || key === "/pesanan" || key === "/menu";
}

export function isTransientFormHash(hash: string): boolean {
  const norm = normalizeHash(hash);
  if (ORDER_CREATE_RE.test(norm) || ORDER_ADD_ITEMS_RE.test(norm)) return true;
  const { path, params } = splitHash(norm);
  if (CUSTOMER_CREATE_RE.test(path) || CUSTOMER_EDIT_RE.test(path)) return true;
  if (path === "/stok/tambah-model") return true;
  const aksi = params.get("aksi");
  if (path === "/stok" && aksi === "restock") return true;
  if (CATALOG_PRODUCT_RE.test(path) && aksi && ["single", "bulk", "restock", "edit-model"].includes(aksi)) return true;
  if (CATALOG_MOTIF_RE.test(path) && aksi === "edit-motif") return true;
  return false;
}

function isCatalogCreateOrRestock(hash: string): boolean {
  const { path, params } = splitHash(hash);
  if (path === "/stok/tambah-model") return true;
  if (path === "/stok") return params.get("aksi") === "restock";
  return false;
}

// Transisi murni tumpukan navigasi in-app:
// 1) Perubahan query pada rute yang sama memperbarui puncak stack tanpa menambah entri.
// 2) Kembali ke rute yang sudah ada di stack memangkas stack sampai posisi itu (bebas ping-pong).
// 3) Pindah langsung ke tab akar (BottomNav) mereset stack ke tab tersebut.
// 4) Meninggalkan formulir sementara ke layar hasil (mis. simpan pesanan/pelanggan baru)
//    menggantikan entri formulir sehingga tombol Kembali tidak balik ke formulir kosong.
export function pushNavigation(stack: readonly string[], rawToHash: string): string[] {
  const to = normalizeHash(rawToHash);
  if (stack.length === 0) return [to];
  const toKey = hashRouteKey(to);
  const top = stack[stack.length - 1];
  const topKey = hashRouteKey(top);
  if (toKey === topKey) {
    return [...stack.slice(0, -1), to];
  }
  let existingIndex = -1;
  for (let i = stack.length - 2; i >= 0; i--) {
    if (hashRouteKey(stack[i]) === toKey) {
      existingIndex = i;
      break;
    }
  }
  if (existingIndex >= 0) {
    return [...stack.slice(0, existingIndex), to];
  }
  if (isRootTabHash(to)) {
    return [to];
  }
  if (isTransientFormHash(top) && !isTransientFormHash(to)) {
    return [...stack.slice(0, -1), to];
  }
  const next = [...stack, to];
  return next.length > MAX_HISTORY_ENTRIES ? next.slice(next.length - MAX_HISTORY_ENTRIES) : next;
}

export function replaceNavigationTop(stack: readonly string[], rawToHash: string): string[] {
  const to = normalizeHash(rawToHash);
  if (stack.length === 0) return [to];
  return [...stack.slice(0, -1), to];
}

export function resolveBackHash(stack: readonly string[], fallback: string): string {
  if (stack.length >= 2) {
    return stack[stack.length - 2];
  }
  return fallback;
}

export function resolveOrderReturnHash(
  fromHash: string,
  toHash: string,
  currentReturn = "#/pesanan",
): string {
  if (!isOrderDetailHash(toHash)) {
    if (ORDER_ADD_ITEMS_RE.test(toHash)) return currentReturn;
    return "#/pesanan";
  }
  if (isOrderDetailHash(fromHash) || ORDER_ADD_ITEMS_RE.test(fromHash)) {
    return currentReturn;
  }
  if (ORDER_CREATE_RE.test(fromHash)) {
    return "#/pesanan";
  }
  return fromHash && fromHash.startsWith("#/") ? fromHash : "#/pesanan";
}

export function resolveCatalogEntryReturnHash(fromHash: string, toHash: string): string | undefined {
  if (!isCatalogCreateOrRestock(toHash)) return undefined;
  const from = normalizeHash(fromHash);
  if (sectionOf(from) === "stok") return undefined;
  return from;
}

export function resolveSectionReturnHash(
  section: string,
  fromHash: string,
  toHash: string,
  currentReturn?: string,
): string | undefined {
  if (sectionOf(toHash) !== section) return currentReturn;
  const from = normalizeHash(fromHash);
  if (sectionOf(from) === section) return currentReturn;
  return from;
}

let navigationStack: string[] = [];

function ensureStack(): string[] {
  if (navigationStack.length === 0) {
    const initial = typeof window !== "undefined" ? window.location.hash : "#/beranda";
    navigationStack = [normalizeHash(initial)];
  }
  return navigationStack;
}

export function syncNavigationStart(hash: string): void {
  const normalized = normalizeHash(hash);
  if (navigationStack.length === 0) {
    navigationStack = [normalized];
    return;
  }
  const top = navigationStack[navigationStack.length - 1];
  if (hashRouteKey(top) === hashRouteKey(normalized)) {
    navigationStack = replaceNavigationTop(navigationStack, normalized);
  }
}

export function recordNavigation(toHash: string): void {
  navigationStack = pushNavigation(ensureStack(), toHash);
}

export function replaceCurrentNavigation(toHash: string): void {
  const current = ensureStack();
  const to = normalizeHash(toHash);
  // Jika replace mengganti ke rute yang sudah ada lebih dulu (mis. catalog back fallback),
  // pangkas stack agar tetap bebas loop; jika sama/baru, ganti puncak stack.
  const toKey = hashRouteKey(to);
  if (hashRouteKey(current[current.length - 1]) === toKey) {
    navigationStack = replaceNavigationTop(current, to);
    return;
  }
  let existingIndex = -1;
  for (let i = current.length - 2; i >= 0; i--) {
    if (hashRouteKey(current[i]) === toKey) {
      existingIndex = i;
      break;
    }
  }
  if (existingIndex >= 0) {
    navigationStack = [...current.slice(0, existingIndex), to];
    return;
  }
  navigationStack = replaceNavigationTop(current, to);
}

export function getBackHash(fallback: string): string {
  return resolveBackHash(ensureStack(), fallback);
}

export function getOrderReturnHash(): string {
  return getBackHash("#/pesanan");
}

export function getCatalogEntryReturnHash(): string | undefined {
  const stack = ensureStack();
  const top = stack[stack.length - 1];
  if (!isCatalogCreateOrRestock(top) || stack.length < 2) return undefined;
  const prev = stack[stack.length - 2];
  if (sectionOf(prev) === "stok") return undefined;
  return prev;
}

export function getSectionReturnHash(_section: string, fallback: string): string {
  return getBackHash(fallback);
}

export function recordOrderNavigation(_fromHash: string, toHash: string): void {
  recordNavigation(toHash);
}

export function resetNavigationForTests(initialHash?: string): void {
  navigationStack = initialHash ? [normalizeHash(initialHash)] : [];
  scrollPositions.clear();
}

const scrollPositions = new Map<string, number>();

export function saveScrollPosition(hash: string, y: number): void {
  const key = hashRouteKey(hash);
  if (!Number.isFinite(y) || y < 0) return;
  scrollPositions.delete(key);
  scrollPositions.set(key, Math.round(y));
  if (scrollPositions.size > MAX_HISTORY_ENTRIES) {
    const oldest = scrollPositions.keys().next().value;
    if (oldest !== undefined) scrollPositions.delete(oldest);
  }
}

export function getSavedScrollPosition(hash: string): number | undefined {
  return scrollPositions.get(hashRouteKey(hash));
}
