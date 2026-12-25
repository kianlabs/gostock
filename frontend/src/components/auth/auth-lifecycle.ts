export type AuthGatePage = "app" | "unlocking" | "change" | "changed";

export type AuthViewStage =
  | "splash"
  | "splash-error"
  | "offline-error"
  | "unconfigured"
  | "login"
  | "unlocking"
  | "change"
  | "changed"
  | "app";

export interface AuthLifecycleInput {
  initialized: boolean;
  hasAuth: boolean;
  isError: boolean;
  configured: boolean;
  authenticated: boolean;
  page: AuthGatePage;
}

// Menentukan layar autentikasi tanpa artificial delay dan memastikan splash
// hanya muncul saat cold start pertama (tidak berulang saat warm resume,
// sesi habis, kunci aplikasi, atau logout).
export function resolveAuthStage(input: AuthLifecycleInput): AuthViewStage {
  if (input.page === "changed") return "changed";
  if (input.page === "unlocking") return "unlocking";
  if (!input.hasAuth) {
    if (!input.initialized) return input.isError ? "splash-error" : "splash";
    return input.isError ? "offline-error" : "login";
  }
  if (!input.configured) return "unconfigured";
  if (!input.authenticated) return "login";
  if (input.page === "change") return "change";
  return "app";
}
