import { useEffect, useId, useRef, type ReactNode } from "react";
import { HeaderActions } from "@/components/auth/header-actions";
import { cn } from "@/lib/utils";
import { activeTabFromHash } from "@/lib/navigation";
import { BottomNav, DesktopSidebar, type BottomNavProps } from "./bottom-nav";

interface AppLayoutProps {
  children: ReactNode;
  mainClassName?: string;
  navigation?: BottomNavProps;
  footer?: ReactNode;
  enterFrom?: "right" | "left";
}

export function AppLayout({ children, mainClassName, navigation, footer, enterFrom }: AppLayoutProps) {
  // Layar detail tidak selalu mengirim navigation; tab aktif ikut hash.
  const nav = navigation ?? { activeTab: activeTabFromHash(window.location.hash) };
  const mainId = useId();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!enterFrom && document.activeElement !== document.body) return;
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [enterFrom]);

  return (
    <div className="app-screen min-h-dvh w-full overflow-x-clip bg-background md:flex">
      <a
        href={`#${mainId}`}
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:z-20 focus:rounded-search focus:bg-card focus:p-3 focus:outline-2 focus:outline-ring"
      >
        Langsung ke konten
      </a>
      <DesktopSidebar {...nav} admin={<HeaderActions />} />
      <div className="mx-auto min-w-0 w-full max-w-md flex-1 md:mx-0 md:max-w-none">
        <main
          id={mainId}
          ref={mainRef}
          tabIndex={-1}
          data-enter-from={enterFrom}
          className={cn(
            "app-main mx-auto w-full max-w-md px-4 pt-[max(16px,env(safe-area-inset-top,0px))] pb-[calc(100px+env(safe-area-inset-bottom,0px))] focus:outline-none md:max-w-5xl md:px-8 md:pt-8 md:pb-24 xl:max-w-6xl",
            mainClassName,
          )}
        >
          {children}
        </main>
        {footer === undefined ? <div className="md:hidden"><BottomNav {...nav} /></div> : footer}
      </div>
    </div>
  );
}
