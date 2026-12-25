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

export function isOrderDetailHash(hash: string): boolean {
  return ORDER_DETAIL_RE.test(hash);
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

let orderReturnHash = "#/pesanan";

export function recordOrderNavigation(fromHash: string, toHash: string): void {
  orderReturnHash = resolveOrderReturnHash(fromHash, toHash, orderReturnHash);
}

export function getOrderReturnHash(): string {
  return orderReturnHash;
}
