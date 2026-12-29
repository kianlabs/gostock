import type { Customer } from "@/api/customers";
import type { Delivery, Order, OrderInput, OrderSelection, Payment } from "@/api/orders";
import { fulfillmentForDate } from "./order-schedule.ts";
import { paymentDraftError, toPaymentEntries, type PaymentEntryDraft } from "./payment-entry-data.ts";

export interface OrderFormDraft {
  customer?: Customer;
  channel: Delivery;
  address: string;
  fee: string;
  note: string;
  owner: "Kyan" | "Mama";
  method: Payment;
  paid: boolean;
  payments: PaymentEntryDraft[];
  fulfillment: string;
}

export const maxOrderTotal = 9_007_199_254_740_991;
export const maxShippingFee = 2_000_000_000;

export const initialOrderForm: OrderFormDraft = {
  channel: "btc", address: "", fee: "", note: "", owner: "Mama", method: "transfer", paid: false, payments: [{ account_id: 0, amount: "", reference: "" }], fulfillment: "",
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
  const seconds = Math.floor(parsed / 1000);
  return toWibInputValue(seconds) === clean ? seconds : null;
}

// Samakan tanggal kalender (YYYY-MM-DD) dengan jadwal pesanan reguler (23:59 WIB)
// agar tanggal hari ini tetap valid setelah pukul 15.00 WIB tanpa mengubah batas Keep.
export function fulfillmentDateTimestamp(date: string): number | undefined | null {
  const clean = date.trim();
  if (!clean) return undefined;
  return wibTimestamp(fulfillmentForDate(clean));
}

const wibCalendar = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" });

export function fulfillmentExpired(seconds: number, now: number): boolean {
  return wibCalendar.format(new Date(seconds * 1000)) < wibCalendar.format(new Date(now * 1000));
}

export function fulfillmentInRange(seconds: number, now: number) {
  const wibOffset = 7 * 3600;
  const deadline = new Date((now + wibOffset) * 1000);
  deadline.setUTCFullYear(deadline.getUTCFullYear() + 1);
  return seconds >= now - 60 && seconds <= deadline.getTime() / 1000 - wibOffset;
}

export function orderFormError(draft: OrderFormDraft, nowUnix?: number): string | undefined {
  if (!draft.customer) return "Pilih pelanggan terlebih dahulu.";
  if (draft.channel !== "btc" && !draft.address.trim()) return "Alamat penerimaan wajib diisi.";
  if (draft.channel !== "btc") {
    const fee = parseShippingFee(draft.fee);
    if (fee === undefined) return "Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000.";
  }
  const now = nowUnix ?? Math.floor(Date.now() / 1000);
  const fulfillment = wibTimestamp(draft.fulfillment);
  if (fulfillment === undefined) return "Pilih jadwal ambil atau kirim.";
  if (fulfillment === null) return "Format jadwal penerimaan tidak valid.";
  if (fulfillmentExpired(fulfillment, now)) return "Jadwal sudah kedaluwarsa. Pilih ulang tanggal.";
  if (!fulfillmentInRange(fulfillment, now)) {
    return "Pilih jadwal penerimaan antara sekarang dan satu tahun ke depan.";
  }
  return undefined;
}

export function buildOrderInput(draft: OrderFormDraft, items: OrderSelection[], nowUnix?: number): OrderInput | undefined {
  if (orderFormError(draft, nowUnix)) return undefined;
  const fee = draft.channel === "btc" ? 0 : (parseShippingFee(draft.fee) ?? 0);
  const fulfillment = wibTimestamp(draft.fulfillment);
  if (!draft.customer || fulfillment === null) return undefined;
  const total = items.reduce((sum, item) => sum + (item.expected_unit_price ?? 0) * item.quantity, 0) + fee;
  if (draft.paid && paymentDraftError(draft.payments, total)) return undefined;
  return {
    customer_id: draft.customer.id,
    channel: draft.channel,
    delivery_address: draft.channel === "btc" ? "" : draft.address,
    shipping_fee: fee,
    notes: draft.note,
    owner: draft.owner,
    payment_method: draft.method,
    payment_status: draft.paid ? "paid" : "unpaid",
    payments: draft.paid ? toPaymentEntries(draft.payments) : undefined,
    fulfillment_at: fulfillment,
    items,
  };
}

// Periksa jam saat submit karena hari bisa berganti setelah render.
export function freshOrderInput(draft: OrderFormDraft, items: OrderSelection[], nowUnix = Math.floor(Date.now() / 1000)) {
  return { at: nowUnix, input: buildOrderInput(draft, items, nowUnix) };
}

export function toWibInputValue(unixSeconds: number) {
  // WIB selalu UTC+7. Input datetime-local memerlukan ISO tanpa zona waktu.
  return new Date((unixSeconds + 7 * 3600) * 1000).toISOString().slice(0, 16);
}

type OrderInfo = Pick<Order, "channel" | "delivery_address" | "shipping_fee" | "notes" | "fulfillment_at" | "payment_status" | "amount_paid" | "amount_refunded">;

export function infoDraft(order: OrderInfo) {
  return {
    channel: order.channel, address: order.delivery_address, fee: String(order.shipping_fee),
    notes: order.notes, fulfillment: order.fulfillment_at > 0 ? toWibInputValue(order.fulfillment_at) : "",
  };
}

export function reviewedInfo(before: OrderInfo, latest: OrderInfo, draft: ReturnType<typeof infoDraft>) {
  const fresh = infoDraft(latest);
  const paid = latest.amount_paid - latest.amount_refunded > 0;
  // Kirim hanya edit yang disengaja agar perubahan admin lain tetap utuh.
  return {
    channel: draft.channel === before.channel || (paid && latest.shipping_fee > 0 && draft.channel === "btc") ? fresh.channel : draft.channel,
    address: draft.address === before.delivery_address ? fresh.address : draft.address,
    fee: paid || parseShippingFee(draft.fee) === before.shipping_fee ? fresh.fee : draft.fee,
    notes: draft.notes === before.notes ? fresh.notes : draft.notes,
    fulfillment: draft.fulfillment === (before.fulfillment_at > 0 ? toWibInputValue(before.fulfillment_at) : "") ? fresh.fulfillment : draft.fulfillment,
  };
}

export function scheduleChange(previous: number, input: string) {
  // Jadwal kosong pada pesanan lama tidak dihitung sebagai perubahan.
  if (previous <= 0 && input === "") return undefined;
  // Pertahankan detik dan lewati validasi jadwal lama saat mengedit kolom lain.
  return input === toWibInputValue(previous) ? undefined : wibTimestamp(input) ?? null;
}
