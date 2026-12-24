import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { authKey, fetchAdminSession, recordAdminActivity, type AuthSession } from "@/api/auth";
import { Button } from "@/components/ui/button";
import { AdminContext } from "./auth-context";
import { LoginScreen, PINChange } from "./pin-flow";
import { PINDots, PinFrame, PINResult } from "./pin-screen";
import { sanitizePendingStorage } from "@/lib/uncertain-storage";

type EndReason = "locked" | "logout" | "expired" | "changed";
type GatePage = "app" | "unlocking" | "change" | "changed";

export function AuthGate({ children }: { children: ReactNode }) {
  const [page, setPage] = useState<GatePage>("app");
  const [notice, setNotice] = useState<string>();
  const unlockTimer = useRef<number | undefined>(undefined);
  const query = useQueryClient();
  const previousAuthenticated = useRef(false);
  const channel = useRef<BroadcastChannel | undefined>(undefined);
  const status = useQuery({
    queryKey: authKey, queryFn: ({ signal }) => fetchAdminSession(signal), retry: false,
    refetchInterval: (entry) => entry.state.data?.authenticated ? 30_000 : false,
  });

  const clearPrivate = useCallback((reason: EndReason, broadcast = true) => {
    window.clearTimeout(unlockTimer.current);
    previousAuthenticated.current = false;
    sanitizePendingStorage();
    void query.cancelQueries();
    query.removeQueries({ predicate: (entry) => entry.queryKey[0] !== authKey[0] });
    query.getMutationCache().clear();
    query.setQueryData<AuthSession>(authKey, {
      configured: true, authenticated: false, server_now: Math.floor(Date.now() / 1000),
    });
    setPage(reason === "changed" ? "changed" : "app");
    setNotice(reason === "expired" ? "Sesi berakhir. Masukkan PIN kembali." :
      reason === "locked" ? "Aplikasi dikunci." : undefined);
    if (reason === "logout") window.history.replaceState(null, "", "#/beranda");
    if (broadcast) channel.current?.postMessage("locked");
  }, [query]);

  useEffect(() => {
    const expire = () => clearPrivate("expired", false);
    window.addEventListener("gostock:session-expired", expire);
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("gostock-admin-session");
      channel.current.addEventListener("message", expire);
    }
    return () => {
      window.removeEventListener("gostock:session-expired", expire);
      channel.current?.close();
      channel.current = undefined;
    };
  }, [clearPrivate]);

  const auth = status.data;
  const reload = status.refetch;
  useEffect(() => {
    if (!auth) return;
    if (!auth.authenticated) {
      if (previousAuthenticated.current) queueMicrotask(() => clearPrivate("expired", false));
      return;
    }
    previousAuthenticated.current = true;
    const delay = Math.max(500, ((auth.expires_at ?? auth.server_now) - auth.server_now) * 1000);
    const timer = window.setTimeout(() => {
      void reload().then((result) => {
        if (result.isError) clearPrivate("expired", false);
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [auth, clearPrivate, reload]);

  const authenticated = auth?.authenticated;
  useEffect(() => {
    if (!authenticated) return;
    let lastSent = 0;
    function record() {
      if (document.visibilityState !== "visible" || Date.now() - lastSent < 30_000) return;
      lastSent = Date.now();
      void recordAdminActivity().catch(() => { /* Pemeriksaan sesi melaporkan kedaluwarsa dan status jaringan. */ });
    }
    document.addEventListener("pointerdown", record, { passive: true });
    document.addEventListener("keydown", record);
    return () => {
      document.removeEventListener("pointerdown", record);
      document.removeEventListener("keydown", record);
    };
  }, [authenticated]);

  useEffect(() => () => window.clearTimeout(unlockTimer.current), []);

  function accept(session: AuthSession) {
    setNotice(undefined);
    void query.cancelQueries({ queryKey: authKey, exact: true });
    query.setQueryData(authKey, session);
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setPage("app");
      return;
    }
    setPage("unlocking");
    window.clearTimeout(unlockTimer.current);
    unlockTimer.current = window.setTimeout(() => setPage("app"), 700);
  }

  if (page === "changed") return <PINResult onContinue={() => setPage("app")} />;
  if (page === "unlocking") {
    return <div className="app-auth-success">
      <PinFrame title="Akses dibuka" subtitle="Selamat datang di GoStock" icon="success">
        <div className="pin-interaction">
          <PINDots length={6} />
          <p role="status" className="mt-[29px] text-sm text-ready">Membuka GoStock…</p>
        </div>
      </PinFrame>
    </div>;
  }
  if (!auth) {
    return <PinFrame title={status.isError ? "Akses belum tersedia" : "Memeriksa sesi"} subtitle={status.isError ? "Koneksi ke GoStock belum berhasil." : "Menyiapkan akses ke GoStock"}>
      {status.isError && <div className="pin-bottom">
        <Button type="button" className="h-[52px] w-full rounded-full" onClick={() => { void status.refetch(); }}>Coba lagi</Button>
      </div>}
    </PinFrame>;
  }
  if (!auth.configured) return <PinFrame title="PIN belum disiapkan" subtitle="Siapkan PIN melalui terminal administrator.">
    <div className="pin-bottom"><Button className="h-[52px] w-full rounded-full" onClick={() => { void status.refetch(); }}>Periksa kembali</Button></div>
  </PinFrame>;
  if (!auth.authenticated) {
    const retryAfter = auth.retry_after ?? 0;
    // Perangkat lain bisa memicu penguncian sebelum sesi diperbarui.
    const lockoutDeadline = retryAfter > 0 ? auth.server_now + retryAfter : 0;
    return <LoginScreen key={lockoutDeadline} initialDelay={retryAfter} notice={notice} onAuthenticated={accept}
      onLockoutExpired={() => { void status.refetch(); }} />;
  }
  if (page === "change") return <PINChange onClose={() => setPage("app")} onChanged={() => clearPrivate("changed")} onExpired={() => clearPrivate("expired")} />;
  return <AdminContext.Provider value={{ openPINChange: () => setPage("change"), endLocalSession: clearPrivate }}>
    {children}
  </AdminContext.Provider>;
}
