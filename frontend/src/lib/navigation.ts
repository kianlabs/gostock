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
