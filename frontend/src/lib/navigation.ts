export type NavigationTab = "home" | "stok" | "orders" | "customers";

export function activeTabFromHash(hash: string): NavigationTab {
  if (hash.startsWith("#/beranda")) return "home";
  if (hash.startsWith("#/pesanan") || hash.startsWith("#/siapkan") || hash.startsWith("#/rekening") || hash.startsWith("#/sinergi") || hash.startsWith("#/kas")) return "orders";
  if (hash.startsWith("#/pelanggan")) return "customers";
  if (hash.startsWith("#/bagikan")) return "stok";
  return "stok";
}
