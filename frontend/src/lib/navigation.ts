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
const RETURNABLE_SECTIONS = new Set(["siapkan", "sinergi", "kas", "bagikan", "rekening"]);

export function isOrderDetailHash(hash: string): boolean {
  return ORDER_DETAIL_RE.test(hash);
}

function normalizedHash(hash: string): string {
  return hash && hash.startsWith("#/") ? hash : "#/beranda";
}

function sectionOf(hash: string): string {
  const path = normalizedHash(hash).slice(1).split("?", 2)[0];
  return path.split("/")[1] || "beranda";
}

function isCatalogCreateOrRestock(hash: string): boolean {
  const [path, query] = normalizedHash(hash).slice(1).split("?", 2);
  if (path === "/stok/tambah-model") return true;
  if (path === "/stok") return new URLSearchParams(query).get("aksi") === "restock";
  return false;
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
  const from = normalizedHash(fromHash);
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
  const from = normalizedHash(fromHash);
  if (sectionOf(from) === section) return currentReturn;
  return from;
}

let orderReturnHash = "#/pesanan";
let catalogEntryReturnHash: string | undefined;
const sectionReturnHashes = new Map<string, string>();

export function recordOrderNavigation(fromHash: string, toHash: string): void {
  const from = normalizedHash(fromHash);
  const to = normalizedHash(toHash);
  orderReturnHash = resolveOrderReturnHash(from, to, orderReturnHash);
  catalogEntryReturnHash = resolveCatalogEntryReturnHash(from, to);
  const toSection = sectionOf(to);
  if (RETURNABLE_SECTIONS.has(toSection)) {
    const next = resolveSectionReturnHash(toSection, from, to, sectionReturnHashes.get(toSection));
    if (next) sectionReturnHashes.set(toSection, next);
  }
}

export function getOrderReturnHash(): string {
  return orderReturnHash;
}

export function getCatalogEntryReturnHash(): string | undefined {
  return catalogEntryReturnHash;
}

export function getSectionReturnHash(section: string, fallback: string): string {
  return sectionReturnHashes.get(section) ?? fallback;
}
