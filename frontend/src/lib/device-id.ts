// Identitas instalasi persisten untuk langganan notifikasi dan pengecualian
// perangkat sumber (header X-Device-ID). Nilai ini bukan kredensial: server
// hanya memakainya untuk mencocokkan langganan perangkat ini sendiri.
export const DEVICE_ID_STORAGE_KEY = "gostock:device-id";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value) &&
    value.toLowerCase() !== "00000000-0000-0000-0000-000000000000";
}

export interface DeviceIdStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): DeviceIdStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function generateDeviceId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Cadangan dalam memori menjaga ID tetap sama selama sesi bila penyimpanan
// persisten tidak tersedia, agar retry mutasi tidak berganti perangkat.
let memoryDeviceId: string | undefined;

export function getDeviceId(
  storage: DeviceIdStorage | undefined = browserStorage(),
  generate: () => string = generateDeviceId,
): string {
  let stored: string | null | undefined;
  try {
    stored = storage?.getItem(DEVICE_ID_STORAGE_KEY);
    if (isValidDeviceId(stored)) {
      memoryDeviceId = stored.toLowerCase();
      return memoryDeviceId;
    }
  } catch {
    // Penyimpanan bisa ditolak browser; lanjut ke cadangan memori.
  }
  if (memoryDeviceId) {
    try {
      if (stored !== memoryDeviceId) storage?.setItem(DEVICE_ID_STORAGE_KEY, memoryDeviceId);
    } catch {
      // Cadangan memori tetap dipakai selama sesi ini.
    }
    return memoryDeviceId;
  }
  const created = generate().toLowerCase();
  memoryDeviceId = created;
  try {
    storage?.setItem(DEVICE_ID_STORAGE_KEY, created);
  } catch {
    // ID sesi tetap dipakai; kunjungan berikutnya membuat ID baru.
  }
  return created;
}
