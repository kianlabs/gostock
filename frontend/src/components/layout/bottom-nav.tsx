import { House, Menu, Package, ShoppingBag } from "lucide-react";
import type { ReactNode } from "react";
import type { NavigationTab } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const navigationItems = [
  { id: "home", label: "Beranda", icon: House },
  { id: "stok", label: "Stok", icon: Package },
  { id: "orders", label: "Pesanan", icon: ShoppingBag },
  { id: "menu", label: "Menu", icon: Menu },
] as const;

const tabHrefs: Record<NavigationTab, string> = {
  home: "#/beranda",
  stok: "#/stok",
  orders: "#/pesanan",
  menu: "#/menu",
};

export interface BottomNavProps {
  activeTab?: NavigationTab;
  hrefs?: Partial<Record<NavigationTab, string>>;
}

export function DesktopSidebar({ activeTab = "stok", hrefs, admin }: BottomNavProps & { admin?: ReactNode }) {
  return (
    <aside aria-label="Navigasi desktop" className="hidden md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:flex-col md:border-r md:border-border md:bg-card md:px-4 md:py-6 md:overflow-y-auto">
      <div className="mb-8 flex items-center justify-between px-2">
        <a href="#/beranda" className="app-control flex min-h-11 items-center rounded-search text-2xl leading-[30px] font-bold tracking-[-1.05px]">gostock.</a>
        {admin}
      </div>
      <nav aria-label="Menu utama" className="grid gap-1">
        {navigationItems.map(({ id, label, icon: Icon }) => {
          const isActive = id === activeTab;
          const href = hrefs?.[id] ?? tabHrefs[id];
          return (
            <a
              key={id}
              href={href}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "app-control flex h-11 items-center gap-3 rounded-search px-3 text-sm font-medium",
                isActive ? "bg-accent font-semibold text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <Icon aria-hidden="true" size={20} strokeWidth={1.75} />
              <span>{label}</span>
            </a>
          );
        })}
      </nav>
    </aside>
  );
}

export function BottomNav({ activeTab = "stok", hrefs }: BottomNavProps) {
  return (
    <nav aria-label="Navigasi utama" className="app-bottom app-bottom-nav">
      <ul className="grid h-16 grid-cols-4 rounded-navigation border border-border/80 bg-card/95 p-1 px-[7px] shadow-[0_6px_24px_rgba(0,0,0,0.08)] backdrop-blur-md dark:border-border/60 dark:shadow-[0_10px_28px_rgba(0,0,0,0.5)]">
        {navigationItems.map(({ id, label, icon: Icon }) => {
          const isActive = id === activeTab;
          const href = hrefs?.[id] ?? tabHrefs[id];
          const className = cn(
            "relative isolate flex min-w-0 flex-col items-center justify-center gap-1 rounded-tab text-[clamp(11px,3vw,12px)] leading-4",
            isActive ? "font-semibold text-foreground" : "text-muted-foreground",
          );
          const content = (
            <>
              {isActive && <span aria-hidden="true" className="app-indicator absolute inset-0 -z-10 rounded-tab bg-accent" />}
              <Icon aria-hidden="true" size={20} strokeWidth={1.75} />
              <span>{label}</span>
            </>
          );

          return (
            <li key={id} className="grid min-w-0">
              {href ? (
                <a href={href} aria-current={isActive ? "page" : undefined} className={cn("app-control hover:text-foreground", className)}>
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
