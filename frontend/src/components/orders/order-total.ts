import type { OrderDetail } from "../../api/orders";
import { formatThousandsExact, formatWibDate, MAX_WA_URL_LENGTH } from "../../lib/daily-report.ts";
import { catalogNumber } from "../catalog/catalog-format.ts";
import { wibDateValue } from "./order-schedule.ts";

export function canSendOrderTotal(order: Pick<OrderDetail, "status" | "payment_status" | "quantity">): boolean {
  return order.status !== "cancelled" && order.payment_status !== "refunded" && order.quantity > 0;
}

// Gaya penulisan mengikuti BuildMessage Rekap Harian: baris barang dalam ribuan, total ditulis utuh.
// Teks ini untuk pelanggan: jangan sertakan toko Sinergi, potongan setoran, atau catatan internal.
// Kembalikan undefined jika harga belum lengkap atau rincian tidak sama dengan total server.
export function buildOrderTotalText(order: OrderDetail): string | undefined {
  if (order.has_unknown_price) return undefined;
  const lines = [
    ...order.items.map((item) => ({ name: item.model_name, quantity: item.quantity, price: item.unit_price })),
    ...order.synergy_items
      .filter((item) => item.fulfillment_status !== "cancelled" && item.fulfillment_status !== "returned")
      .map((item) => ({ name: item.item_name, quantity: item.quantity, price: item.share_price ?? 0 })),
  ];
  const models = new Map<string, Map<number, number>>();
  let quantity = 0;
  let subtotal = 0;
  for (const line of lines) {
    const prices = models.get(line.name) ?? new Map<number, number>();
    prices.set(line.price, (prices.get(line.price) ?? 0) + line.quantity);
    models.set(line.name, prices);
    quantity += line.quantity;
    subtotal += line.quantity * line.price;
  }
  if (quantity !== order.quantity || subtotal !== order.subtotal) return undefined;

  const items = [...models].flatMap(([name, prices]) => [...prices].map(([price, count]) => {
    const unit = formatThousandsExact(price);
    return count === 1 ? `${name} ${unit}` : `${name} ${count}x${unit}=${formatThousandsExact(count * price)}`;
  }));
  const netPaid = order.amount_paid - order.amount_refunded;
  const compensation = order.compensation_amount ?? 0;
  const summary = [
    "━━━━━━━━━━━━━━",
    "*TOTAL PESANAN*",
    `Total barang: ${quantity} pcs`,
    ...(order.shipping_fee > 0 ? [`Subtotal: ${catalogNumber.format(subtotal)}`, `Ongkir: ${catalogNumber.format(order.shipping_fee)}`] : []),
    `*Total: ${catalogNumber.format(order.total_amount)}*`,
    ...(compensation > 0 ? [`Potongan: ${catalogNumber.format(compensation)}`] : []),
    ...(netPaid > 0 ? [`Sudah dibayar: ${catalogNumber.format(netPaid)}`] : []),
    ...(order.payment_status === "paid" ? ["*LUNAS*"]
      : netPaid > 0 || compensation > 0 ? [`*Sisa pembayaran: ${catalogNumber.format(Math.max(0, order.outstanding_amount))}*`] : []),
  ];
  return [
    `*${formatWibDate(wibDateValue(order.created_at)).toUpperCase()}*`,
    items.join("\n"), summary.join("\n"), "Terima kasih.",
  ].join("\n\n");
}

export function orderTotalLink(phone: string, text: string) {
  const chatUrl = `https://wa.me/${phone}`;
  const url = `${chatUrl}?text=${encodeURIComponent(text)}`;
  return { url, chatUrl, tooLong: url.length > MAX_WA_URL_LENGTH };
}
