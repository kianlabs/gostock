import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthGate } from "@/components/auth/auth-gate";
import { ErrorBoundary } from "@/components/error-boundary";
import { installOverlayBackListener } from "@/lib/use-overlay-back";
import { guardDraftNavigation } from "@/lib/use-draft-guard";
import { ConfirmDialogProvider } from "@/lib/confirm-dialog";
import { isIOSWebKit } from "@/lib/motion";
import { applyThemeToDocument, getTheme } from "@/lib/theme";
import { registerServiceWorker } from "@/api/notifications";
import WorkspaceApp from "./workspace-app";
import "./index.css";

applyThemeToDocument(getTheme());
if (isIOSWebKit()) document.documentElement.dataset.iosWebkit = "true";
installOverlayBackListener();
guardDraftNavigation();
// Registrasi tidak meminta izin notifikasi; izin hanya dari lonceng di
// header. Kegagalan registrasi tidak boleh menghalangi aplikasi.
void registerServiceWorker().catch(() => undefined);
const queryClient = new QueryClient({
  defaultOptions: {
    // staleTime 10 detik mencegah refetch instan saat berpindah tab/WA di atas RTT tunnel,
    // sementara seluruh mutasi lintas workflow memanggil invalidateQueries secara eksplisit.
    queries: { retry: 1, retryDelay: 1_000, staleTime: 10_000 },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ConfirmDialogProvider><AuthGate><WorkspaceApp /></AuthGate></ConfirmDialogProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
