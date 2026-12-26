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
  created_at: number;
}

export interface FinanceSummary {
  total_in: number;
  total_out: number;
  difference: number;
  by_method: Record<string, { in: number; out: number }>;
  by_account: { account_id: number; account_label: string; method: string; in: number; out: number }[];
  entries: FinanceEntry[];
  next_cursor?: string;
  total_entries: number;
  period: string;
  from?: number;
  to?: number;
}

export const financeKey = ["finance"] as const;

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
