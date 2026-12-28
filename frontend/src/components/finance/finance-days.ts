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
