import { combineSignals } from "./inventory.ts";

export interface AuthSession {
  configured: boolean;
  authenticated: boolean;
  expires_at?: number;
  server_now: number;
  retry_after?: number;
}

export const authKey = ["admin-session"] as const;

export class AuthError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfter: number;

  constructor(status: number, code: string, message: string, retryAfter: number) {
    super(message);
    this.name = "AuthError";
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function authRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/auth/${path}`, {
      cache: "no-store",
      ...init,
      signal: combineSignals(init.signal, 15_000),
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new AuthError(0, "network", "Koneksi terputus. Coba lagi.", 0);
  }
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    const message = typeof details?.error === "string" ? details.error : "Permintaan tidak berhasil. Coba lagi.";
    const wait = typeof details?.retry_after === "number" ? details.retry_after : 0;
    throw new AuthError(response.status, typeof details?.code === "string" ? details.code : "", message, wait);
  }
  if (response.status === 204) return undefined as T;
  try {
    return await response.json() as T;
  } catch {
    throw new AuthError(0, "network", "Respons server tidak terbaca. Coba lagi.", 0);
  }
}

export function fetchAdminSession(signal?: AbortSignal) {
  return authRequest<AuthSession>("session", { signal });
}

function postAuth<T>(path: string, input?: unknown) {
  return authRequest<T>(path, {
    method: "POST",
    ...(input === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
  });
}

export function loginWithPIN(pin: string) {
  return postAuth<AuthSession>("login", { pin });
}

export function changeAdminPIN(current: string, next: string) {
  return postAuth<void>("pin", { current_pin: current, new_pin: next });
}

export function endAdminSession(action: "lock" | "logout") {
  return postAuth<void>(action);
}

export function recordAdminActivity() {
  return postAuth<void>("activity");
}
