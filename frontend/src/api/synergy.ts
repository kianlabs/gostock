import { apiRequest, generateRequestKey } from "./inventory.ts";
import type { PaymentEntryInput } from "./payments.ts";

export interface PartnerStore {
  id: number;
  name: string;
  archived: boolean;
  active_items: number;
  eligible_items: number;
  eligible_due: number;
  eligible_overflow?: boolean;
  credit_balance: number;
  credit_overflow?: boolean;
  created_at: number;
  updated_at: number;
}

export interface SynergyItem {
  id: number;
  order_id: number;
  store_id: number;
  store_name: string;
  item_name: string;
  variant_label?: string;
  quantity: number;
  share_price?: number;
  deduction_per_pcs?: number;
  fulfillment_status: "keep" | "reserved" | "picked_up" | "delivered" | "cancelled" | "return_pending" | "returned";
  physical_status: "at_store" | "set_aside" | "picked_up" | "with_customer" | "awaiting_return_pickup" | "picked_up_for_return" | "returned_to_store";
  payment_status: "paid" | "unpaid" | "refunded";
  settlement_status: "unsettled" | "settled" | "credit" | "cash_refunded";
  share_total?: number;
  deduction_total?: number;
  settlement_due?: number;
  customer_name?: string;
  order_status?: string;
  keep_until?: number;
  keep_extended?: boolean;
  order_total_amount?: number;
  order_net_paid?: number;
  cancel_refund_required?: number;
  created_at: number;
  updated_at: number;
}

export interface SynergyInput {
  store_id: number;
  item_name: string;
  variant_label?: string;
  quantity: number;
  share_price?: number;
  deduction_per_pcs?: number;
}

export interface SettlementPreview {
  store_id: number;
  store_name: string;
  items: SynergyItem[];
  gross_share: number;
  total_deduction: number;
  total_due: number;
  credit_balance: number;
  credit_applied: number;
  cash_due: number;
}

export interface Settlement {
  id: number;
  store_id: number;
  store_name: string;
  gross_share: number;
  total_deduction: number;
  total_due: number;
  credit_applied: number;
  cash_paid: number;
  note?: string;
  created_at: number;
  items?: { id: number; synergy_item_id: number; item_name: string; quantity: number; share_total: number; deduction_total: number; due_amount: number }[];
  payments?: { id: number; account_id: number; account_label: string; method: string; amount: number }[];
}

export type SynergyView = "active" | "pickup" | "pending" | "returns" | "history" | "all";

export const synergyKey = ["synergy"] as const;
export const partnerStoresKey = ["partner-stores"] as const;

export const fulfillmentLabels: Record<SynergyItem["fulfillment_status"], string> = {
  keep: "Keep, siap diambil",
  reserved: "Disisihkan toko",
  picked_up: "Sudah diambil",
  delivered: "Diserahkan",
  cancelled: "Batal",
  return_pending: "Retur diajukan",
  returned: "Retur selesai",
};
export const physicalLabels: Record<SynergyItem["physical_status"], string> = {
  at_store: "Di toko asal",
  set_aside: "Disisihkan di toko",
  picked_up: "Di tangan kami",
  with_customer: "Di pelanggan",
  awaiting_return_pickup: "Tetap diambil untuk dikembalikan",
  picked_up_for_return: "Diambil, siap dikembalikan",
  returned_to_store: "Sudah kembali ke toko",
};
export const settlementLabels: Record<SynergyItem["settlement_status"], string> = {
  unsettled: "Belum disetor",
  settled: "Sudah disetor",
  credit: "Jadi kredit toko",
  cash_refunded: "Uang toko kembali",
};

export function fetchPartnerStores(includeArchived = false, signal?: AbortSignal) {
  return apiRequest<{ stores: PartnerStore[] }>(
    `/api/synergy/stores${includeArchived ? "?archived=1" : ""}`, { signal }, 15_000);
}

export function createPartnerStore(name: string, key = generateRequestKey()) {
  return apiRequest<PartnerStore>("/api/synergy/stores", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ name }),
  });
}

export function updatePartnerStore(id: number, input: { name?: string; archived?: boolean }) {
  return apiRequest<PartnerStore>(`/api/synergy/stores/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export interface SynergyItemPage {
  items: SynergyItem[];
  next_cursor?: string;
  total: number;
}

export function fetchSynergyItems(view: SynergyView, storeId = 0, signal?: AbortSignal, cursor = "") {
  const params = new URLSearchParams({ view, limit: "100" });
  if (storeId) params.set("store_id", String(storeId));
  if (cursor) params.set("cursor", cursor);
  return apiRequest<SynergyItemPage>(`/api/synergy/items?${params}`, { signal }, 15_000);
}

export interface SynergyItemAction {
  action: "set_price" | "set_deduction" | "reserve" | "pickup" | "deliver" | "cancel"
    | "return_pickup" | "return_to_store" | "return_request" | "return_confirm";
  share_price?: number;
  deduction_per_pcs?: number;
  clear_deduction?: boolean;
  // Nilai saat panel dibuka; server menolak bila sudah diubah perangkat lain.
  expected?: { share_price?: number; deduction_per_pcs?: number };
  reason?: string;
  return_method?: "cash" | "credit";
  payments?: PaymentEntryInput[];
  store_payments?: PaymentEntryInput[];
}

// Kunci dibuat sekali per aksi agar retry tidak mencatat dua kali.
export function synergyItemAction(itemId: number, action: SynergyItemAction, key = generateRequestKey()) {
  return apiRequest<{ id: number }>(`/api/synergy/items/${itemId}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(action),
  });
}

export function bulkDeduction(
  itemIds: number[], deductionPerPcs: number, expectedDeductions: (number | null)[], key = generateRequestKey(),
) {
  return apiRequest<{ id: number }>("/api/synergy/items/bulk-deduction", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ item_ids: itemIds, deduction_per_pcs: deductionPerPcs, expected_deductions: expectedDeductions }),
  });
}

export function fetchSettlementPreview(storeId: number, signal?: AbortSignal) {
  return apiRequest<SettlementPreview>(`/api/synergy/stores/${storeId}/settlement-preview`, { signal }, 15_000);
}

export interface SettlementPage {
  settlements: Settlement[];
  next_cursor?: string;
  total: number;
}

export function fetchSettlements(storeId: number, signal?: AbortSignal, cursor = "") {
  const params = new URLSearchParams({ limit: "50" });
  if (cursor) params.set("cursor", cursor);
  return apiRequest<SettlementPage>(`/api/synergy/stores/${storeId}/settlements?${params}`, { signal }, 15_000);
}

export function createSettlement(storeId: number, expectedTotalDue: number, payments: PaymentEntryInput[], note = "", key = generateRequestKey()) {
  return apiRequest<Settlement>("/api/synergy/settlements", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ store_id: storeId, expected_total_due: expectedTotalDue, payments, note }),
  });
}

// Total tagihan pelanggan memakai share; setoran toko memakai
// (share - potongan) x pcs. Harga kosong membuat total belum final.
export function synergyTotals(items: SynergyInput[]) {
  let subtotal = 0;
  let settlementDue = 0;
  let unknownPrice = false;
  let unknownDeduction = false;
  for (const item of items) {
    if (item.share_price === undefined) unknownPrice = true;
    else subtotal += item.share_price * item.quantity;
    if (item.share_price === undefined || item.deduction_per_pcs === undefined) unknownDeduction = true;
    else settlementDue += (item.share_price - item.deduction_per_pcs) * item.quantity;
  }
  return { subtotal, settlementDue, unknownPrice, unknownDeduction };
}
