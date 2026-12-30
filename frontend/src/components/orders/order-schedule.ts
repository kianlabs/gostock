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

// Samakan pengelompokan dengan orderGroupKeySQL di order_read.go.
export function orderGroupKey(order: Pick<Order, "status" | "fulfillment_at" | "keep_until" | "handed_over_at">, now: number): string {
  const active = order.status === "keep" || order.status === "prepared";
  if (active && order.fulfillment_at > 0 && order.fulfillment_at < now) return "overdue";
  if (active && order.keep_until > 0 && order.keep_until <= now) return "overdue";
  if (order.status === "completed" && order.handed_over_at) return `date:${wibDateValue(order.handed_over_at)}`;
  if (!order.fulfillment_at) return "unscheduled";
  return `date:${wibDateValue(order.fulfillment_at)}`;
}

// Kelompokkan pesanan di dalam tiap hari ke setiap nama toko terkait
// (Stok sendiri dan/atau tiap toko Sinergi). Pesanan campuran muncul pada
// masing-masing tokonya dengan jumlah pcs khusus toko tersebut (bila tersedia
// pada payload daftar) sementara ringkasan harian tetap memakai total asli tanpa double counting.
export function orderStoreGroups(
  order: Pick<Order, "quantity" | "synergy_quantity" | "store_names">,
): { key: string; label: string; rank: number; quantity?: number }[] {
  const own = Math.max(0, order.quantity - order.synergy_quantity);
  const rawStores = order.store_names ?? [];
  const uniqueStores: { key: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const name of rawStores) {
    const key = `store:${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueStores.push({ key, label: name });
  }
  const groups: { key: string; label: string; rank: number; quantity?: number }[] = [];
  if (own > 0 || uniqueStores.length === 0) {
    groups.push({ key: "own", label: "Stok sendiri", rank: 0, quantity: own });
  }
  for (const store of uniqueStores) {
    groups.push({
      key: store.key,
      label: store.label,
      rank: 1,
      quantity: uniqueStores.length === 1 ? order.synergy_quantity : undefined,
    });
  }
  return groups;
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
