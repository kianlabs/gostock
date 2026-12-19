import { House, Package, ShoppingBag, Users } from "lucide-react";
import { cn } from "@/lib/utils";

const navigationItems = [
  { id: "home", label: "Beranda", icon: House },
  { id: "stok", label: "Stok", icon: Package },
  { id: "orders", label: "Pesanan", icon: ShoppingBag },
  { id: "customers", label: "Pelanggan", icon: Users },
] as const;

const tabHrefs = { home: "#/beranda", stok: "#/stok", orders: "#/pesanan", customers: "#/pelanggan" };

type NavigationTab = (typeof navigationItems)[number]["id"];

export interface BottomNavProps {
  activeTab?: NavigationTab;
  hrefs?: Partial<Record<NavigationTab, string>>;
}

export function BottomNav({ activeTab = "stok", hrefs }: BottomNavProps) {
  return (
    <nav aria-label="Navigasi utama" className="app-bottom">
      <ul className="grid h-16 grid-cols-4 rounded-navigation border border-border bg-card p-1 px-[7px]">
        {navigationItems.map(({ id, label, icon: Icon }) => {
          const isActive = id === activeTab;
          const href = hrefs?.[id] ?? tabHrefs[id];
          const className = cn(
            "flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-tab text-[clamp(10px,3vw,12px)] leading-4",
            isActive ? "bg-accent font-semibold text-foreground" : "text-muted-foreground",
          );
          const content = <><Icon aria-hidden="true" size={20} /><span>{label}</span></>;

          return (
            <li key={id} className="grid min-w-0">
              {href ? (
                <a href={href} aria-current={isActive ? "page" : undefined} className={cn("app-control hover:bg-accent hover:text-foreground", className)}>
                  {content}
                </a>
              ) : (
                <span aria-current={isActive ? "page" : undefined} aria-disabled={!isActive || undefined} className={className}>
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
