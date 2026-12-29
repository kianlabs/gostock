const MOBILE_RE = /^628[0-9]{8,12}$/;

// Batas konservatif URL wa.me untuk Safari iOS & browser seluler agar teks tidak terpotong diam-diam.
export const MAX_WA_URL_LENGTH = 3500;

export function todayWibDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
}

// Geser tanggal YYYY-MM-DD dengan aman tanpa terpengaruh timezone lokal perangkat.
export function shiftWibDate(date: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return todayWibDate();
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays);
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatWibDateTime(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  const parts = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("hour")}.${get("minute")}`;
}

// "2026-12-27" -> "Minggu, 27 Desember 2026".
export function formatWibDate(date: string): string {
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "long", year: "numeric",
  }).format(new Date(`${date}T12:00:00+07:00`));
}

export function formatWibWindow(startSec: number, endSec: number): string {
  return `${formatWibDateTime(startSec)} – sebelum ${formatWibDateTime(endSec)} WIB`;
}

export function formatThousandsExact(value: number): string {
  const neg = value < 0;
  const abs = Math.abs(value);
  const whole = Math.trunc(abs / 1000);
  const rem = abs % 1000;
  let out = String(whole);
  if (rem !== 0) {
    out += `,${String(rem).padStart(3, "0").replace(/0+$/, "")}`;
  }
  return neg ? `-${out}` : out;
}

export function formatSignedRupiah(value: number): string {
  const abs = Math.abs(value);
  const formatted = new Intl.NumberFormat("id-ID").format(abs);
  return value < 0 ? `-Rp${formatted}` : `Rp${formatted}`;
}

// Mengikuti NormalizePhone di backend Go: hanya nomor seluler Indonesia -> 628xxxxxxxx.
export function normalizeIndonesianMobile(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch >= "0" && ch <= "9") continue;
    if ((ch === "+" && i === 0) || ch === " " || ch === "-" || ch === "(" || ch === ")" || ch === ".") continue;
    return undefined;
  }
  let digits = trimmed.replace(/[^0-9]/g, "");
  if (digits.startsWith("62")) {
    // sudah internasional
  } else if (digits.startsWith("0")) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith("8")) {
    digits = `62${digits}`;
  }
  return MOBILE_RE.test(digits) ? digits : undefined;
}

export function formatPhoneDisplay(normalized: string): string {
  if (!normalized) return "";
  if (!normalized.startsWith("62")) return normalized;
  const rest = normalized.slice(2);
  const groups = rest.match(/.{1,4}/g) ?? [rest];
  return `+62 ${groups.join("-")}`;
}

export interface WhatsAppLinkPlan {
  phone: string;
  url: string;
  chatOnlyUrl: string;
  tooLongForUrl: boolean;
}

export function buildWhatsAppClickToChat(phone: string, text: string): WhatsAppLinkPlan | undefined {
  const normalized = normalizeIndonesianMobile(phone);
  if (!normalized) return undefined;
  const chatOnlyUrl = `https://wa.me/${normalized}`;
  const encoded = encodeURIComponent(text);
  const url = `${chatOnlyUrl}?text=${encoded}`;
  return {
    phone: normalized,
    url,
    chatOnlyUrl,
    tooLongForUrl: url.length > MAX_WA_URL_LENGTH,
  };
}

export async function copyReportText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Lanjut ke fallback textarea untuk WebKit / konteks non-HTTPS.
    }
  }
  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-9999px";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, text.length);
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(area);
  }
}
