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

export const initialOrderForm: OrderFormDraft = {
  channel: "btc", address: "", fee: "", note: "", owner: "Mama", method: "transfer", paid: false, keep: "", fulfillment: "",
};

export function buildOrderInput(draft: OrderFormDraft, items: OrderSelection[]): OrderInput | undefined {
  const fee = draft.channel === "btc" ? 0 : Number(draft.fee);
  if (!draft.customer || !Number.isInteger(fee) || fee < 0 || fee > 2_000_000_000 ||
    (draft.channel !== "btc" && !draft.address.trim())) return;
  return {
    customer_id: draft.customer.id, channel: draft.channel, delivery_address: draft.address, shipping_fee: fee,
    notes: draft.note, owner: draft.owner, payment_method: draft.method, payment_status: draft.paid ? "paid" : "unpaid",
    keep_until: wibTimestamp(draft.keep), fulfillment_at: wibTimestamp(draft.fulfillment), items,
  };
}

function wibTimestamp(value: string) {
  return value ? Math.floor(Date.parse(value + "+07:00") / 1000) : undefined;
}
