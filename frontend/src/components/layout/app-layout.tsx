import { useLayoutEffect, useId, useRef, type ReactNode } from "react";
import { HeaderActions } from "@/components/auth/header-actions";
import { isIOSWebKit } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { activeTabFromHash, getSavedScrollPosition } from "@/lib/navigation";
import { BottomNav, DesktopSidebar, type BottomNavProps } from "./bottom-nav";
import { PendingRecoveryBanner } from "./pending-recovery-banner";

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

  useLayoutEffect(() => {
    // Natural Safari history restoration should not compete with app focus/scroll.
    if (isIOSWebKit() && !enterFrom) return;
    if (enterFrom === "right") {
      window.scrollTo(0, 0);
      mainRef.current?.focus({ preventScroll: true });
      return;
    }
    const saved = getSavedScrollPosition(window.location.hash);
    if (enterFrom === "left") {
      window.scrollTo(0, saved ?? 0);
      mainRef.current?.focus({ preventScroll: true });
      return;
    }
    if (document.activeElement === document.body) {
      if (saved !== undefined) window.scrollTo(0, saved);
      mainRef.current?.focus({ preventScroll: true });
    }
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
      <div className="mx-auto flex min-h-dvh w-full max-w-md min-w-0 flex-1 flex-col md:mx-0 md:min-h-0 md:max-w-none">
        <main
          id={mainId}
          ref={mainRef}
          tabIndex={-1}
          data-enter-from={isIOSWebKit() ? undefined : enterFrom}
          className={cn(
            "app-main mx-auto w-full max-w-md flex-1 px-4 pt-[max(16px,env(safe-area-inset-top,0px))] focus:outline-none md:max-w-5xl md:px-8 md:pt-8 md:pb-24 xl:max-w-6xl",
            // Nav bawah sticky di aliran layout, jadi ruang bawah cukup
            // jarak ke nav. Footer aksi fixed tetap butuh ruang penuh.
            footer === undefined ? "pb-12" : "pb-[calc(112px+env(safe-area-inset-bottom,0px))]",
            mainClassName,
          )}
        >
          <PendingRecoveryBanner />
          {children}
        </main>
        {footer === undefined ? <BottomNav {...nav} /> : footer}
      </div>
    </div>
  );
}
