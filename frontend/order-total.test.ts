import assert from "node:assert/strict";
import test from "node:test";
import type { OrderDetail, OrderItem, SynergyItem } from "./src/api/orders.ts";
import { buildOrderTotalText, canSendOrderTotal, orderTotalLink } from "./src/components/orders/order-total.ts";

const item = (model_name: string, motif_name: string, size: string, quantity: number, unit_price: number) =>
  ({ model_name, motif_name, size, quantity, unit_price }) as OrderItem;
const synergy = (item_name: string, quantity: number, share_price: number | undefined, fulfillment_status = "reserved") =>
  ({ store_name: "Toko Rahasia", item_name, quantity, share_price, deduction_per_pcs: 12_345, fulfillment_status }) as SynergyItem;

function order(patch: Partial<OrderDetail> = {}): OrderDetail {
  const base = {
    id: 12, customer_name: "Bu Ani", customer_phone: "6281234567890", status: "keep", payment_status: "unpaid",
    created_at: Date.parse("2026-12-28T10:00:00+07:00") / 1000, notes: "catatan internal",
    items: [
      item("Gamis Ayu", "Merah", "M", 5, 85_000), item("Tunik Sari", "Motif 1", "All size", 10, 60_000),
      item("Gamis Ayu", "Biru", "L", 7, 85_000),
    ],
    synergy_items: [synergy("Oneset Gita", 8, 100_000), synergy("Batal", 3, 50_000, "cancelled"), synergy("Retur", 2, 50_000, "returned")],
    quantity: 30, shipping_fee: 20_000, amount_paid: 0, amount_refunded: 0, compensation_amount: 0, has_unknown_price: false,
  };
  const merged = { ...base, subtotal: 2_420_000, ...patch } as OrderDetail;
  merged.total_amount = merged.subtotal + merged.shipping_fee;
  merged.outstanding_amount = patch.outstanding_amount
    ?? merged.total_amount - merged.amount_paid + merged.amount_refunded - (merged.compensation_amount ?? 0);
  return merged;
}

test("totalan menjumlah pcs per model dengan gaya penulisan Rekap Harian", () => {
  assert.equal(buildOrderTotalText(order()), `*SENIN, 28 DESEMBER 2026*

Gamis Ayu 12x85=1020
Tunik Sari 10x60=600
Oneset Gita 8x100=800

━━━━━━━━━━━━━━
*TOTAL PESANAN*
Total barang: 30 pcs
Subtotal: 2.420.000
Ongkir: 20.000
*Total: 2.440.000*

Terima kasih.`);
});

test("model yang sama dengan harga berbeda dirinci per harga", () => {
  const text = buildOrderTotalText(order({
    items: [item("Gamis Ayu", "Merah", "M", 2, 85_000), item("Gamis Ayu", "Merah", "XL", 1, 95_500)],
    synergy_items: [], quantity: 3, subtotal: 265_500, shipping_fee: 0,
  }));
  assert.match(text!, /\n\nGamis Ayu 2x85=170\nGamis Ayu 95,5\n\n/);
  assert.doesNotMatch(text!, /Ongkir|Subtotal/);
});

test("data internal tidak pernah ikut terkirim ke pelanggan", () => {
  assert.doesNotMatch(buildOrderTotalText(order())!, /Bu Ani|#012|Rahasia|12[.,]345|catatan internal|Batal|Retur|Sinergi/i);
});

test("pembayaran, sisa, potongan, dan lunas mengikuti angka server", () => {
  assert.match(buildOrderTotalText(order({ amount_paid: 1_000_000, amount_refunded: 100_000, compensation_amount: 40_000 }))!,
    /\*Total: 2\.440\.000\*\nPotongan: 40\.000\nSudah dibayar: 900\.000\n\*Sisa pembayaran: 1\.500\.000\*\n/);
  assert.match(buildOrderTotalText(order({ amount_paid: 2_440_000, payment_status: "paid" }))!,
    /Sudah dibayar: 2\.440\.000\n\*LUNAS\*\n/);
});

test("totalan ditahan jika harga belum lengkap atau rincian tidak cocok dengan server", () => {
  assert.equal(buildOrderTotalText(order({ has_unknown_price: true })), undefined);
  assert.equal(buildOrderTotalText(order({ subtotal: 2_420_001 })), undefined);
  assert.equal(buildOrderTotalText(order({ quantity: 29 })), undefined);
});

test("totalan hanya untuk pesanan yang masih ditagih atau lunas", () => {
  assert.equal(canSendOrderTotal(order()), true);
  assert.equal(canSendOrderTotal(order({ status: "completed", payment_status: "paid" })), true);
  assert.equal(canSendOrderTotal(order({ status: "cancelled" })), false);
  assert.equal(canSendOrderTotal(order({ status: "completed", payment_status: "refunded" })), false);
  assert.equal(canSendOrderTotal(order({ quantity: 0 })), false);
});

test("tautan membuka chat pelanggan, atau pilihan kontak jika nomor kosong", () => {
  const text = "*TOTAL: Rp1.000*\nA & B";
  assert.deepEqual(orderTotalLink("6281234567890", text),
    { url: `https://wa.me/6281234567890?text=${encodeURIComponent(text)}`, chatUrl: "https://wa.me/6281234567890", tooLong: false });
  assert.equal(orderTotalLink("", text).url, `https://wa.me/?text=${encodeURIComponent(text)}`);
  assert.equal(orderTotalLink("6281234567890", "a".repeat(4000)).tooLong, true);
});

test("batas tautan WhatsApp dihitung setelah encoding dengan atau tanpa nomor", () => {
  for (const phone of ["", "6281234567890"]) {
    const prefix = orderTotalLink(phone, "A & B").url;
    const exact = "A & B" + "x".repeat(3500 - prefix.length);
    assert.equal(orderTotalLink(phone, exact.slice(0, -1)).tooLong, false);
    assert.equal(orderTotalLink(phone, exact).tooLong, false);
    assert.equal(orderTotalLink(phone, exact + "x").tooLong, true);
  }
});
