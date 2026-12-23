export class InventoryRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "InventoryRequestError";
  }
}

export function isInventoryConflict(error: unknown) {
  return error instanceof InventoryRequestError && error.status === 409;
}

export function combineSignals(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  const abort = () => controller.abort(signal.aborted ? signal.reason : timeout.reason);
  if (signal.aborted || timeout.aborted) {
    abort();
  } else {
    signal.addEventListener("abort", abort, { once: true });
    timeout.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

export function generateRequestKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function apiRequest<T = void>(path: string, init?: RequestInit, timeoutMs = 90_000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, signal: combineSignals(init?.signal, timeoutMs) });
  } catch (cause) {
    if (init?.signal?.aborted) throw cause;
    throw new InventoryRequestError(0, "Koneksi terputus atau permintaan melewati batas waktu.");
  }

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/api/auth/")) window.dispatchEvent(new Event("gostock:session-expired"));
    const body = await response.json().catch(() => null);
    const message = typeof body?.error === "string" ? body.error : "Permintaan inventaris gagal.";
    throw new InventoryRequestError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  try {
    return await response.json() as T;
  } catch {
    throw new InventoryRequestError(0, "Respons server tidak terbaca. Coba lagi.");
  }
}

export function deleteCatalogEntry(path: string, confirmation: {
  name: string;
  variants: { id: number; size: string; stock: number }[];
}, key: string) {
  return apiRequest(`${path}/permanent`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(confirmation),
  }, 15_000);
}

// Respons 401 atau 403 saat retry tidak memastikan transaksi pertama gagal.
// Perlakukan hasil sebagai belum pasti sampai server memberi penolakan yang tegas.
export function isUncertainMutationError(error: unknown): boolean {
  if (!error) return false;
  if (!(error instanceof InventoryRequestError)) return true;
  return ![400, 404, 409, 413, 415].includes(error.status);
}
