// Detail pesanan: aksi bayar/siap/serah terima/batal dan tambah-kurangi barang.
import { orderItemName, orderOwnerName } from "@/api/orders";
import { confirmDiscardDraft } from "@/lib/use-draft-guard";
import { MessageCircle, Pencil, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { deliveries, fetchOrder, orderDate, orderNumber, ordersKey, payments, statuses, type Delivery, type OrderAction, type OrderDetail, type OrderItem, type Payment } from "@/api/orders";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockMutationError, StockQuantity } from "@/components/inventory/stock-controls";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, Field, fieldClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { fulfillmentLabel, pendingDeadline } from "./order-schedule";
import { fulfillmentExpired, fulfillmentInRange, infoDraft, maxOrderTotal, parseShippingFee, reviewedInfo, scheduleChange } from "./order-form-data";
import { isItemPrepared, isNewItem, preparedPcs, splitPreparedItems, unpreparedPcs } from "./order-preparation";
import { OrderThumbnail } from "./orders-screen";
import { ItemPreparedCheckbox, NewItemBadge } from "./prepared-items";
import { useOrderWrite } from "./use-order-write";
import { useOrderTime } from "./use-order-time";

const eventLabels: Record<string, string> = {
  created: "Pesanan dicatat", paid: "Lunas saat dicatat", pay: "Pembayaran dicatat", prepare: "Barang siap",
  complete: "Barang diserahkan", cancel: "Keep dibatalkan", refund: "Pengembalian dana dikonfirmasi",
  add_items: "Barang ditambahkan", reduce_item: "Barang dikurangi", edit_info: "Informasi pesanan diperbarui",
  set_item_prepared: "Kesiapan barang diubah", extend_keep: "Pending Keep satu kali",
};

export function OrderDetailScreen({ id }: { id: number }) {
  const order = useQuery({ queryKey: [...ordersKey, id], queryFn: ({ signal }) => fetchOrder(id, signal) });
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title={`Pesanan ${orderNumber(id)}`} back="#/pesanan"
      subtitle={order.data ? orderDate.format(order.data.created_at * 1000) + " WIB" : undefined}
      action={order.data && <span key={order.data.status} className="app-count text-xs text-keep">{statuses[order.data.status]}</span>} />
    {order.isPending ? <CatalogState status={{ kind: "loading" }} /> : !order.data ? <CatalogState status={{
      kind: "error", message: order.error?.message ?? "Pesanan gagal dimuat.", onRetry: () => { void order.refetch(); },
    }} /> : <OrderRecord order={order.data} retryLoad={order.isRefetchError ? () => { void order.refetch(); } : undefined} />}
  </AppLayout>;
}

type OrderView = { order: OrderDetail; retryLoad?: () => void };

function OrderRecord({ order, retryLoad }: OrderView) {
  const [action, choose] = useState<OrderAction["action"]>();
  const [reducing, setReducing] = useState<OrderItem>();
  const active = order.status === "keep" || order.status === "prepared";
  const unpaid = order.payment_status !== "paid";
  const itemMutation = useOrderWrite();
  const { pending: pendingItems, done: doneItems } = splitPreparedItems(order.items);
  const remainingPcs = unpreparedPcs(order.items);
  const toggleItem = (item: OrderItem) => itemMutation.send(`/api/orders/${order.id}/actions`, {
    action: "set_item_prepared", item_id: item.id,
    prepared: !isItemPrepared(item), expected_revision: order.revision,
  });
  const renderItem = (item: OrderItem) => {
    const done = isItemPrepared(item);
    return <li className={`flex flex-wrap items-center gap-3 py-2 ${done ? "opacity-60" : ""}`} key={item.id}>
      <ItemPreparedCheckbox checked={done}
        disabled={!active || itemMutation.busy || itemMutation.retryOnly || itemMutation.conflict}
        label={`${done ? "Batalkan siap" : "Tandai siap"} ${orderItemName(item)} ukuran ${item.size}`}
        onToggle={() => toggleItem(item)} />
      <OrderThumbnail url={item.photo_url} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 font-semibold wrap-anywhere">
          {orderItemName(item)}{isNewItem(item, order.created_at) && <NewItemBadge />}
        </p>
        <p className="text-xs text-muted-foreground">{item.size} · {item.quantity} pcs × {formatRupiah(item.unit_price)}{done ? " · Sudah disiapkan" : ""}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-sm tabular-nums">{formatRupiah(item.quantity * item.unit_price)}</span>
        {active && (
          <Button type="button" variant="secondary" className="min-h-11 rounded-full px-3 text-xs"
            aria-label={`Kurangi ${orderItemName(item)} ukuran ${item.size}`}
            onClick={() => setReducing(item)}>
            Kurangi
          </Button>
        )}
      </div>
    </li>;
  };
  const now = useOrderTime(order.server_now);
  const expired = active && order.keep_until <= now;
  return <div className="grid gap-4">
    {retryLoad && <CatalogState status={{ kind: "error", message: "Pesanan gagal diperbarui.", onRetry: retryLoad }} />}
    <div className={`grid gap-1 text-sm ${panelClass}`}>
      <div className="flex justify-between gap-2"><span>Pembayaran</span><strong key={order.payment_status} className={order.payment_status === "paid" ? "app-count text-ready" : "app-count text-keep"}>
        {payments[order.payment_status]} · {order.payment_method === "cash" ? "Cash" : "Transfer"}</strong></div>
      {active && <div className="flex flex-wrap justify-between gap-2"><span>{order.keep_extension_count > 0 ? "Batas Pending" : "Batas Keep"}</span><span className={expired ? "text-destructive" : "text-muted-foreground"}>{orderDate.format(order.keep_until * 1000)} WIB</span></div>}
      {active && order.keep_extension_count > 0 && <p className="text-muted-foreground">Pending sudah dipakai. Cutoff awal {orderDate.format(order.keep_initial_until * 1000)} WIB.</p>}
      {expired && <p className="text-destructive">{order.keep_extension_count > 0 ? "Pending lewat batas." : "Keep lewat batas."} Stok masih direservasi, tidak dibatalkan otomatis.</p>}
    </div>
    <div className="flex items-center justify-between gap-2 px-3">
      <a href={`#/pelanggan/${order.customer_id}`} className="app-control flex min-h-11 min-w-0 flex-col justify-center rounded-search focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring wrap-anywhere">
        <p className="font-semibold">{order.customer_name}</p><p className="text-sm text-muted-foreground">+{order.customer_phone}</p>
      </a>
      <Button variant="secondary" className={actionClass} nativeButton={false} render={<a href={`https://wa.me/${order.customer_phone}`} target="_blank" rel="noopener noreferrer" />}>
        <MessageCircle aria-hidden="true" /> Chat WA
      </Button>
    </div>
    <section>
      <header className="mb-2 flex items-center justify-between gap-2"><h2 className="text-xl font-semibold tracking-tight">Barang ({order.quantity} pcs)</h2>
        {active && <Button variant="ghost" className={actionClass} nativeButton={false} render={<a href={`#/pesanan/${order.id}/tambah`} />}><Plus aria-hidden="true" /> Tambah barang</Button>}
      </header>
      {active && (remainingPcs > 0
        ? <p className="mb-2 px-3 text-sm font-semibold text-keep">Belum disiapkan {remainingPcs} pcs{preparedPcs(order.items) > 0 && <span className="text-ready"> · sudah disiapkan {preparedPcs(order.items)} pcs</span>}</p>
        : <p className="mb-2 px-3 text-sm font-semibold text-ready">Semua barang sudah disiapkan</p>)}
      <StockMutationError error={itemMutation.error} uncertain={itemMutation.retryOnly} />
      {itemMutation.retryOnly && <Button className={actionClass} onClick={itemMutation.retry}>Coba lagi</Button>}
      {itemMutation.conflict && <div role="alert" className="mb-2 grid gap-2 px-3 text-sm text-keep">
        <p>Pesanan berubah di perangkat lain. Periksa kembali barangnya sebelum melanjutkan.</p>
        <Button className={actionClass} onClick={itemMutation.reset}>Tinjau ulang</Button>
      </div>}
      <div className="border-b px-3 pb-2">
        {pendingItems.length > 0 && <ul className="divide-y divide-border">{pendingItems.map(renderItem)}</ul>}
        {doneItems.length > 0 && (pendingItems.length > 0 && active
          ? <details>
              <summary className="app-control flex min-h-11 cursor-pointer items-center rounded-search text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                Sudah disiapkan sebelumnya ({preparedPcs(doneItems)} pcs)
              </summary>
              <ul className="divide-y divide-border">{doneItems.map(renderItem)}</ul>
            </details>
          : <ul className="divide-y divide-border">{doneItems.map(renderItem)}</ul>)}
      </div>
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
        <Pair label="Jadwal" value={fulfillmentLabel(order.fulfillment_at)} />
        {order.delivery_address && <Pair label="Alamat" value={order.delivery_address} />}
        {order.notes && <Pair label="Catatan" value={order.notes} />}
        <Pair label="Dicatat untuk" value={orderOwnerName(order.owner)} />
      </dl>
    </section>
    <dl className={`grid gap-2 text-sm ${panelClass}`}>
      <Pair label="Subtotal" value={formatRupiah(order.subtotal)} />
      <Pair label="Ongkir" value={formatRupiah(order.shipping_fee)} />
      <div className="border-t pt-2 text-lg font-semibold"><Pair label="Total" value={formatRupiah(order.subtotal + order.shipping_fee)} /></div>
    </dl>
    <div className="grid gap-2">
      {order.status !== "cancelled" && unpaid &&
        <Button className="h-[50px] rounded-full text-base font-semibold" onClick={() => choose("pay")}>Tandai lunas</Button>}
      {order.status === "keep" && <Button variant="secondary" className="h-12 rounded-full" onClick={() => choose("prepare")}>Tandai siap</Button>}
      {order.status === "prepared" && (
        unpaid ? (
          <p role="status" className="rounded-search bg-card p-3 text-sm text-keep">
            Pesanan wajib lunas sebelum serah terima. Catat pembayaran terlebih dahulu.
          </p>
        ) : (
          <Button variant="secondary" className={actionClass} onClick={() => choose("complete")}>Selesaikan serah terima</Button>
        )
      )}
      {active && order.keep_extension_count === 0 && (
        <Button variant="secondary" className={actionClass} onClick={() => choose("extend_keep")}>
          Pending sampai {orderDate.format(pendingDeadline(order.keep_initial_until || order.keep_until) * 1000)} WIB
        </Button>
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
        retryLoad={retryLoad}
        item={reducing}
        onCancelOrder={() => { setReducing(undefined); choose("cancel"); }}
        onClose={() => setReducing(undefined)}
      />
    )}
    {action === "edit_info" && <EditOrderInfoSheet order={order} retryLoad={retryLoad} onClose={() => choose(undefined)} />}
    {action && action !== "edit_info" && <OrderActionSheet key={action} order={order} retryLoad={retryLoad} action={action} onSwitchAction={choose} onClose={() => choose(undefined)} />}
  </div>;
}

function Pair({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="text-right whitespace-pre-wrap wrap-anywhere">{value}</dd></div>;
}

function useOrderSheet(latest: OrderDetail, retryLoad: OrderView["retryLoad"], onSaved: () => void, isDirty: (order: OrderDetail) => boolean) {
  const [order, setOrder] = useState(latest);
  const mutation = useOrderWrite(onSaved, isDirty(order));
  const stale = !mutation.busy && !mutation.retryOnly && (mutation.conflict || !!retryLoad || order.revision !== latest.revision);
  function review() {
    setOrder(latest);
    mutation.reset();
  }
  return { order, mutation, stale, review };
}

function OrderSummary({ order }: { order: OrderDetail }) {
  return <div className="grid gap-1 text-sm">
    <p className="text-muted-foreground">{order.customer_name} · Pesanan {orderNumber(order.id)}</p>
    <p>{statuses[order.status]} · {payments[order.payment_status]} · {order.quantity} pcs</p>
    <strong className="tabular-nums">Total {formatRupiah(order.subtotal + order.shipping_fee)}</strong>
  </div>;
}

function discardAndRun(action: () => void) {
  void confirmDiscardDraft().then((approved) => { if (approved) action(); });
}

function ReviewOrder({ order, retryLoad, onReview, onClose, children }: OrderView & {
  onReview?: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  return <InventorySheet title="Pesanan berubah" beforeClose={confirmDiscardDraft} onClose={onClose}>
    <div className="mt-3 grid gap-3">
      {retryLoad ? <CatalogState status={{ kind: "error", message: "Pesanan terbaru gagal dimuat.", onRetry: retryLoad }} /> : <>
        <p role="alert" className="text-sm text-keep">
          {onReview ? "Tinjau pesanan terbaru sebelum menyimpan kembali." : "Tindakan ini sudah tidak tersedia."}
        </p>
        <OrderSummary order={order} />
        <dl className="grid gap-1 text-sm">
          <Pair label="Penerimaan" value={deliveries[order.channel]} />
          <Pair label="Jadwal" value={fulfillmentLabel(order.fulfillment_at)} />
          {order.delivery_address && <Pair label="Alamat" value={order.delivery_address} />}
          <Pair label="Ongkir" value={formatRupiah(order.shipping_fee)} />
          <Pair label="Catatan" value={order.notes || "—"} />
        </dl>
        {children}
        {onReview && <Button className={actionClass} onClick={onReview}>Tinjau ulang</Button>}
      </>}
      <Button className={actionClass} variant="secondary" onClick={() => discardAndRun(onClose)}>Kembali ke pesanan</Button>
    </div>
  </InventorySheet>;
}

function isActive(order: OrderDetail) {
  return order.status === "keep" || order.status === "prepared";
}

function ReduceItemSheet({ order: latest, retryLoad, item: original, onCancelOrder, onClose }: OrderView & {
  item: OrderItem;
  onCancelOrder: () => void;
  onClose: () => void;
}) {
  const [rawQty, setRawQty] = useState("1");
  const { order, mutation, stale, review } = useOrderSheet(latest, retryLoad, () => {
    emitToast({
      title: "Jumlah barang diperbarui",
      detail: `${orderItemName(original)} (${original.size}) · Pesanan ${orderNumber(latest.id)}`,
    });
    onClose();
  }, () => rawQty !== "1");

  const match = (entry: OrderItem) => entry.id === original.id && entry.variant_id === original.variant_id && entry.unit_price === original.unit_price;
  const item = order.items.find(match) ?? original;
  const current = latest.items.find(match);
  if (stale) return <ReviewOrder order={latest} retryLoad={retryLoad} onClose={onClose}
    onReview={isActive(latest) && current && latest.payment_status === "unpaid" ? review : undefined}>
    <p className="text-sm">{orderItemName(item)} · {item.size} · {current ? `${current.quantity} pcs tersisa` : "Barang sudah dihapus"}</p>
  </ReviewOrder>;
  const isPaid = order.payment_status === "paid";
  const parsed = /^\d+$/.test(rawQty.trim()) ? Number(rawQty.trim()) : undefined;
  const qtyInvalid = parsed === undefined || parsed < 1 || parsed > item.quantity;
  const emptiesOrder = !qtyInvalid && order.quantity - parsed <= 0;
  return (
    <InventorySheet title="Kurangi barang" dismissible={!mutation.busy && !mutation.retryOnly} beforeClose={mutation.confirmDiscard} onClose={onClose}>
      <div className="mt-3 grid gap-3">
        <p className="text-sm text-muted-foreground">
          {orderItemName(item)} (Ukuran {item.size}) — saat ini {item.quantity} pcs
        </p>
        {isPaid ? (
          <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
            <p>Pesanan sudah lunas. Pengurangan barang sebagian belum didukung karena pencatatan pengembalian dana sebagian belum tersedia.</p>
            <Button type="button" variant="destructive" className={actionClass} onClick={() => discardAndRun(onCancelOrder)}>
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
                <Button type="button" variant="destructive" className={actionClass} onClick={() => discardAndRun(onCancelOrder)}>
                  Batalkan keep pesanan
                </Button>
              </div>
            )}
            {!qtyInvalid && !emptiesOrder && (
              <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground tabular-nums">
                {parsed} pcs kembali menjadi <strong className="text-ready">Ready</strong>.
                {" "}Subtotal baru: <strong className="text-foreground">{formatRupiah(order.subtotal - parsed * item.unit_price)}</strong>.
                <span className="mt-1 block">Barang lain yang sudah disiapkan tetap tercatat siap.</span>
              </p>
            )}
          </>
        )}
        <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} pending={mutation.busy} pendingLabel="Menyimpan perubahan pesanan…" />
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className={actionClass} onClick={() => discardAndRun(onClose)} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
          {!isPaid && (
            <Button type="button" variant="destructive" className={actionClass}
              disabled={mutation.busy || (!mutation.retryOnly && (qtyInvalid || emptiesOrder))}
              onClick={mutation.retryOnly ? mutation.retry : () => mutation.send(`/api/orders/${order.id}/actions`, {
                action: "reduce_item",
                item_id: item.id,
                remove_quantity: parsed,
                expected_revision: order.revision,
              })}>
              {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : parsed === item.quantity ? "Hapus item" : "Kurangi"}
            </Button>
          )}
        </div>
      </div>
    </InventorySheet>
  );
}

function EditOrderInfoSheet({ order: latest, retryLoad, onClose }: OrderView & { onClose: () => void }) {
  const [draft, setDraft] = useState(() => infoDraft(latest));
  const now = useOrderTime(latest.server_now);
  const { order, mutation, stale, review } = useOrderSheet(latest, retryLoad, () => {
    emitToast({ title: "Informasi pesanan diperbarui", detail: `Pesanan ${orderNumber(latest.id)}` });
    onClose();
  }, (current) => {
    const original = infoDraft(current);
    return draft.channel !== original.channel || draft.address !== original.address || draft.fee !== original.fee ||
      draft.notes !== original.notes || draft.fulfillment !== original.fulfillment;
  });
  const { channel, address, fee, notes, fulfillment } = draft;
  const isPaid = order.payment_status === "paid";
  const parsedFee = channel === "btc" ? 0 : parseShippingFee(fee);
  const parsedSchedule = scheduleChange(order.fulfillment_at, fulfillment);
  const nextAddress = channel === "btc" ? "" : address.trim();
  const changed = channel !== order.channel || nextAddress !== order.delivery_address || parsedFee !== order.shipping_fee ||
    notes.trim() !== order.notes || parsedSchedule !== undefined;
  function validate() {
    if (channel !== "btc" && !nextAddress) return "Alamat penerimaan wajib diisi.";
    if (parsedFee === undefined) return "Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000.";
    if (isPaid && parsedFee !== order.shipping_fee) return "Ongkir tidak dapat diubah pada pesanan yang sudah lunas.";
    if (order.subtotal + parsedFee > maxOrderTotal) return "Total harga pesanan melebihi batas.";
    if (parsedSchedule === null) return "Jadwal penerimaan wajib diisi dengan format yang valid.";
    if (parsedSchedule !== undefined && fulfillmentExpired(parsedSchedule, now)) {
      return "Jadwal sudah kedaluwarsa. Pilih ulang tanggal.";
    }
    if (parsedSchedule !== undefined && !fulfillmentInRange(parsedSchedule, now)) {
      return "Pilih jadwal penerimaan antara sekarang dan satu tahun ke depan.";
    }
  }
  const validationError = validate();
  function reviewChanges() {
    setDraft(reviewedInfo(order, latest, draft));
    review();
  }
  if (stale) return <ReviewOrder order={latest} retryLoad={retryLoad} onClose={onClose}
    onReview={isActive(latest) ? reviewChanges : undefined}>
    {notes !== order.notes && <p className="text-sm whitespace-pre-wrap wrap-anywhere">Draf catatan Anda: {notes || "—"}</p>}
  </ReviewOrder>;

  return (
    <InventorySheet title="Edit informasi pesanan" dismissible={!mutation.busy && !mutation.retryOnly} beforeClose={mutation.confirmDiscard} onClose={onClose}>
      <div className="mt-3 grid gap-3">
        <fieldset className="grid gap-1.5" disabled={mutation.busy || mutation.retryOnly}>
          <legend className="mb-1 text-sm text-muted-foreground">Pengambilan / Pengiriman</legend>
          {Object.entries(deliveries).map(([value, title]) => (
            <label key={value} className="flex min-h-11 items-center gap-3 rounded-search bg-secondary px-3 text-sm">
              <input type="radio" name="edit-channel" className="size-4 accent-info" checked={channel === value}
                disabled={isPaid && value === "btc" && order.shipping_fee > 0}
                onChange={() => setDraft({ ...draft, channel: value as Delivery })} />
              {title}
            </label>
          ))}
        </fieldset>
        {channel !== "btc" && (
          <>
            <Field label="Alamat penerimaan">
              <textarea rows={2} maxLength={500} className={fieldClass} value={address} disabled={mutation.busy || mutation.retryOnly}
                onChange={(e) => setDraft({ ...draft, address: e.currentTarget.value })} />
            </Field>
            <Field label={isPaid ? "Ongkir (Rp, terkunci karena lunas)" : "Ongkir (Rp)"}>
              <input type="text" inputMode="numeric" className={fieldClass} value={fee} disabled={isPaid || mutation.busy || mutation.retryOnly}
                onChange={(e) => setDraft({ ...draft, fee: e.currentTarget.value })} />
            </Field>
          </>
        )}
        <Field label="Jadwal penerimaan (WIB)">
          <input type="datetime-local" className={fieldClass} value={fulfillment} disabled={mutation.busy || mutation.retryOnly}
            onChange={(e) => setDraft({ ...draft, fulfillment: e.currentTarget.value })} />
        </Field>
        <Field label="Catatan pesanan (opsional)">
          <textarea rows={2} maxLength={500} className={fieldClass} value={notes} disabled={mutation.busy || mutation.retryOnly}
            onChange={(e) => setDraft({ ...draft, notes: e.currentTarget.value })} />
        </Field>
        {validationError && <p role="alert" className="text-sm text-destructive">{validationError}</p>}
        <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} pending={mutation.busy} pendingLabel="Menyimpan informasi pesanan…" />
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className={actionClass} onClick={() => discardAndRun(onClose)} disabled={mutation.busy || mutation.retryOnly}>Batal</Button>
          <Button type="button" className={actionClass}
            disabled={mutation.busy || (!mutation.retryOnly && (!!validationError || !changed))}
            onClick={mutation.retryOnly ? mutation.retry : () => mutation.send(`/api/orders/${order.id}/actions`, {
              action: "edit_info",
              channel,
              delivery_address: nextAddress,
              shipping_fee: parsedFee ?? 0,
              notes,
              fulfillment_at: parsedSchedule ?? undefined,
              expected_revision: order.revision,
            })}>
            {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : "Simpan info"}
          </Button>
        </div>
      </div>
    </InventorySheet>
  );
}

function OrderActionSheet({ order: latest, retryLoad, action, onSwitchAction, onClose }: OrderView & {
  action: OrderAction["action"];
  onSwitchAction: (next: OrderAction["action"]) => void;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<Payment>(latest.payment_method);
  const [refunded, setRefunded] = useState(false);
  const [reason, setReason] = useState("");
  const successLabels: Partial<Record<OrderAction["action"], string>> = {
    pay: "Pembayaran dicatat",
    prepare: "Barang ditandai siap",
    complete: "Serah terima selesai",
    cancel: "Keep dibatalkan", extend_keep: "Pending Keep dicatat",
    add_items: "Barang ditambahkan",
  };
  const { order, mutation, stale, review } = useOrderSheet(latest, retryLoad, () => {
    emitToast({ title: successLabels[action] ?? "Perubahan disimpan", detail: `Pesanan ${orderNumber(latest.id)}` });
    onClose();
  }, (current) => refunded || !!reason || method !== current.payment_method);
  if (stale) {
    const available = action === "pay" ? latest.status !== "cancelled" && latest.payment_status === "unpaid"
      : action === "prepare" ? latest.status === "keep"
        : action === "complete" ? latest.status === "prepared" && latest.payment_status === "paid"
          : action === "extend_keep" ? isActive(latest) && latest.keep_extension_count === 0
            : isActive(latest);
    return <ReviewOrder order={latest} retryLoad={retryLoad} onClose={onClose} onReview={available ? () => {
      setRefunded(false);
      if (method === order.payment_method) setMethod(latest.payment_method);
      review();
    } : undefined}>
      <ul className="text-sm">{latest.items.map((item) => <li key={item.id} className="wrap-anywhere">
        {orderItemName(item)} · {item.size} × {item.quantity}
      </li>)}</ul>
    </ReviewOrder>;
  }
  const total = order.subtotal + order.shipping_fee;
  const needsRefund = action === "cancel" && order.payment_status === "paid";
  const blockedUnpaidComplete = action === "complete" && order.payment_status !== "paid";
  const titles: Partial<Record<OrderAction["action"], string>> = {
    pay: "Tandai lunas", prepare: "Tandai barang siap", complete: "Konfirmasi serah terima",
    cancel: "Batalkan keep pesanan?", add_items: "Tambah barang", extend_keep: "Pending Keep satu kali?",
  };
  return <InventorySheet centered={action === "cancel"} title={titles[action] ?? "Konfirmasi"} dismissible={!mutation.busy && !mutation.retryOnly} beforeClose={mutation.confirmDiscard} onClose={onClose}>
    <div className="mt-3 grid gap-3">
      <OrderSummary order={order} />
      {action === "pay" && <Field label="Metode pembayaran"><select className={fieldClass} value={method} disabled={mutation.busy || mutation.retryOnly}
        onChange={(e) => setMethod(e.currentTarget.value as Payment)}><option value="transfer">Transfer</option><option value="cash">Cash</option></select></Field>}
      {action === "extend_keep" && (
        <p className="text-sm">
          Batas Keep berubah dari {orderDate.format(order.keep_until * 1000)} WIB menjadi Pending sampai{" "}
          <strong>{orderDate.format(pendingDeadline(order.keep_initial_until || order.keep_until) * 1000)} WIB</strong>.
          Pending hanya bisa dipakai satu kali. Jadwal ambil/kirim tidak berubah.
        </p>
      )}
      {action === "cancel" && <>
        <p className="text-sm">Stok Keep yang belum diserahkan kembali menjadi Ready.</p>
        <Field label="Alasan pembatalan (opsional)"><textarea className={fieldClass} placeholder="Contoh: pelanggan batal ambil" maxLength={300} rows={1}
          value={reason} disabled={mutation.busy || mutation.retryOnly} onChange={(event) => setReason(event.currentTarget.value)} /></Field>
      </>}
      {action === "complete" && (
        blockedUnpaidComplete ? (
          <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
            <p><strong>Pesanan belum lunas.</strong> Serah terima hanya dapat diselesaikan setelah pembayaran dicatat.</p>
            <Button type="button" className={actionClass} onClick={() => discardAndRun(() => onSwitchAction("pay"))}>
              Catat pembayaran
            </Button>
          </div>
        ) : (
          <p className="text-sm">{order.quantity} pcs akan dikurangi dari stok fisik dan Keep.</p>
        )
      )}
      {needsRefund && <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-info" checked={refunded} disabled={mutation.busy || mutation.retryOnly} onChange={(e) => setRefunded(e.currentTarget.checked)} />
        Dana {formatRupiah(total)} sudah dikembalikan seluruhnya
      </label>}
      <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} pending={mutation.busy} pendingLabel="Memproses tindakan pesanan…" />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" className={actionClass} onClick={() => discardAndRun(onClose)} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
        {!blockedUnpaidComplete && (
          <Button variant={action === "cancel" ? "destructive" : "default"} className={actionClass}
            disabled={mutation.busy || (needsRefund && !refunded && !mutation.retryOnly)}
            onClick={mutation.retryOnly ? mutation.retry : () => mutation.send(`/api/orders/${order.id}/actions`, {
              action, payment_method: method, refund_confirmed: refunded, reason,
              expected_revision: order.revision,
              confirmed_total: action === "pay" || needsRefund ? total : undefined,
            })}>
            {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : action === "cancel" ? "Batalkan keep" : action === "extend_keep" ? "Ya, Pending" : "Konfirmasi"}
          </Button>
        )}
      </div>
    </div>
  </InventorySheet>;
}
