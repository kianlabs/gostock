import { MessageCircle, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { deliveries, fetchOrder, orderDate, orderNumber, ordersKey, payments, statuses, type Delivery, type OrderAction, type OrderDetail, type OrderItem, type Payment } from "@/api/orders";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockQuantity } from "@/components/inventory/stock-controls";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, Feedback, Field, fieldClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { parseShippingFee, wibTimestamp } from "./order-form-data";
import { OrderThumbnail } from "./orders-screen";
import { useOrderWrite } from "./use-order-write";
import { useOrderTime } from "./use-order-time";

const eventLabels: Record<string, string> = {
  created: "Pesanan dicatat", paid: "Lunas saat dicatat", pay: "Pembayaran dicatat", prepare: "Barang siap",
  complete: "Barang diserahkan", cancel: "Keep dibatalkan", refund: "Pengembalian dana dikonfirmasi",
  add_items: "Barang ditambahkan", reduce_item: "Barang dikurangi", edit_info: "Informasi pesanan diperbarui",
};

const wibInputFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function toWibInputValue(unixSeconds: number) {
  return wibInputFormatter.format(unixSeconds * 1000).replace(" ", "T");
}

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
  const [reducing, setReducing] = useState<OrderItem>();
  const active = order.status === "keep" || order.status === "prepared";
  const unpaid = order.payment_status !== "paid";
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
        {order.items.map((item) => <li className="flex flex-wrap items-center gap-3 py-2" key={item.id}>
          <OrderThumbnail url={item.photo_url} />
          <div className="min-w-0 flex-1"><p className="font-semibold wrap-anywhere">{item.model_name} · {item.motif_name}</p>
            <p className="text-xs text-muted-foreground">{item.size} · {item.quantity} pcs × {formatRupiah(item.unit_price)}</p></div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-sm tabular-nums">{formatRupiah(item.quantity * item.unit_price)}</span>
            {active && (
              <Button type="button" variant="secondary" className="min-h-11 rounded-full px-3 text-xs"
                aria-label={`Kurangi ${item.motif_name} ukuran ${item.size}`}
                onClick={() => setReducing(item)}>
                Kurangi
              </Button>
            )}
          </div>
        </li>)}
      </ul>
      {active && !unpaid && (
        <p className="mt-2 text-xs text-muted-foreground">
          Pesanan lunas tidak mendukung pengurangan item sebagian. Batalkan pesanan dengan konfirmasi refund bila perlu.
        </p>
      )}
    </section>
    <section className={`grid gap-2 text-sm ${panelClass}`}>
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Informasi pengiriman</h2>
        {active && (
          <Button type="button" variant="ghost" className="min-h-11 rounded-full px-3 text-xs" onClick={() => choose("edit_info")}>
            <Pencil aria-hidden="true" className="size-3.5" /> Edit info
          </Button>
        )}
      </header>
      <dl className="grid gap-2">
        <Pair label="Penerimaan" value={deliveries[order.channel]} />
        <Pair label="Jadwal" value={orderDate.format(order.fulfillment_at * 1000) + " WIB"} />
        {order.delivery_address && <Pair label="Alamat" value={order.delivery_address} />}
        {order.notes && <Pair label="Catatan" value={order.notes} />}
        <Pair label="Dicatat untuk" value={order.owner} />
      </dl>
    </section>
    <dl className={`grid gap-2 text-sm ${panelClass}`}>
      <Pair label="Subtotal" value={formatRupiah(order.subtotal)} />
      <Pair label="Ongkir" value={formatRupiah(order.shipping_fee)} />
      <div className="border-t pt-2 text-lg font-semibold"><Pair label="Total" value={formatRupiah(order.subtotal + order.shipping_fee)} /></div>
    </dl>
    <div className="grid gap-2">
      {order.status !== "cancelled" && unpaid &&
        <Button className={actionClass} onClick={() => choose("pay")}>Tandai lunas</Button>}
      {order.status === "keep" && <Button variant="secondary" className={actionClass} onClick={() => choose("prepare")}>Tandai siap</Button>}
      {order.status === "prepared" && (
        unpaid ? (
          <p role="status" className="rounded-search bg-card p-3 text-sm text-keep">
            Pesanan wajib lunas sebelum serah terima. Catat pembayaran terlebih dahulu.
          </p>
        ) : (
          <Button variant="secondary" className={actionClass} onClick={() => choose("complete")}>Selesaikan serah terima</Button>
        )
      )}
      {active && <Button variant="ghost" className={`${actionClass} text-destructive`} onClick={() => choose("cancel")}>Batalkan keep</Button>}
    </div>
    <section><h2 className="mb-2 font-semibold">Aktivitas pesanan</h2>
      <ul className="divide-y divide-border rounded-motif bg-card px-3">{order.events.map((event, index) =>
        <li key={`${event.kind}/${event.created_at}/${index}`} className="py-2 text-sm">
          {eventLabels[event.kind] ?? event.kind}{event.detail && <span className="block whitespace-pre-wrap wrap-anywhere text-muted-foreground">{event.detail}</span>} <span className="block text-xs text-muted-foreground">{orderDate.format(event.created_at * 1000)} WIB</span>
        </li>)}</ul>
    </section>
    {reducing && (
      <ReduceItemSheet
        order={order}
        item={reducing}
        onCancelOrder={() => { setReducing(undefined); choose("cancel"); }}
        onClose={() => setReducing(undefined)}
      />
    )}
    {action === "edit_info" && <EditOrderInfoSheet order={order} onClose={() => choose(undefined)} />}
    {action && action !== "edit_info" && <OrderActionSheet order={order} action={action} onSwitchAction={choose} onClose={() => choose(undefined)} />}
  </div>;
}

function Pair({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="text-right whitespace-pre-wrap wrap-anywhere">{value}</dd></div>;
}

function ReduceItemSheet({ order, item, onCancelOrder, onClose }: {
  order: OrderDetail;
  item: OrderItem;
  onCancelOrder: () => void;
  onClose: () => void;
}) {
  const [rawQty, setRawQty] = useState("1");
  const isPaid = order.payment_status === "paid";
  const parsed = /^\d+$/.test(rawQty.trim()) ? Number(rawQty.trim()) : undefined;
  const qtyInvalid = parsed === undefined || parsed < 1 || parsed > item.quantity;
  const emptiesOrder = !qtyInvalid && order.quantity - parsed <= 0;
  const mutation = useOrderWrite(() => {
    emitToast({
      title: parsed === item.quantity ? "Barang dihapus dari pesanan" : "Jumlah barang dikurangi",
      detail: `${item.motif_name} (${item.size}) · Pesanan ${orderNumber(order.id)}`,
    });
    onClose();
  });

  return (
    <InventorySheet title="Kurangi barang" dismissible={!mutation.busy && !mutation.retryOnly} onClose={onClose}>
      <div className="mt-3 grid gap-3">
        <p className="text-sm text-muted-foreground">
          {item.model_name} · {item.motif_name} (Ukuran {item.size}) — saat ini {item.quantity} pcs
        </p>
        {isPaid ? (
          <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
            <p>Pesanan sudah lunas. Pengurangan barang sebagian belum didukung karena pencatatan pengembalian dana sebagian belum tersedia.</p>
            <Button type="button" variant="destructive" className={actionClass} onClick={onCancelOrder}>
              Batalkan pesanan (dengan refund)
            </Button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 rounded-search bg-secondary px-3 py-2">
              <span className="text-sm">Jumlah dikurangi</span>
              <StockQuantity
                label="jumlah dikurangi"
                value={rawQty}
                min={1}
                max={item.quantity}
                disabled={mutation.busy || mutation.retryOnly}
                onChange={setRawQty}
              />
            </div>
            {qtyInvalid && <p role="alert" className="text-sm text-destructive">Masukkan jumlah 1 sampai {item.quantity} pcs.</p>}
            {emptiesOrder && (
              <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
                <p>Tidak dapat menghapus seluruh barang dari pesanan. Gunakan Batalkan keep untuk membatalkan pesanan.</p>
                <Button type="button" variant="destructive" className={actionClass} onClick={onCancelOrder}>
                  Batalkan keep pesanan
                </Button>
              </div>
            )}
            {!qtyInvalid && !emptiesOrder && (
              <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground tabular-nums">
                {parsed} pcs kembali menjadi <strong className="text-ready">Ready</strong>.
                {" "}Subtotal baru: <strong className="text-foreground">{formatRupiah(order.subtotal - parsed * item.unit_price)}</strong>.
                {order.status === "prepared" && (
                  <span className="mt-1 block text-keep">Status pesanan akan kembali ke Keep aktif untuk disiapkan ulang.</span>
                )}
              </p>
            )}
          </>
        )}
        <Feedback error={mutation.error} />
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className={actionClass} onClick={onClose} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
          {!isPaid && (
            <Button type="button" variant="destructive" className={actionClass}
              disabled={mutation.busy || (!mutation.retryOnly && (qtyInvalid || emptiesOrder))}
              onClick={() => mutation.send(`/api/orders/${order.id}/actions`, {
                action: "reduce_item",
                item_id: item.id,
                remove_quantity: parsed,
                expected_updated_at: order.updated_at,
              })}>
              {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : parsed === item.quantity ? "Hapus item" : "Kurangi"}
            </Button>
          )}
        </div>
      </div>
    </InventorySheet>
  );
}

function EditOrderInfoSheet({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const [channel, setChannel] = useState<Delivery>(order.channel);
  const [address, setAddress] = useState(order.delivery_address);
  const [fee, setFee] = useState(String(order.shipping_fee));
  const [notes, setNotes] = useState(order.notes);
  const [fulfillment, setFulfillment] = useState(() => toWibInputValue(order.fulfillment_at));
  const isPaid = order.payment_status === "paid";
  const parsedFee = channel === "btc" ? 0 : parseShippingFee(fee);
  const parsedSchedule = wibTimestamp(fulfillment);
  const addrMissing = channel !== "btc" && !address.trim();
  const feeChangedWhilePaid = isPaid && parsedFee !== undefined && parsedFee !== order.shipping_fee;
  const validationError = addrMissing
    ? "Alamat penerimaan wajib diisi."
    : parsedFee === undefined
      ? "Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000."
      : feeChangedWhilePaid
        ? "Ongkir tidak dapat diubah pada pesanan yang sudah lunas."
        : parsedSchedule === null || parsedSchedule === undefined
          ? "Jadwal penerimaan wajib diisi dengan format yang valid."
          : undefined;
  const mutation = useOrderWrite(() => {
    emitToast({ title: "Informasi pesanan diperbarui", detail: `Pesanan ${orderNumber(order.id)}` });
    onClose();
  });

  return (
    <InventorySheet title="Edit informasi pesanan" dismissible={!mutation.busy && !mutation.retryOnly} onClose={onClose}>
      <div className="mt-3 grid gap-3">
        <fieldset className="grid gap-1.5" disabled={mutation.busy || mutation.retryOnly}>
          <legend className="mb-1 text-sm text-muted-foreground">Pengambilan / Pengiriman</legend>
          {Object.entries(deliveries).map(([value, title]) => (
            <label key={value} className="flex min-h-11 items-center gap-3 rounded-search bg-secondary px-3 text-sm">
              <input type="radio" name="edit-channel" className="size-4 accent-info" checked={channel === value}
                disabled={isPaid && value === "btc" && order.shipping_fee > 0}
                onChange={() => setChannel(value as Delivery)} />
              {title}
            </label>
          ))}
        </fieldset>
        {channel !== "btc" && (
          <>
            <Field label="Alamat penerimaan">
              <textarea rows={2} maxLength={500} className={fieldClass} value={address} disabled={mutation.busy || mutation.retryOnly}
                onChange={(e) => setAddress(e.currentTarget.value)} />
            </Field>
            <Field label={isPaid ? "Ongkir (Rp, terkunci karena lunas)" : "Ongkir (Rp)"}>
              <input type="text" inputMode="numeric" className={fieldClass} value={fee} disabled={isPaid || mutation.busy || mutation.retryOnly}
                onChange={(e) => setFee(e.currentTarget.value)} />
            </Field>
          </>
        )}
        <Field label="Jadwal penerimaan (WIB)">
          <input type="datetime-local" className={fieldClass} value={fulfillment} disabled={mutation.busy || mutation.retryOnly}
            onChange={(e) => setFulfillment(e.currentTarget.value)} />
        </Field>
        <Field label="Catatan pesanan (opsional)">
          <textarea rows={2} maxLength={500} className={fieldClass} value={notes} disabled={mutation.busy || mutation.retryOnly}
            onChange={(e) => setNotes(e.currentTarget.value)} />
        </Field>
        {order.status === "prepared" && channel !== order.channel && (
          <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">
            Mengubah cara penerimaan akan mengembalikan status pesanan ke <strong>Keep aktif</strong> untuk disiapkan ulang.
          </p>
        )}
        {validationError && <p role="alert" className="text-sm text-destructive">{validationError}</p>}
        <Feedback error={mutation.error} />
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className={actionClass} onClick={onClose} disabled={mutation.busy || mutation.retryOnly}>Batal</Button>
          <Button type="button" className={actionClass}
            disabled={mutation.busy || (!mutation.retryOnly && !!validationError)}
            onClick={() => mutation.send(`/api/orders/${order.id}/actions`, {
              action: "edit_info",
              channel,
              delivery_address: channel === "btc" ? "" : address,
              shipping_fee: parsedFee ?? 0,
              notes,
              fulfillment_at: parsedSchedule ?? undefined,
              expected_updated_at: order.updated_at,
            })}>
            {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : "Simpan info"}
          </Button>
        </div>
      </div>
    </InventorySheet>
  );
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
  const successLabels: Partial<Record<OrderAction["action"], string>> = {
    pay: "Pembayaran dicatat",
    prepare: "Barang ditandai siap",
    complete: "Serah terima selesai",
    cancel: "Keep dibatalkan",
    add_items: "Barang ditambahkan",
  };
  const mutation = useOrderWrite(() => {
    emitToast({ title: successLabels[action] ?? "Perubahan disimpan", detail: `Pesanan ${orderNumber(order.id)}` });
    onClose();
  });
  const needsRefund = action === "cancel" && order.payment_status === "paid";
  const blockedUnpaidComplete = action === "complete" && order.payment_status !== "paid";
  const titles: Partial<Record<OrderAction["action"], string>> = {
    pay: "Tandai lunas", prepare: "Tandai barang siap", complete: "Konfirmasi serah terima",
    cancel: "Batalkan keep pesanan?", add_items: "Tambah barang",
  };
  return <InventorySheet title={titles[action] ?? "Konfirmasi"} dismissible={!mutation.busy && !mutation.retryOnly} onClose={onClose}>
    <div className="mt-3 grid gap-3">
      <p className="text-sm text-muted-foreground">{order.customer_name} · Pesanan {orderNumber(order.id)}</p>
      {action === "pay" && <Field label="Metode pembayaran"><select className={fieldClass} value={method} disabled={mutation.retryOnly}
        onChange={(e) => setMethod(e.currentTarget.value as Payment)}><option value="transfer">Transfer</option><option value="cash">Cash</option></select></Field>}
      {action === "cancel" && <>
        <p className="text-sm">Stok Keep yang belum diserahkan kembali menjadi Ready.</p>
        <Field label="Alasan pembatalan (opsional)"><textarea className={fieldClass} maxLength={300} rows={2}
          value={reason} disabled={mutation.retryOnly} onChange={(event) => setReason(event.currentTarget.value)} /></Field>
      </>}
      {action === "complete" && (
        blockedUnpaidComplete ? (
          <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
            <p><strong>Pesanan belum lunas.</strong> Serah terima hanya dapat diselesaikan setelah pembayaran dicatat.</p>
            <Button type="button" className={actionClass} onClick={() => onSwitchAction("pay")}>
              Catat pembayaran
            </Button>
          </div>
        ) : (
          <p className="text-sm">{order.quantity} pcs akan dikurangi dari stok fisik dan Keep.</p>
        )
      )}
      {needsRefund && <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-info" checked={refunded} disabled={mutation.retryOnly} onChange={(e) => setRefunded(e.currentTarget.checked)} />
        Dana pelanggan sudah dikembalikan
      </label>}
      <Feedback error={mutation.error} />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" className={actionClass} onClick={onClose} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
        {!blockedUnpaidComplete && (
          <Button variant={action === "cancel" ? "destructive" : "default"} className={actionClass}
            disabled={mutation.busy || (needsRefund && !refunded && !mutation.retryOnly)}
            onClick={() => mutation.send(`/api/orders/${order.id}/actions`, { action, payment_method: method, refund_confirmed: refunded, reason })}>
            {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : action === "cancel" ? "Batalkan keep" : "Konfirmasi"}
          </Button>
        )}
      </div>
    </div>
  </InventorySheet>;
}
