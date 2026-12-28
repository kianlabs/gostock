import { apiRequest, generateRequestKey } from "./inventory.ts";

export type FinanceCategory = "customer_payment" | "customer_refund" | "settlement" | "store_refund"
  | "mama_order_payment"
  | "salary" | "opp_plastic" | "tape" | "packing" | "other_operational" | "correction";

export const financeCategoryLabels: Record<FinanceCategory, string> = {
  customer_payment: "Pembayaran pelanggan",
  customer_refund: "Refund pelanggan",
  settlement: "Setoran toko Sinergi",
  store_refund: "Pengembalian uang toko",
  mama_order_payment: "Pembayaran pesanan Mamah",
  salary: "Ambil gaji",
  opp_plastic: "Plastik OPP",
  tape: "Lakban",
  packing: "Perlengkapan packing",
  other_operational: "Operasional lainnya",
  correction: "Koreksi catatan",
};

export interface FinanceEntry {
  id: number;
  direction: "in" | "out";
  category: FinanceCategory;
  amount: number;
  account_id: number;
  account_label: string;
  method: "cash" | "transfer" | "unknown";
  occurred_at: number;
  note?: string;
  source_kind: string;
  source_id: number;
  correction_of?: number;
  is_historical: boolean;
  is_corrected: boolean;
  created_at: number;
}

// key: tanggal WIB (YYYY-MM-DD) atau "historical" untuk waktu estimasi.
export interface FinanceDay {
  key: string;
  count: number;
  in: number;
  out: number;
}

export interface FinanceSummary {
  revision: number;
  total_in: number;
  total_out: number;
  difference: number;
  by_method: Record<string, { in: number; out: number }>;
  by_account: { account_id: number; account_label: string; method: string; in: number; out: number }[];
  days: FinanceDay[];
  entries: FinanceEntry[];
  next_cursor?: string;
  total_entries: number;
  period: string;
  from?: number;
  to?: number;
}

export const financeKey = ["finance"] as const;

export function todayWibDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
}

export function currentWibTime(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

// Default memakai waktu aktual WIB saat simpan (bukan 12.00 hardcoded).
// Bila admin mengubah tanggal/jam untuk transaksi lampau, konversi eksplisit ke WIB (+07:00).
export function resolveManualOccurredAt(
  date: string,
  time: string,
  useCurrentTime: boolean,
  now: Date = new Date(),
): number | undefined {
  if (useCurrentTime) return Math.floor(now.getTime() / 1000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return undefined;
  const ms = Date.parse(`${date}T${time}:00+07:00`);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.floor(ms / 1000);
}

export function fetchFinance(params: URLSearchParams, signal?: AbortSignal) {
  return apiRequest<FinanceSummary>(`/api/finance?${params}`, { signal }, 15_000);
}

export function createManualFinance(input: {
  category: string; amount: number; account_id: number; occurred_at: number; note: string;
}, key = generateRequestKey()) {
  return apiRequest<{ id: number }>("/api/finance/manual", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(input),
  });
}

export function correctFinanceEntry(id: number, reason: string, key = generateRequestKey()) {
  return apiRequest<{ id: number }>(`/api/finance/entries/${id}/correction`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ reason }),
  });
}
