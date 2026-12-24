import type { Order } from "../../api/orders";

const scheduleDate = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Jakarta" });

export function wibDateValue(unixSeconds = Math.floor(Date.now() / 1000)): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(unixSeconds * 1000));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function addWibDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days, 12)).toISOString().slice(0, 10);
}

export function fulfillmentForDate(date: string): string {
  return `${date}T23:59`;
}

// Kosongkan pilihan sebelumnya agar tanggal tersembunyi tidak ikut tersimpan.
export function chooseScheduleForDay(today: string, choice: "today" | "tomorrow" | "other" | "clear"): string {
  if (choice === "today") return fulfillmentForDate(today);
  if (choice === "tomorrow") return fulfillmentForDate(addWibDays(today, 1));
  return "";
}

export function chooseSchedule(nowUnix: number, choice: "today" | "tomorrow" | "other" | "clear"): string {
  return chooseScheduleForDay(wibDateValue(nowUnix), choice);
}

export function isOtherSchedule(fulfillment: string, nowUnix: number): boolean {
  if (!fulfillment) return false;
  const selected = fulfillment.slice(0, 10);
  const today = wibDateValue(nowUnix);
  return selected !== today && selected !== addWibDays(today, 1);
}

export function fulfillmentExpired(seconds: number, nowUnix: number): boolean {
  return wibDateValue(seconds) < wibDateValue(nowUnix);
}

export function fulfillmentLabel(seconds: number): string {
  if (seconds <= 0) return "Belum dijadwalkan";
  const local = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
  return `${local.format(new Date(seconds * 1000))} WIB`;
}

export function scheduleDateLabel(date: string): string {
  return scheduleDate.format(new Date(`${date}T12:00:00+07:00`));
}

// Samakan pengelompokan dengan orderGroupKeySQL di order_read.go (UX-07).
export function orderGroupKey(order: Pick<Order, "status" | "fulfillment_at">, now: number): string {
  if ((order.status === "keep" || order.status === "prepared") && order.fulfillment_at > 0 && order.fulfillment_at < now) return "overdue";
  if (!order.fulfillment_at) return "unscheduled";
  return `date:${wibDateValue(order.fulfillment_at)}`;
}

// Kelompokkan pesanan di dalam tiap hari berdasarkan nama toko (Stok sendiri,
// nama toko Sinergi tunggal, atau Campuran) tanpa menduplikasi pesanan.
export function orderStoreGroup(order: Pick<Order, "quantity" | "synergy_quantity" | "store_names">): { key: string; label: string; rank: number } {
  const own = Math.max(0, order.quantity - order.synergy_quantity);
  const stores = order.store_names ?? [];
  if (stores.length === 0) return { key: "own", label: "Stok sendiri", rank: 0 };
  if (own === 0 && stores.length === 1) return { key: `store:${stores[0].toLowerCase()}`, label: stores[0], rank: 1 };
  const parts = own > 0 ? ["Stok sendiri", ...stores] : stores;
  return { key: `mixed:${parts.map((part) => part.toLowerCase()).join("+")}`, label: `Campuran · ${parts.join(" + ")}`, rank: 2 };
}

export function preparationGroupKey(order: Pick<Order, "fulfillment_at">): string {
  return order.fulfillment_at ? `date:${wibDateValue(order.fulfillment_at)}` : "unscheduled";
}

// Samakan cutoff backend: sebelum 15.00 WIB hari itu, mulai 15.00 besok.
export function keepCutoff(nowUnix: number): number {
  const date = wibDateValue(nowUnix);
  const todayCutoff = Date.parse(`${date}T15:00:00+07:00`) / 1000;
  return nowUnix < todayCutoff ? todayCutoff : Date.parse(`${addWibDays(date, 1)}T15:00:00+07:00`) / 1000;
}

export function pendingDeadline(initialUnix: number): number {
  return Date.parse(`${addWibDays(wibDateValue(initialUnix), 1)}T15:00:00+07:00`) / 1000;
}
