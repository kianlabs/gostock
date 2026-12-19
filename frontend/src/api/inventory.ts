export class InventoryRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "InventoryRequestError";
  }
}

export async function inventoryRequest<T = void>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, signal: init?.signal ?? AbortSignal.timeout(90_000) });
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
  return response.json() as Promise<T>;
}
