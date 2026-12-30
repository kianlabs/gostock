import { getDeviceId } from "../lib/device-id.ts";
import type { PaymentEntryInput, PaymentRecord } from "./payments.ts";
import type { SynergyInput, SynergyItem } from "./synergy.ts";
export type { SynergyInput, SynergyItem };

export type { PaymentEntryInput, PaymentRecord };
import { apiRequest } from "./inventory.ts";

export type Delivery = "btc" | "courier" | "direct";
export type Payment = "cash" | "transfer" | "mixed";
export type OrderStatus = "keep" | "prepared" | "completed" | "cancelled";

export interface OrderSelection {
  variant_id: number;
  quantity: number;
  expected_size?: string;
  expected_unit_price?: number;
}
export interface OrderItem extends OrderSelection {
  id: number;
  model_name: string;
  motif_name: string;
  hide_motif_name?: boolean;
  size: string;
  // Penuh (sama dengan quantity) berarti barang ini sudah disiapkan.
  prepared_quantity: number;
  // Lebih baru dari created_at pesanan berarti barang tambahan (label Baru).
  created_at: number;
  unit_price: number;
  photo_url: string;
}
export interface OrderInput {
  confirmed_total?: number;
  customer_id: number;
  owner: "Kyan" | "Mama";
  channel: Delivery;
  delivery_address: string;
  shipping_fee: number;
  notes: string;
  payment_status: "paid" | "unpaid";
  payment_method: Payment;
  payments?: PaymentEntryInput[];
  keep_until?: number;
  fulfillment_at?: number;
  items: OrderSelection[];
  synergy_items?: SynergyInput[];
}
export interface Order extends Omit<OrderInput, "confirmed_total" | "items" | "synergy_items" | "payment_status" | "keep_until" | "fulfillment_at" | "payments"> {
  id: number;
  customer_name: string;
  customer_phone: string;
  status: OrderStatus;
  payment_status: "paid" | "unpaid" | "refunded";
  subtotal: number;
  total_amount: number;
  amount_paid: number;
  amount_refunded: number;
  outstanding_amount: number;
  compensation_amount?: number;
  refund_due?: number;
  quantity: number;
  synergy_quantity: number;
  store_names?: string[];
  has_unknown_price: boolean;
  prepared_quantity: number;
  photo_url: string;
  keep_until: number;
  keep_initial_until: number;
  keep_extended_at?: number;
  keep_extension_count: number;
  fulfillment_at: number;
  handed_over_at?: number;
  created_at: number;
  revision: number;
  updated_at: number;
}
export interface OrderDetail extends Order {
  items: OrderItem[];
  synergy_items: SynergyItem[];
  events: { kind: string; detail?: string; created_at: number }[];
  payments: PaymentRecord[];
  server_now?: number;
}
export interface OrderAction {
  action: "pay" | "prepare" | "complete" | "cancel" | "add_items" | "reduce_item" | "edit_info" | "set_item_prepared" | "extend_keep" | "refund" | "undo_handover";
  refund_confirmed?: boolean;
  reason?: string;
  paid_confirmed?: boolean;
  payments?: PaymentEntryInput[];
  refund_reason?: string;
  refund_kind?: "compensation" | "correction";
  payment_method?: Payment;
  items?: OrderSelection[];
  synergy_items?: SynergyInput[];
  item_id?: number;
  remove_quantity?: number;
  prepared?: boolean;
  channel?: Delivery;
  delivery_address?: string;
  shipping_fee?: number;
  notes?: string;
  fulfillment_at?: number;
  expected_revision: number;
  confirmed_total?: number;
}
export interface PreparationRow {
  revision: number;
  id: number;
  customer_name: string;
  channel: Delivery;
  status: OrderStatus;
  delivery_address: string;
  fulfillment_at: number;
  created_at: number;
  items: OrderItem[];
}

export interface OrderGroup {
  key: string;
  count: number;
  quantity: number;
}

export const ordersKey = ["orders"] as const;
export const deliveries: Record<Delivery, string> = { btc: "Ambil di toko BTC", courier: "Kirim ekspedisi", direct: "Diantar langsung" };
export const statuses: Record<OrderStatus, string> = { keep: "Keep aktif", prepared: "Siap diserahkan", completed: "Selesai", cancelled: "Dibatalkan" };
export const payments = { unpaid: "Belum lunas", paid: "Lunas", refunded: "Dikembalikan" };
export const paymentFilters = { ...payments, refund_due: "Perlu refund / pembatalan" };
export function isRefundOnly(order: Pick<Order, "status" | "quantity">): boolean {
  return (order.status === "keep" || order.status === "prepared") && order.quantity === 0;
}

export const paymentMethods: Record<Payment, string> = { cash: "Tunai", transfer: "Transfer", mixed: "Kombinasi" };
export const orderDate = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
export const orderNumber = (id: number) => `#${String(id).padStart(3, "0")}`;

export interface PreparationPage {
  orders: PreparationRow[];
  groups: OrderGroup[];
  next: string;
  total_orders: number;
  total_pcs: number;
  prepared_orders: number;
  prepared_pcs: number;
  server_now?: number;
}

export function fetchOrders(params: URLSearchParams, signal?: AbortSignal) {
  return apiRequest<{ orders: Order[]; groups: OrderGroup[]; next: string; server_now?: number; refresh_at?: number }>(`/api/orders?${params}`, { signal }, 15_000);
}
export function fetchOrder(id: number, signal?: AbortSignal) {
  return apiRequest<OrderDetail>(`/api/orders/${id}`, { signal }, 15_000);
}
export function fetchPreparation(channel: string, before: string, pending: boolean, signal?: AbortSignal) {
  const params = new URLSearchParams({ channel });
  if (before) params.set("before", before);
  if (pending) params.set("pending", "1");
  return apiRequest<PreparationPage>(`/api/orders/preparation?${params}`, { signal }, 15_000);
}
export async function orderWrite(path: string, body: OrderInput | OrderAction, key: string) {
  const receipt = await apiRequest<unknown>(path, {
    method: "POST",
    // ID perangkat yang sama pada retry agar perangkat sumber tetap
    // dikecualikan dari notifikasi peristiwanya sendiri.
    headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Device-ID": getDeviceId() },
    body: JSON.stringify(body),
  });
  if (!receipt || typeof receipt !== "object" || !("id" in receipt) ||
      typeof receipt.id !== "number" || !Number.isSafeInteger(receipt.id) || receipt.id <= 0 ||
      ("action" in body ? path !== `/api/orders/${receipt.id}/actions` : path !== "/api/orders")) {
    throw new Error("Hasil penyimpanan pesanan belum terkonfirmasi.");
  }
  return { id: receipt.id };
}

export function orderItemName(item: OrderItem) {
  return item.hide_motif_name ? item.model_name : `${item.model_name} · ${item.motif_name}`;
}

export function orderOwnerName(owner: Order["owner"]) {
  return owner === "Mama" ? "Mamah" : owner;
}
