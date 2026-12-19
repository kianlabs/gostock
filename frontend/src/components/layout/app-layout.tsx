import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { BottomNav, type BottomNavProps } from "./bottom-nav";

interface AppLayoutProps {
  children: ReactNode;
  mainClassName?: string;
  navigation?: BottomNavProps;
  footer?: ReactNode;
  enterFrom?: "right" | "left";
}

export function AppLayout({ children, mainClassName, navigation, footer, enterFrom }: AppLayoutProps) {
  const mainId = useId();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!enterFrom) return;
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [enterFrom]);

  return (
    <div className="mx-auto min-h-dvh w-full max-w-md overflow-x-clip bg-background">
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
      <main
        id={mainId}
        ref={mainRef}
        tabIndex={-1}
        data-enter-from={enterFrom}
        className={cn("app-main px-4 pt-4 pb-[calc(100px+env(safe-area-inset-bottom,0px))] focus:outline-none", mainClassName)}
      >
        {children}
      </main>
      {footer === undefined ? <BottomNav {...navigation} /> : footer}
    </div>
  );
}
