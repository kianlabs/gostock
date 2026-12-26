import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isUncertainMutationError } from "@/api/inventory";
import { reconcileNotifications, resolveNotificationPath } from "@/api/notifications";
import { HeaderActions } from "@/components/auth/header-actions";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { Button } from "@/components/ui/button";
import { consumeProgrammaticNavigation, isIOSWebKit, transitionPage } from "@/lib/motion";
import { recordNavigation, saveScrollPosition, syncNavigationStart } from "@/lib/navigation";
import { emitToast, subscribeToast, type ToastMessage } from "@/lib/toast";
import InventoryApp from "./App";
import { DashboardScreen } from "@/components/dashboard/dashboard-screen";
import { OrdersScreen } from "@/components/orders/orders-screen";
// Layar sekunder dan alur tulis dimuat terpisah agar bundle awal
// (Beranda/Stok/Pesanan harian) tetap ringan di iPhone Safari & Galaxy A5.
const CustomersScreen = lazy(() => import("@/components/customers/customers-screen").then((m) => ({ default: m.CustomersScreen })));
const OrderDetailScreen = lazy(() => import("@/components/orders/order-detail").then((m) => ({ default: m.OrderDetailScreen })));
const PreparationScreen = lazy(() => import("@/components/orders/preparation-screen").then((m) => ({ default: m.PreparationScreen })));
const QuickOrder = lazy(() => import("@/components/orders/quick-order").then((m) => ({ default: m.QuickOrder })));
const PaymentAccountsScreen = lazy(() => import("@/components/payments/payment-accounts-screen").then((m) => ({ default: m.PaymentAccountsScreen })));
const SynergyScreen = lazy(() => import("@/components/synergy/synergy-screen").then((m) => ({ default: m.SynergyScreen })));
const FinanceScreen = lazy(() => import("@/components/finance/finance-screen").then((m) => ({ default: m.FinanceScreen })));
const DailyReportScreen = lazy(() => import("@/components/daily-report/daily-report-screen").then((m) => ({ default: m.DailyReportScreen })));
const WhatsAppShareScreen = lazy(() => import("@/components/share/whatsapp-share-screen").then((m) => ({ default: m.WhatsAppShareScreen })));
const MenuScreen = lazy(() => import("@/components/menu/menu-screen").then((m) => ({ default: m.MenuScreen })));

function watchHash(notify: () => void) {
  let hash = location.hash;
  syncNavigationStart(hash);
  function change() {
    if (hash === location.hash) return;
    const prevHash = hash;
    const path = prevHash.split("?")[0];
    hash = location.hash;
    const next = hash.split("?")[0];
    const from = path.split("/");
    const to = next.split("/");
    if (to.length > from.length) saveScrollPosition(prevHash, window.scrollY);
    recordNavigation(hash);
    if (next === path) return notify();
    if (from[1] === "stok" && to[1] === "stok") {
      notify(); // Katalog mengelola pushState dan perpindahan riwayat sendiri.
      return;
    }
    // Pada iPhone Safari, gesture swipe back sudah menampilkan animasi native.
    // Jangan menumpuk View Transition di atas swipe tersebut.
    if (isIOSWebKit() && !consumeProgrammaticNavigation() && to.length < from.length) {
      notify();
      return;
    }
    transitionPage(to.length < from.length, notify, from.length <= 2 && to.length <= 2);
  }
  window.addEventListener("hashchange", change);
  window.addEventListener("popstate", change);
  return () => {
    window.removeEventListener("hashchange", change);
    window.removeEventListener("popstate", change);
  };
}

const readHash = () => window.location.hash;

function ToastHost({ hash }: { hash: string }) {
  const [toast, setToast] = useState<ToastMessage>();
  const [exitMs, setExitMs] = useState(0);
  const [actionState, setActionState] = useState<{ status: "idle" | "busy" | "retry" | "error"; detail?: string }>({ status: "idle" });
  const autoTimer = useRef<number | undefined>(undefined);
  const exitTimer = useRef<number | undefined>(undefined);
  const actionBusy = useRef(false);
  const activeToastId = useRef<number | undefined>(undefined);
  const shownAt = useRef<number>(0);
  const actionStatusRef = useRef(actionState.status);
  useEffect(() => {
    actionStatusRef.current = actionState.status;
  }, [actionState.status]);

  function dismiss(duration = 180) {
    if (actionBusy.current) return;
    window.clearTimeout(autoTimer.current);
    window.clearTimeout(exitTimer.current);
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      activeToastId.current = undefined;
      setExitMs(0);
      setToast(undefined);
      setActionState({ status: "idle" });
      return;
    }
    setExitMs(duration);
    exitTimer.current = window.setTimeout(() => {
      activeToastId.current = undefined;
      setExitMs(0);
      setToast(undefined);
      setActionState({ status: "idle" });
    }, duration + 100);
  }

  useEffect(() => {
    const unsubscribe = subscribeToast((next) => {
      window.clearTimeout(autoTimer.current);
      window.clearTimeout(exitTimer.current);
      actionBusy.current = false;
      activeToastId.current = next.id;
      shownAt.current = Date.now();
      setExitMs(0);
      setActionState({ status: "idle" });
      setToast(next);
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const delay = next.durationMs ?? (next.action ? 10_000 : next.href ? 6000 : reduced ? 1400 : 1600);
      autoTimer.current = window.setTimeout(() => dismiss(220), delay);
    }, () => {
      if (activeToastId.current !== undefined && actionStatusRef.current === "idle") {
        dismiss(100);
      }
    });
    return () => {
      unsubscribe();
      window.clearTimeout(autoTimer.current);
      window.clearTimeout(exitTimer.current);
    };
  }, []);

  const prevHash = useRef(hash);
  useEffect(() => {
    if (prevHash.current === hash) return;
    prevHash.current = hash;
    // Tutup toast aksi lama saat pengguna sudah berpindah ke layar/form baru (>300 ms setelah tampil),
    // agar tidak menutupi tombol input di layar kecil iPhone. Jangan tutup saat sedang membatalkan/retry.
    if (activeToastId.current !== undefined && actionStatusRef.current === "idle" && Date.now() - shownAt.current > 300) {
      dismiss(120);
    }
  }, [hash]);

  if (!toast) return null;

  async function runAction() {
    if (!toast?.action || actionBusy.current) return;
    window.clearTimeout(autoTimer.current);
    actionBusy.current = true;
    setActionState({ status: "busy" });
    const activeId = toast.id;
    try {
      const outcome = await toast.action.run();
      actionBusy.current = false;
      if (activeToastId.current !== activeId) return;
      emitToast({
        title: outcome?.doneTitle ?? "Input dibatalkan",
        detail: outcome?.doneDetail,
      });
    } catch (error) {
      actionBusy.current = false;
      if (activeToastId.current !== activeId) return;
      if (isUncertainMutationError(error)) {
        setActionState({
          status: "retry",
          detail: "Koneksi belum pasti. Ketuk Coba lagi untuk memastikan pembatalan.",
        });
      } else {
        const message = error instanceof Error ? error.message : "Pembatalan gagal.";
        setActionState({ status: "error", detail: message });
        autoTimer.current = window.setTimeout(() => dismiss(220), 6500);
      }
    }
  }

  const effectiveTone = actionState.status === "error"
    ? "destructive"
    : actionState.status === "retry"
      ? "keep"
      : (toast.tone ?? "ready");
  const toneClass = effectiveTone === "destructive"
    ? "text-destructive"
    : effectiveTone === "keep"
      ? "text-keep"
      : "text-ready";
  const detailText = actionState.detail ?? toast.detail;

  const content = (
    <>
      {effectiveTone === "ready"
        ? <CheckCircle2 aria-hidden="true" className={`size-5 shrink-0 ${toneClass}`} />
        : <AlertTriangle aria-hidden="true" className={`size-5 shrink-0 ${toneClass}`} />}
      <span className="min-w-0 flex-1 text-left">
        <span className={`block text-[15px] leading-snug font-semibold ${toneClass}`}>{toast.title}</span>
        {detailText && <span className="block text-xs leading-snug wrap-anywhere text-muted-foreground">{detailText}</span>}
      </span>
    </>
  );

  function finishExit(event: React.AnimationEvent) {
    if (event.target !== event.currentTarget) return;
    if (!exitMs) return;
    window.clearTimeout(exitTimer.current);
    setExitMs(0);
    setToast(undefined);
    setActionState({ status: "idle" });
  }

  const className = `app-control flex min-h-[72px] w-full items-center gap-3 rounded-action-bar border border-border/80 bg-card px-4 py-3 shadow-sm dark:border-border/60 ${exitMs ? "app-toast-exit" : "app-toast-enter"}`;
  const style = exitMs ? { animationDuration: `${exitMs}ms` } : undefined;
  return (
    <div key={toast.id} role={effectiveTone === "destructive" ? "alert" : "status"} aria-live="polite" className="fixed inset-x-0 bottom-[max(92px,calc(env(safe-area-inset-bottom,0px)+84px))] z-30 mx-auto w-[calc(100%-24px)] max-w-[388px] md:bottom-6 md:inset-x-auto md:right-6">
      {toast.action ? (
        <div className={className} style={style} onAnimationEnd={finishExit}>
          {content}
          <div className="flex shrink-0 items-center gap-1">
            {actionState.status !== "error" && (
              <Button
                type="button"
                variant={actionState.status === "retry" ? "default" : "secondary"}
                className="h-11 rounded-full px-3.5 text-xs font-semibold"
                disabled={actionState.status === "busy"}
                onClick={() => { void runAction(); }}
              >
                {actionState.status === "busy"
                  ? (toast.action.pendingLabel ?? "Membatalkan…")
                  : actionState.status === "retry"
                    ? (toast.action.retryLabel ?? "Coba lagi")
                    : toast.action.label}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 rounded-full text-muted-foreground"
              aria-label="Tutup notifikasi"
              disabled={actionState.status === "busy"}
              onClick={() => dismiss()}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </div>
        </div>
      ) : toast.href ? (
        <a href={toast.href} onClick={() => dismiss()} className={className} style={style} onAnimationEnd={finishExit}>{content}</a>
      ) : (
        <button type="button" onClick={() => dismiss()} className={className} style={style} onAnimationEnd={finishExit}>{content}</button>
      )}
    </div>
  );
}

export default function WorkspaceApp() {
  const [entering, setEntering] = useState(true);

  // Berjalan hanya setelah login PIN (komponen ini di dalam gerbang auth):
  // sinkronkan langganan notifikasi tanpa pernah meminta izin diam-diam.
  // Klik notifikasi yang tidak bisa dinavigasi service worker diteruskan ke
  // sini; perubahan hash tetap melewati penjaga draft.
  useEffect(() => {
    void reconcileNotifications().catch(() => undefined);
    if (!("serviceWorker" in navigator)) return;
    function onServiceWorkerMessage(event: MessageEvent) {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (data?.type === "gostock:notification-click") {
        location.hash = resolveNotificationPath(data.url).slice(1);
      } else if (data?.type === "gostock:subscription-changed") {
        void reconcileNotifications().catch(() => undefined);
      }
    }
    navigator.serviceWorker.addEventListener("message", onServiceWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onServiceWorkerMessage);
  }, []);
  const hash = useSyncExternalStore(watchHash, readHash);
  const [pathname, query] = (hash.slice(1) || "/beranda").split("?", 2);
  const [, tab, section, action] = pathname.split("/");
  const id = Number(section);
  const validId = Number.isSafeInteger(id) && id > 0;
  const params = new URLSearchParams(query);

  let screen;
  switch (tab) {
    case "stok": screen = <InventoryApp />; break;
    case "pelanggan":
      screen = <CustomersScreen key={pathname} id={validId ? id : undefined} params={params}
        mode={section === "tambah" ? "new" : validId && action === "edit" ? "edit" : undefined} />;
      break;
    case "pesanan":
      if (section === "catat" || (validId && action === "tambah")) {
        screen = <QuickOrder key={hash} params={params} existing={validId ? id : undefined} />;
      } else if (validId) {
        screen = <OrderDetailScreen key={id} id={id} />;
      } else {
        screen = <OrdersScreen key={`${pathname}?${params.get("pelanggan") ?? ""}`} params={params} />;
      }
      break;
    case "siapkan": screen = <PreparationScreen params={params} />; break;
    case "rekening": screen = <PaymentAccountsScreen />; break;
    case "sinergi": screen = <SynergyScreen params={params} />; break;
    case "kas": screen = <FinanceScreen />; break;
    case "rekap": screen = <DailyReportScreen params={params} />; break;
    case "bagikan": screen = <WhatsAppShareScreen />; break;
    case "menu": screen = <MenuScreen />; break;
    default: screen = <DashboardScreen admin={<HeaderActions />} />; break;
  }

  return (
    <>
      <div key={tab || "beranda"} className={entering ? "app-auth-success" : "app-tab-dissolve"}
        onAnimationEnd={(event) => {
          if (entering && event.target === event.currentTarget && event.animationName === "app-login") setEntering(false);
        }}>
        <Suspense fallback={<div className="mx-auto max-w-md px-4 pt-8"><CatalogState status={{ kind: "loading" }} /></div>}>
          {screen}
        </Suspense>
      </div>
      <ToastHost hash={hash} />
    </>
  );
}
