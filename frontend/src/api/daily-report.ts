import { apiRequest } from "./inventory.ts";

export type DailyReportStatus = "draft" | "incomplete" | "locked";
export type DailyReportCutoff = "15:00" | "15:30" | "16:00";

export const DAILY_REPORT_CUTOFF_OPTIONS: { id: DailyReportCutoff; label: string }[] = [
  { id: "15:00", label: "15.00 WIB" },
  { id: "15:30", label: "15.30 WIB" },
  { id: "16:00", label: "16.00 WIB" },
];

export interface DailyReportLine {
  name: string;
  qty: number;
  unit: number | null;
  subtotal: number | null;
  incomplete: boolean;
}

export interface DailyReportStoreGroup {
  store_id: number;
  name: string;
  pcs: number;
  total: number;
  incomplete: number;
  lines: DailyReportLine[];
}

export interface DailyReportTotals {
  own_pcs: number;
  synergy_pcs: number;
  total_pcs: number;
  obligation: number;
  incomplete_lines: number;
}

export interface DailyReportBlockItem {
  order_id: number;
  store_name: string;
  item_name: string;
  qty: number;
}

export interface DailyReportDrift {
  kind: string;
  order_id: number;
  source: string;
  item_name: string;
  detail: string;
}

export interface DailyReportCashLine {
  label: string;
  amount: number;
}

export interface DailyReportCash {
  date: string;
  in: DailyReportCashLine[];
  out: DailyReportCashLine[];
  total_in: number;
  total_out: number;
  difference: number;
  entry_count: number;
  fingerprint: string;
}

export interface DailyReportLockedInfo {
  finalized_at: number;
  include_cash: boolean;
  cash_changed: boolean;
  live_cash?: DailyReportCash;
}

export interface DailyReportDraft {
  review_fingerprint?: string;
  date: string;
  heading: string;
  cutoff: DailyReportCutoff;
  window_start: number;
  window_end: number;
  server_now: number;
  period_closed: boolean;
  status: DailyReportStatus;
  own_new_pcs: number;
  own_correction_pcs: number;
  stores: DailyReportStoreGroup[];
  corrections: DailyReportStoreGroup[];
  totals: DailyReportTotals;
  blocking: DailyReportBlockItem[];
  drift: DailyReportDrift[];
  pending_earlier: string[];
  cash: DailyReportCash | null;
  can_lock: boolean;
  lock_blocked_reason?: string;
  include_cash: boolean;
  message_text: string;
  locked?: DailyReportLockedInfo;
  // Hari libur tidak dikunci sendiri; isinya masuk ke rekap hari buka berikutnya.
  closed_day?: boolean;
  can_change_closed?: boolean;
  merged_dates?: string[];
}

export interface WhatsAppSettings {
  phone: string;
  configured: boolean;
}

export const dailyReportKey = ["daily-report"] as const;
export const whatsappSettingsKey = ["settings", "whatsapp"] as const;

export function fetchDailyReport(
  date: string,
  includeCash: boolean,
  cutoff: DailyReportCutoff = "16:00",
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    date,
    include_cash: includeCash ? "1" : "0",
    cutoff,
  });
  return apiRequest<DailyReportDraft>(`/api/daily-report?${params}`, { signal }, 15_000);
}

export function lockDailyReport({ date, include_cash, cutoff, review_fingerprint }: DailyReportDraft) {
  return apiRequest<DailyReportDraft>("/api/daily-report/lock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date, include_cash, cutoff, review_fingerprint }),
  }, 15_000);
}

export function setDailyReportClosedDay(date: string, closed: boolean) {
  return apiRequest<DailyReportDraft>("/api/daily-report/closed-day", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date, closed }),
  }, 15_000);
}

export function reconcileDailyReport(orderId: number, note: string) {
  return apiRequest<{ changed: number }>("/api/daily-report/reconcile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ order_id: orderId, note, confirm: true }),
  }, 15_000);
}

export function fetchWhatsAppSettings(signal?: AbortSignal) {
  return apiRequest<WhatsAppSettings>("/api/settings/whatsapp", { signal }, 15_000);
}

export function saveWhatsAppPhone(phone: string) {
  return apiRequest<WhatsAppSettings>("/api/settings/whatsapp", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone }),
  }, 15_000);
}
