import { useSyncExternalStore } from "react";
import { AdminMenu } from "@/components/auth/admin-menu";
import InventoryApp from "./App";
import { CustomersScreen } from "@/components/customers/customers-screen";
import { DashboardScreen } from "@/components/dashboard/dashboard-screen";
import { OrderDetailScreen } from "@/components/orders/order-detail";
import { OrdersScreen } from "@/components/orders/orders-screen";
import { PreparationScreen } from "@/components/orders/preparation-screen";
import { QuickOrder } from "@/components/orders/quick-order";

function watchHash(notify: () => void) {
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
  };
}

const readHash = () => window.location.hash;

export default function WorkspaceApp() {
  const hash = useSyncExternalStore(watchHash, readHash);
  const [pathname, query] = (hash.slice(1) || "/beranda").split("?", 2);
  const [, tab, section, action] = pathname.split("/");
  const id = Number(section);
  const validId = Number.isSafeInteger(id) && id > 0;
  const params = new URLSearchParams(query);

  switch (tab) {
    case "stok": return <InventoryApp />;
    case "pelanggan":
      return <CustomersScreen key={pathname} id={validId ? id : undefined}
        mode={section === "tambah" ? "new" : validId && action === "edit" ? "edit" : undefined} />;
    case "pesanan":
      if (section === "catat" || (validId && action === "tambah")) {
        return <QuickOrder key={pathname} params={params} existing={validId ? id : undefined} />;
      }
      if (validId) return <OrderDetailScreen key={id} id={id} />;
      return <OrdersScreen key={hash} params={params} />;
    case "siapkan": return <PreparationScreen />;
    default: return <DashboardScreen admin={<AdminMenu />} />;
  }
}
