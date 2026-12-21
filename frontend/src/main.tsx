import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthGate } from "@/components/auth/auth-gate";
import { guardDraftNavigation } from "@/lib/use-draft-guard";
import { ConfirmDialogProvider } from "@/lib/confirm-dialog";
import WorkspaceApp from "./workspace-app";
import "./index.css";

guardDraftNavigation();
const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ConfirmDialogProvider><AuthGate><WorkspaceApp /></AuthGate></ConfirmDialogProvider>
    </QueryClientProvider>
  </StrictMode>,
);
