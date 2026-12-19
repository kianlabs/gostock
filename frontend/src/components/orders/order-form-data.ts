import type { Customer } from "@/api/customers";
import type { Delivery, OrderInput, OrderSelection, Payment } from "@/api/orders";

export interface OrderFormDraft {
  customer?: Customer;
  channel: Delivery;
  address: string;
  fee: string;
  note: string;
  owner: "Kyan" | "Mama";
  method: Payment;
  paid: boolean;
  keep: string;
  fulfillment: string;
}

export const maxOrderTotal = 9_007_199_254_740_991;
export const maxShippingFee = 2_000_000_000;

export const initialOrderForm: OrderFormDraft = {
  channel: "btc", address: "", fee: "", note: "", owner: "Mama", method: "transfer", paid: false, keep: "", fulfillment: "",
};

export function parseShippingFee(raw: string): number | undefined {
  const clean = raw.trim();
  if (clean === "") return 0;
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(clean)) return undefined;
  const amount = Number(clean.replaceAll(".", ""));
  return Number.isSafeInteger(amount) && amount >= 0 && amount <= maxShippingFee ? amount : undefined;
}

export function wibTimestamp(value: string): number | undefined | null {
  const clean = value.trim();
  if (!clean) return undefined;
  const parsed = Date.parse(clean + "+07:00");
  if (!Number.isFinite(parsed)) return null;
  return Math.floor(parsed / 1000);
}

export function orderFormError(draft: OrderFormDraft, nowUnix?: number): string | undefined {
  if (!draft.customer) return "Pilih pelanggan terlebih dahulu.";
  if (draft.channel !== "btc" && !draft.address.trim()) return "Alamat penerimaan wajib diisi.";
  if (draft.channel !== "btc") {
    const fee = parseShippingFee(draft.fee);
    if (fee === undefined) return "Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000.";
  }
  const keep = wibTimestamp(draft.keep);
  if (keep === null) return "Format batas Keep tidak valid.";
  const now = nowUnix ?? Math.floor(Date.now() / 1000);
  if (keep !== undefined && (keep <= now || keep > now + 24 * 3600)) {
    return "Batas Keep harus dalam 24 jam ke depan.";
  }
  const fulfillment = wibTimestamp(draft.fulfillment);
  if (fulfillment === null) return "Format jadwal penerimaan tidak valid.";
  if (fulfillment !== undefined && (fulfillment < now - 60 || fulfillment > now + 366 * 86400)) {
    return "Jadwal penerimaan maksimal 1 tahun ke depan.";
  }
  return undefined;
}

export function buildOrderInput(draft: OrderFormDraft, items: OrderSelection[], nowUnix?: number): OrderInput | undefined {
  if (orderFormError(draft, nowUnix)) return undefined;
  const fee = draft.channel === "btc" ? 0 : (parseShippingFee(draft.fee) ?? 0);
  const keep = wibTimestamp(draft.keep);
  const fulfillment = wibTimestamp(draft.fulfillment);
  if (!draft.customer || keep === null || fulfillment === null) return undefined;
  return {
    customer_id: draft.customer.id,
    channel: draft.channel,
    delivery_address: draft.address,
    shipping_fee: fee,
    notes: draft.note,
    owner: draft.owner,
    payment_method: draft.method,
    payment_status: draft.paid ? "paid" : "unpaid",
    keep_until: keep,
    fulfillment_at: fulfillment,
    items,
  };
}
