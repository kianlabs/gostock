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

// Switching to "other date" must clear the previously chosen day; keeping it
// hidden would save a date the admin never confirmed on the picker.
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

// Keep this classification in sync with order_read.go's orderGroupKeySQL.
export function orderGroupKey(order: Order, now: number): string {
  if ((order.status === "keep" || order.status === "prepared") && order.fulfillment_at > 0 && order.fulfillment_at < now) return "overdue";
  if (!order.fulfillment_at) return "unscheduled";
  return `date:${wibDateValue(order.fulfillment_at)}`;
}

export function preparationGroupKey(order: Pick<Order, "fulfillment_at">): string {
  return order.fulfillment_at ? `date:${wibDateValue(order.fulfillment_at)}` : "unscheduled";
}
