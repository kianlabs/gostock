import type { FinanceEntry } from "../../api/finance";
import { addWibDays, wibDateValue } from "../orders/order-schedule.ts";

const dayMonth = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "Asia/Jakarta" });
const weekday = new Intl.DateTimeFormat("id-ID", { weekday: "short", timeZone: "Asia/Jakarta" });
const time = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Jakarta" });
const rupiah = new Intl.NumberFormat("id-ID");

// Samakan kunci hari dengan Summary.Days di internal/finance/finance.go.
export function entriesByDay(entries: FinanceEntry[]): Map<string, FinanceEntry[]> {
  const groups = new Map<string, FinanceEntry[]>();
  for (const entry of entries) {
    const key = entry.is_historical ? "historical" : wibDateValue(entry.occurred_at);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

export function financeDayLabel(key: string, today: string): { title: string; detail: string } {
  if (key === "historical") return { title: "Tanggal perkiraan", detail: "histori lama" };
  const noon = new Date(`${key}T12:00:00+07:00`);
  const year = key.slice(0, 4);
  const date = dayMonth.format(noon) + (year === today.slice(0, 4) ? "" : ` ${year}`);
  if (key === today) return { title: "Hari ini", detail: date };
  if (key === addWibDays(today, -1)) return { title: "Kemarin", detail: date };
  return { title: `${weekday.format(noon)}, ${date}`, detail: "" };
}

export function signedRupiah(amount: number): string {
  const sign = amount > 0 ? "+" : amount < 0 ? "-" : "";
  return `${sign}Rp${rupiah.format(Math.abs(amount))}`;
}

export function financeTime(seconds: number): string {
  return time.format(new Date(seconds * 1000));
}

export type FinancePeriod = "day" | "week" | "month" | "all";
type BoundedPeriod = Exclude<FinancePeriod, "all">;

const monthYear = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "Asia/Jakarta" });

// Samakan batas periode dengan periodRange di internal/finance/finance.go.
function periodStart(period: BoundedPeriod, date: string): string {
  if (period === "month") return `${date.slice(0, 7)}-01`;
  if (period === "day") return date;
  const weekdayIndex = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addWibDays(date, -((weekdayIndex + 6) % 7));
}

export function isCurrentPeriod(period: BoundedPeriod, date: string, today: string): boolean {
  return periodStart(period, date) >= periodStart(period, today);
}

export function shiftFinancePeriod(period: BoundedPeriod, date: string, direction: -1 | 1, today: string): string {
  const start = periodStart(period, date);
  // Lompat 32 hari dari awal bulan selalu jatuh di bulan berikutnya.
  const next = period === "month" ? periodStart("month", addWibDays(start, direction === 1 ? 32 : -1))
    : addWibDays(start, direction * (period === "week" ? 7 : 1));
  return next === periodStart(period, today) ? today : next;
}

export function financePeriodLabel(period: BoundedPeriod, date: string, today: string): string {
  if (period === "day") {
    const { title, detail } = financeDayLabel(date, today);
    return detail ? `${title}, ${detail}` : title;
  }
  const start = periodStart(period, date);
  const noon = (value: string) => new Date(`${value}T12:00:00+07:00`);
  if (period === "month") return monthYear.format(noon(start));
  const end = addWibDays(start, 6);
  const last = `${dayMonth.format(noon(end))} ${end.slice(0, 4)}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${Number(start.slice(8))}–${last}`;
  const startYear = start.slice(0, 4) === end.slice(0, 4) ? "" : ` ${start.slice(0, 4)}`;
  return `${dayMonth.format(noon(start))}${startYear} – ${last}`;
}
