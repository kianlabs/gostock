import { MessageCircle, Plus } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { deliveries, fetchOrder, orderDate, orderNumber, ordersKey, payments, statuses, type OrderAction, type OrderDetail, type Payment } from "@/api/orders";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, Feedback, Field, fieldClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { OrderThumbnail } from "./orders-screen";
import { useOrderWrite } from "./use-order-write";
import { useOrderTime } from "./use-order-time";

const eventLabels: Record<string, string> = {
  created: "Pesanan dicatat", paid: "Lunas saat dicatat", pay: "Pembayaran dicatat", prepare: "Barang siap",
  complete: "Barang diserahkan", cancel: "Keep dibatalkan", refund: "Pengembalian dana dikonfirmasi", add_items: "Barang ditambahkan",
};

export function OrderDetailScreen({ id }: { id: number }) {
  const order = useQuery({ queryKey: [...ordersKey, id], queryFn: ({ signal }) => fetchOrder(id, signal) });
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title={`Pesanan ${orderNumber(id)}`} back="#/pesanan"
      subtitle={order.data ? orderDate.format(order.data.created_at * 1000) + " WIB" : undefined}
      action={order.data && <span className="text-xs text-keep">{statuses[order.data.status]}</span>} />
    {order.isPending ? <CatalogState status={{ kind: "loading" }} /> : order.isError ? <CatalogState status={{
      kind: "error", message: order.error.message, onRetry: () => { void order.refetch(); },
    }} /> : <OrderRecord order={order.data} />}
  </AppLayout>;
}

function OrderRecord({ order }: { order: OrderDetail }) {
  const [action, choose] = useState<OrderAction["action"]>();
  const active = order.status === "keep" || order.status === "prepared";
  const now = useOrderTime(order.server_now);
  const expired = active && order.keep_until <= now;
  return <div className="grid gap-4">
    <div className={`grid gap-1 text-sm ${panelClass}`}>
      <div className="flex justify-between gap-2"><span>Pembayaran</span><strong className={order.payment_status === "paid" ? "text-ready" : "text-keep"}>
        {payments[order.payment_status]} · {order.payment_method === "cash" ? "Cash" : "Transfer"}</strong></div>
      {active && <div className="flex flex-wrap justify-between gap-2"><span>Batas Keep</span><span className={expired ? "text-destructive" : "text-muted-foreground"}>{orderDate.format(order.keep_until * 1000)} WIB</span></div>}
      {expired && <p className="text-destructive">Keep jatuh tempo. Stok masih direservasi.</p>}
    </div>
    <div className="flex items-center justify-between gap-2">
      <a href={`#/pelanggan/${order.customer_id}`} className="app-control flex min-h-11 min-w-0 flex-col justify-center rounded-search focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring wrap-anywhere">
        <p className="font-semibold">{order.customer_name}</p><p className="text-sm text-muted-foreground">+{order.customer_phone}</p>
      </a>
      <Button variant="secondary" className={actionClass} nativeButton={false} render={<a href={`https://wa.me/${order.customer_phone}`} target="_blank" rel="noopener noreferrer" />}>
        <MessageCircle aria-hidden="true" /> Chat WA
      </Button>
    </div>
    <section>
      <header className="mb-2 flex items-center justify-between gap-2"><h2 className="font-semibold">Barang ({order.quantity} pcs)</h2>
        {active && <Button variant="ghost" className={actionClass} nativeButton={false} render={<a href={`#/pesanan/${order.id}/tambah`} />}><Plus aria-hidden="true" /> Tambah barang</Button>}
      </header>
      <ul className="divide-y divide-border rounded-motif bg-card px-3">
        {order.items.map((item) => <li className="flex items-center gap-3 py-2" key={item.id}>
          <OrderThumbnail url={item.photo_url} />
          <div className="min-w-0 flex-1"><p className="font-semibold wrap-anywhere">{item.model_name} · {item.motif_name}</p>
            <p className="text-xs text-muted-foreground">{item.size} · {item.quantity} pcs × {formatRupiah(item.unit_price)}</p></div>
          <span className="text-sm">{formatRupiah(item.quantity * item.unit_price)}</span>
        </li>)}
      </ul>
    </section>
    <dl className={`grid gap-2 text-sm ${panelClass}`}>
      <Pair label="Penerimaan" value={deliveries[order.channel]} />
      <Pair label="Jadwal" value={orderDate.format(order.fulfillment_at * 1000) + " WIB"} />
      {order.delivery_address && <Pair label="Alamat" value={order.delivery_address} />}
      {order.notes && <Pair label="Catatan" value={order.notes} />}
      <Pair label="Dicatat untuk" value={order.owner} />
    </dl>
    <dl className={`grid gap-2 text-sm ${panelClass}`}>
      <Pair label="Subtotal" value={formatRupiah(order.subtotal)} />
      <Pair label="Ongkir" value={formatRupiah(order.shipping_fee)} />
      <div className="border-t pt-2 text-lg font-semibold"><Pair label="Total" value={formatRupiah(order.subtotal + order.shipping_fee)} /></div>
    </dl>
    <div className="grid gap-2">
      {order.status !== "cancelled" && order.payment_status === "unpaid" &&
        <Button className={actionClass} onClick={() => choose("pay")}>Tandai lunas</Button>}
      {order.status === "keep" && <Button variant="secondary" className={actionClass} onClick={() => choose("prepare")}>Tandai siap</Button>}
      {order.status === "prepared" && <Button variant="secondary" className={actionClass} onClick={() => choose("complete")}>Selesaikan serah terima</Button>}
      {active && <Button variant="ghost" className={`${actionClass} text-destructive`} onClick={() => choose("cancel")}>Batalkan keep</Button>}
    </div>
    <section><h2 className="mb-2 font-semibold">Aktivitas pesanan</h2>
      <ul className="divide-y divide-border rounded-motif bg-card px-3">{order.events.map((event, index) =>
        <li key={`${event.kind}/${event.created_at}/${index}`} className="py-2 text-sm">
          {eventLabels[event.kind] ?? event.kind}{event.detail && <span className="block whitespace-pre-wrap wrap-anywhere text-muted-foreground">{event.detail}</span>} <span className="block text-xs text-muted-foreground">{orderDate.format(event.created_at * 1000)} WIB</span>
        </li>)}</ul>
    </section>
    {action && <OrderActionSheet order={order} action={action} onSwitchAction={choose} onClose={() => choose(undefined)} />}
  </div>;
}

function Pair({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="text-right whitespace-pre-wrap wrap-anywhere">{value}</dd></div>;
}

function OrderActionSheet({ order, action, onSwitchAction, onClose }: {
  order: OrderDetail;
  action: OrderAction["action"];
  onSwitchAction: (next: OrderAction["action"]) => void;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<Payment>(order.payment_method);
  const [refunded, setRefunded] = useState(false);
  const [reason, setReason] = useState("");
  const successLabels: Record<OrderAction["action"], string> = {
    pay: "Pembayaran dicatat",
    prepare: "Barang ditandai siap",
    complete: "Serah terima selesai",
    cancel: "Keep dibatalkan",
    add_items: "Barang ditambahkan",
  };
  const mutation = useOrderWrite(() => {
    emitToast({ title: successLabels[action], detail: `Pesanan ${orderNumber(order.id)}` });
    onClose();
  });
  const needsRefund = action === "cancel" && order.payment_status === "paid";
  const titles: Record<OrderAction["action"], string> = {
    pay: "Tandai lunas", prepare: "Tandai barang siap", complete: "Konfirmasi serah terima",
    cancel: "Batalkan keep pesanan?", add_items: "Tambah barang",
  };
  return <InventorySheet title={titles[action]} dismissible={!mutation.busy && !mutation.retryOnly} onClose={onClose}>
    <div className="mt-3 grid gap-3">
      <p className="text-sm text-muted-foreground">{order.customer_name} · Pesanan {orderNumber(order.id)}</p>
      {action === "pay" && <Field label="Metode pembayaran"><select className={fieldClass} value={method} disabled={mutation.retryOnly}
        onChange={(e) => setMethod(e.currentTarget.value as Payment)}><option value="transfer">Transfer</option><option value="cash">Cash</option></select></Field>}
      {action === "cancel" && <>
        <p className="text-sm">Stok Keep yang belum diserahkan kembali menjadi Ready.</p>
        <Field label="Alasan pembatalan (opsional)"><textarea className={fieldClass} maxLength={300} rows={2}
          value={reason} disabled={mutation.retryOnly} onChange={(event) => setReason(event.currentTarget.value)} /></Field>
      </>}
      {action === "complete" && <>
        <p className="text-sm">{order.quantity} pcs akan dikurangi dari stok fisik dan Keep.</p>
        {order.payment_status === "unpaid" && (
          <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
            <p><strong>Pesanan ini belum lunas.</strong> Pastikan pembayaran diterima saat serah terima (tidak menerima utang).</p>
            <Button type="button" variant="outline" className={actionClass} onClick={() => onSwitchAction("pay")}>
              Tandai lunas dulu
            </Button>
          </div>
        )}
      </>}
      {needsRefund && <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-info" checked={refunded} disabled={mutation.retryOnly} onChange={(e) => setRefunded(e.currentTarget.checked)} />
        Dana pelanggan sudah dikembalikan
      </label>}
      <Feedback error={mutation.error} />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" className={actionClass} onClick={onClose} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
        <Button variant={action === "cancel" ? "destructive" : "default"} className={actionClass}
          disabled={mutation.busy || (needsRefund && !refunded && !mutation.retryOnly)}
          onClick={() => mutation.send(`/api/orders/${order.id}/actions`, { action, payment_method: method, refund_confirmed: refunded, reason })}>
          {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : action === "cancel" ? "Batalkan keep" : "Konfirmasi"}
        </Button>
      </div>
    </div>
  </InventorySheet>;
}
