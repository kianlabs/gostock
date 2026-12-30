// Detail pesanan: aksi bayar/siap/serah terima/batal dan tambah-kurangi barang.
import { orderItemName, orderOwnerName } from "@/api/orders";
import { confirmDiscardDraft } from "@/lib/use-draft-guard";
import { MessageCircle, Pencil, Plus, ReceiptText } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { deliveries, fetchOrder, orderDate, orderNumber, ordersKey, paymentMethods, payments, isRefundOnly, statuses, type Delivery, type OrderAction, type OrderDetail, type OrderItem } from "@/api/orders";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockMutationError, StockQuantity } from "@/components/inventory/stock-controls";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue, SectionLabel, StatusDot, type SemanticTone } from "@/components/layout/inset-ui";
import { actionClass, Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { getOrderReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { fulfillmentLabel, pendingDeadline } from "./order-schedule";
import { fulfillmentExpired, fulfillmentInRange, infoDraft, maxOrderTotal, parseShippingFee, reviewedInfo, scheduleChange } from "./order-form-data";
import { isItemPrepared, isNewItem, preparedPcs, splitPreparedItems } from "./order-preparation";
import { OrderThumbnail } from "./orders-screen";
import { ItemPreparedCheckbox, NewItemBadge } from "./prepared-items";
import { useOrderWrite } from "./use-order-write";
import { useOrderTime } from "./use-order-time";
import { PaymentEntries } from "./payment-entries";
import { canSendOrderTotal } from "./order-total";
import { OrderTotalSheet } from "./order-total-sheet";
import { SynergyItemCard } from "@/components/synergy/synergy-item-card";
import { paymentDraftError, toPaymentEntries, type PaymentEntryDraft } from "./payment-entry-data";

const eventLabels: Record<string, string> = {
  created: "Pesanan dicatat", paid: "Lunas saat dicatat", pay: "Pembayaran dicatat", prepare: "Barang siap",
  complete: "Barang diserahkan", undo_handover: "Serah terima salah input dikoreksi", cancel: "Keep dibatalkan", refund: "Refund dicatat",
  add_items: "Barang ditambahkan", reduce_item: "Barang dikurangi", edit_info: "Informasi pesanan diperbarui",
  set_item_prepared: "Kesiapan barang diubah", extend_keep: "Pending Keep satu kali",
};

function orderHeaderStatus(order: OrderDetail, now: number): { label: string; tone: SemanticTone } {
  if (isRefundOnly(order)) return { label: "Perlu refund", tone: "destructive" };
  const isActive = order.status === "keep" || order.status === "prepared";
  const overdue = isActive && order.keep_until <= now;
  if (overdue) {
    return {
      label: order.keep_extension_count > 0 ? "Pending lewat batas" : "Keep lewat batas",
      tone: "destructive",
    };
  }
  if (order.status === "keep" && order.keep_extension_count > 0) return { label: "Pending", tone: "keep" };
  if (order.status === "keep") return { label: statuses.keep, tone: "keep" };
  if (order.status === "prepared") return { label: statuses.prepared, tone: "info" };
  if (order.status === "completed") return { label: statuses.completed, tone: "ready" };
  return { label: statuses[order.status], tone: "muted" };
}

function canUndoHandover(order: OrderDetail): boolean {
  return order.status === "completed" && order.payment_status === "refunded"
    && order.amount_paid === order.total_amount && order.amount_refunded === order.amount_paid
    && order.amount_refunded > 0 && (order.compensation_amount ?? 0) === 0
    && order.items.length > 0 && order.synergy_items.length === 0
    && order.items.every((item) => item.prepared_quantity === item.quantity);
}

function customerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function OrderDetailScreen({ id }: { id: number }) {
  const order = useQuery({ queryKey: [...ordersKey, id], queryFn: ({ signal }) => fetchOrder(id, signal) });
  const now = useOrderTime(order.data?.server_now);
  const badge = order.data ? orderHeaderStatus(order.data, now) : undefined;
  const backHash = getOrderReturnHash();
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title={`Pesanan ${orderNumber(id)}`} back={backHash}
      subtitle={order.data ? orderDate.format(order.data.created_at * 1000) + " WIB" : undefined}
      action={order.data && badge && (
        <span key={badge.label} className="app-count shrink-0 pr-1">
          <StatusDot tone={badge.tone}>{badge.label}</StatusDot>
        </span>
      )} />
    {order.isPending ? <CatalogState status={{ kind: "loading" }} /> : !order.data ? <CatalogState status={{
      kind: "error", message: order.error?.message ?? "Pesanan gagal dimuat.", onRetry: () => { void order.refetch(); },
    }} /> : <OrderRecord order={order.data} retryLoad={order.isRefetchError ? () => { void order.refetch(); } : undefined} />}
  </AppLayout>;
}

type OrderView = { order: OrderDetail; retryLoad?: () => void };

function OrderRecord({ order, retryLoad }: OrderView) {
  const [action, choose] = useState<OrderAction["action"]>();
  const [reducing, setReducing] = useState<OrderItem>();
  const [preview, setPreview] = useState<OrderDetail>();
  const canPreview = canSendOrderTotal(order) && !order.has_unknown_price && !retryLoad;
  if (preview && (!canPreview || preview.id !== order.id || preview.revision !== order.revision
    || preview.customer_phone !== order.customer_phone)) {
    setPreview(undefined);
  }
  const active = order.status === "keep" || order.status === "prepared";
  const emptyActive = isRefundOnly(order);
  const editable = active && !emptyActive;
  const refundDue = order.refund_due ?? (emptyActive ? Math.max(0, order.amount_paid - order.amount_refunded) : 0);
  const unpaid = order.payment_status !== "paid";
  const itemMutation = useOrderWrite();
  const { pending: pendingItems, done: doneItems } = splitPreparedItems(order.items);
  const ownQuantity = Math.max(0, order.quantity - order.synergy_quantity);
  const ownPreparedPcs = preparedPcs(order.items);
  const ownRemainingPcs = Math.max(0, ownQuantity - ownPreparedPcs);
  const toggleItem = (item: OrderItem) => itemMutation.send(`/api/orders/${order.id}/actions`, {
    action: "set_item_prepared", item_id: item.id,
    prepared: !isItemPrepared(item), expected_revision: order.revision,
  });
  const renderItem = (item: OrderItem) => {
    const done = isItemPrepared(item);
    return <li className="px-4 py-3.5" key={item.id}>
      <div className="flex items-start gap-3">
        <ItemPreparedCheckbox checked={done}
          disabled={!active || itemMutation.busy || itemMutation.retryOnly || itemMutation.conflict}
          label={`${done ? "Batalkan siap" : "Tandai siap"} ${orderItemName(item)} ukuran ${item.size}`}
          onToggle={() => toggleItem(item)} />
        <OrderThumbnail url={item.photo_url} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="flex min-w-0 flex-wrap items-center gap-2 text-[15px] font-semibold text-foreground wrap-anywhere">
              {orderItemName(item)}{isNewItem(item, order.created_at) && <NewItemBadge />}
            </p>
            <QuantityValue value={catalogNumber.format(item.quantity)} scale="item" className="shrink-0" />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            <span className="font-medium text-foreground">Ukuran {item.size}</span>
            <span aria-hidden="true">·</span>
            <span>{formatRupiah(item.unit_price)}/pcs</span>
            {done && <StatusDot tone="ready">Sudah disiapkan</StatusDot>}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[14.5px] font-semibold text-foreground tabular-nums">{formatRupiah(item.quantity * item.unit_price)}</span>
            {active && (
              <Button type="button" variant="secondary" className="h-11 rounded-full px-3.5 text-xs"
                aria-label={`Kurangi ${orderItemName(item)} ukuran ${item.size}`}
                onClick={() => setReducing(item)}>
                Kurangi
              </Button>
            )}
          </div>
        </div>
      </div>
    </li>;
  };
  const now = useOrderTime(order.server_now);
  const expired = editable && order.keep_until <= now;
  const netPaid = order.amount_paid - order.amount_refunded;
  return <div className="grid gap-5">
    {retryLoad && <CatalogState status={{ kind: "error", message: "Pesanan gagal diperbarui.", onRetry: retryLoad }} />}

    <InsetGroup>
      <div className="flex items-center justify-between gap-3 px-4 py-3.5">
        <a href={`#/pelanggan/${order.customer_id}`} className="app-control flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-search text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary text-[13px] font-semibold text-foreground">
            {customerInitials(order.customer_name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold text-foreground">{order.customer_name}</span>
            <span className="block text-[13px] text-muted-foreground">{order.customer_phone ? `+${order.customer_phone}` : "Tanpa nomor WhatsApp"}</span>
          </span>
        </a>
        {order.customer_phone && <Button variant="secondary" className="h-11 shrink-0 rounded-full px-4 text-xs font-medium" nativeButton={false} render={<a href={`https://wa.me/${order.customer_phone}`} target="_blank" rel="noopener noreferrer" />}>
          <MessageCircle aria-hidden="true" className="size-3.5" /> Chat WA
        </Button>}
      </div>
    </InsetGroup>

    <InsetGroup>
      {/* Kolom mengikuti isi dan huruf mengecil di layar sempit agar nominal jutaan tidak patah. */}
      <dl className="grid grid-cols-[repeat(3,auto)] divide-x divide-border/70 tabular-nums">
        <div className="px-3 py-3">
          <dt className="text-[11px] text-muted-foreground">{emptyActive ? "Ongkir" : "Total"}</dt>
          <dd className="mt-0.5 text-[clamp(11px,3.4vw,14px)] font-semibold text-foreground wrap-anywhere">{formatRupiah(order.total_amount)}</dd>
        </div>
        <div className="px-3 py-3">
          <dt className="text-[11px] text-muted-foreground">{emptyActive ? "Dana tertahan" : "Dibayar"}</dt>
          <dd className="mt-0.5 text-[clamp(11px,3.4vw,14px)] font-semibold text-foreground wrap-anywhere">{formatRupiah(netPaid)}</dd>
        </div>
        <div className="px-3 py-3">
          <dt className="text-[11px] text-muted-foreground">{emptyActive ? "Wajib refund" : "Sisa"}</dt>
          <dd className={`mt-0.5 text-[clamp(11px,3.4vw,14px)] font-semibold wrap-anywhere ${emptyActive ? "text-destructive" : order.outstanding_amount > 0 && order.status !== "cancelled" ? "text-keep" : "text-ready"}`}>
            {emptyActive ? formatRupiah(refundDue) : formatRupiah(order.status === "cancelled" ? 0 : order.outstanding_amount)}
          </dd>
        </div>
      </dl>
      <div className="grid gap-1.5 px-4 py-3 text-[13px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Pembayaran</span>
          <strong key={order.payment_status} className={`app-count font-medium ${emptyActive ? "text-destructive" : order.payment_status === "paid" ? "text-ready" : "text-keep"}`}>
            {emptyActive ? "Perlu refund / pembatalan" : `${payments[order.payment_status]} · ${paymentMethods[order.payment_method]}`}
          </strong>
        </div>
        {order.has_unknown_price && !emptyActive && (
          <p className="text-xs text-keep">Total sementara (harga Sinergi belum lengkap)</p>
        )}
        {order.amount_refunded > 0 && (
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Total refund</span>
            <span className="tabular-nums">{formatRupiah(order.amount_refunded)}</span>
          </div>
        )}
        {(order.compensation_amount ?? 0) > 0 && (
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Kompensasi, tidak ditagih ulang</span>
            <span className="tabular-nums">{formatRupiah(order.compensation_amount ?? 0)}</span>
          </div>
        )}
        {emptyActive && (
          <p className="text-xs text-muted-foreground">Tidak ada barang aktif. Selesaikan pengembalian dana pelanggan dan pembatalan; pesanan tidak dapat ditambah atau dibayar lagi.</p>
        )}
        {emptyActive && refundDue > 0 && (
          <div className="flex justify-between gap-2 font-semibold text-destructive">
            <span>Sisa kewajiban refund</span>
            <span className="tabular-nums">{formatRupiah(refundDue)}</span>
          </div>
        )}
        {editable && (
          <div className="flex flex-wrap justify-between gap-2">
            <span className="text-muted-foreground">{order.keep_extension_count > 0 ? "Batas Pending" : "Batas Keep"}</span>
            <span className={`tabular-nums ${expired ? "font-medium text-destructive" : "text-foreground"}`}>{orderDate.format(order.keep_until * 1000)} WIB</span>
          </div>
        )}
        {editable && order.keep_extension_count > 0 && (
          <p className="text-xs text-muted-foreground">Pending sudah dipakai. Cutoff awal {orderDate.format(order.keep_initial_until * 1000)} WIB.</p>
        )}
        {expired && (
          <p className="text-xs font-medium text-destructive">{order.keep_extension_count > 0 ? "Pending lewat batas." : "Keep lewat batas."} Stok masih direservasi, tidak dibatalkan otomatis.</p>
        )}
      </div>
    </InsetGroup>

    {canSendOrderTotal(order) && (
      <Button type="button" variant="secondary" aria-haspopup="dialog" className="h-12 rounded-full font-semibold"
        disabled={!canPreview} onClick={() => setPreview(order)}>
        <ReceiptText aria-hidden="true" className="size-4" /> {order.has_unknown_price ? "Lengkapi harga untuk kirim totalan" : "Kirim totalan ke pelanggan"}
      </Button>
    )}

    <section>
      <SectionLabel
        action={editable ? (
          <Button variant="ghost" className="h-11 rounded-full px-3 text-xs font-medium" nativeButton={false} render={<a href={`#/pesanan/${order.id}/tambah`} />}>
            <Plus aria-hidden="true" className="size-3.5" /> Tambah
          </Button>
        ) : undefined}
      >
        <span className="inline-flex items-baseline">
          <span>Barang sendiri (</span><QuantityValue value={catalogNumber.format(ownQuantity)} scale="group" /><span>)</span>
        </span>
      </SectionLabel>
      {active && order.items.length > 0 && (
        ownRemainingPcs > 0
          ? <p className="mb-2 px-1 text-xs font-medium text-keep">Belum disiapkan {ownRemainingPcs} pcs{ownPreparedPcs > 0 && <span className="text-ready"> · sudah disiapkan {ownPreparedPcs} pcs</span>}</p>
          : <p className="mb-2 px-1 text-xs font-medium text-ready">Semua barang sendiri sudah disiapkan</p>
      )}
      <StockMutationError error={itemMutation.error} uncertain={itemMutation.retryOnly} />
      {itemMutation.retryOnly && <Button className={`mb-2 ${actionClass}`} onClick={itemMutation.retry}>Coba lagi</Button>}
      {itemMutation.conflict && <div role="alert" className="mb-2 grid gap-2 rounded-[14px] border border-border/80 bg-card p-3.5 text-sm text-keep">
        <p>Pesanan berubah di perangkat lain. Periksa kembali barangnya sebelum melanjutkan.</p>
        <Button className={actionClass} onClick={itemMutation.reset}>Tinjau ulang</Button>
      </div>}
      {order.items.length === 0 ? (
        <InsetGroup>
          <p className="px-4 py-3.5 text-sm text-muted-foreground">Tidak ada barang stok sendiri pada pesanan ini.</p>
        </InsetGroup>
      ) : (
        <InsetGroup>
          {pendingItems.length > 0 && <ul className="divide-y divide-border/70">{pendingItems.map(renderItem)}</ul>}
          {doneItems.length > 0 && (pendingItems.length > 0 && active
            ? <details>
                <summary className="app-control flex min-h-11 cursor-pointer items-center px-4 text-xs font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  Sudah disiapkan sebelumnya ({preparedPcs(doneItems)} pcs)
                </summary>
                <ul className="divide-y divide-border/70 border-t border-border/70">{doneItems.map(renderItem)}</ul>
              </details>
            : <ul className="divide-y divide-border/70">{doneItems.map(renderItem)}</ul>)}
        </InsetGroup>
      )}
      {active && order.items.length > 0 && netPaid > 0 && (
        <p className="mt-2 px-1 text-xs text-muted-foreground">
          Mengurangi barang yang sudah dibayar mewajibkan refund kelebihan dana pada transaksi yang sama.
        </p>
      )}
    </section>

    <section>
      <SectionLabel
        action={editable ? (
          <Button variant="ghost" className="h-11 rounded-full px-3 text-xs font-medium" nativeButton={false}
            render={<a href={`#/sinergi?pesanan=${order.id}`} />}>
            <Plus aria-hidden="true" className="size-3.5" /> Tambah
          </Button>
        ) : undefined}
      >
        <span className="inline-flex items-baseline">
          <span>Barang Sinergi (</span><QuantityValue value={catalogNumber.format(order.synergy_quantity)} scale="group" /><span>)</span>
        </span>
      </SectionLabel>
      {order.synergy_items.length === 0 ? (
        <InsetGroup>
          <p className="px-4 py-3.5 text-sm text-muted-foreground">
            Belum ada barang toko lain pada pesanan ini. Barang Sinergi tidak mengurangi stok sendiri.
          </p>
        </InsetGroup>
      ) : (
        <div className="grid gap-2.5">
          {order.synergy_items.map((item) => <SynergyItemCard key={item.id} item={item} hideCustomerLink />)}
        </div>
      )}
      {order.has_unknown_price && (
        <p role="status" className="mt-2 rounded-[14px] border border-border/80 bg-card px-4 py-3 text-sm text-keep">
          Harga share belum lengkap. Lengkapi harga dulu sebelum totalan atau pembayaran.
        </p>
      )}
    </section>

    <section>
      <SectionLabel
        action={editable ? (
          <Button type="button" variant="ghost" className="h-11 rounded-full px-3 text-xs font-medium" onClick={() => choose("edit_info")}>
            <Pencil aria-hidden="true" className="size-3.5" /> Edit info
          </Button>
        ) : undefined}
      >
        Informasi pengiriman & rincian
      </SectionLabel>
      <InsetGroup>
        <dl className="divide-y divide-border/70 text-[13.5px]">
          <Pair label="Penerimaan" value={deliveries[order.channel]} />
          <Pair label="Jadwal" value={fulfillmentLabel(order.fulfillment_at)} />
          {order.status === "completed" && <Pair label="Serah terima" value={order.handed_over_at ? fulfillmentLabel(order.handed_over_at) : "Waktu tidak tercatat"} />}
          {order.delivery_address && <Pair label="Alamat" value={order.delivery_address} />}
          {order.notes && <Pair label="Catatan" value={order.notes} />}
          <Pair label="Dicatat untuk" value={orderOwnerName(order.owner)} />
          <Pair label="Subtotal" value={formatRupiah(order.subtotal)} tabular />
          <Pair label="Ongkir" value={formatRupiah(order.shipping_fee)} tabular />
          <div className="flex justify-between gap-3 px-4 py-3 text-[15px] font-semibold">
            <dt className="shrink-0 text-foreground">{emptyActive ? "Ongkir tercatat" : "Total"}</dt>
            <dd className="text-right tabular-nums">{formatRupiah(order.total_amount)}</dd>
          </div>
        </dl>
      </InsetGroup>
    </section>

    <div className="grid gap-2">
      {!emptyActive && order.status !== "cancelled" && order.outstanding_amount > 0 && !order.has_unknown_price &&
        <Button className="h-[50px] rounded-full text-[15px] font-semibold" onClick={() => choose("pay")}>
          Catat pembayaran {formatRupiah(order.outstanding_amount)}
        </Button>}
      {!emptyActive && order.status === "keep" && (
        <Button variant={order.outstanding_amount > 0 ? "secondary" : "default"} className="h-12 rounded-full font-semibold" onClick={() => choose("prepare")}>
          Tandai siap
        </Button>
      )}
      {!emptyActive && order.status === "prepared" && (
        unpaid ? (
          <p role="status" className="rounded-[14px] border border-border/80 bg-card px-4 py-3 text-sm text-keep">
            Pesanan wajib lunas sebelum serah terima. Catat pembayaran terlebih dahulu.
          </p>
        ) : (
          <Button className="h-[50px] rounded-full text-[15px] font-semibold" onClick={() => choose("complete")}>
            Selesaikan serah terima
          </Button>
        )
      )}
      {editable && order.keep_extension_count === 0 && (
        <Button variant="secondary" className={actionClass} onClick={() => choose("extend_keep")}>
          Pending sampai {orderDate.format(pendingDeadline(order.keep_initial_until || order.keep_until) * 1000)} WIB
        </Button>
      )}
      {order.status !== "cancelled" && netPaid > 0 && (
        <Button variant="secondary" className={actionClass} onClick={() => choose("refund")}>
          Refund sebagian / penuh
        </Button>
      )}
      {canUndoHandover(order) && (
        <Button variant="secondary" className={actionClass} onClick={() => choose("undo_handover")}>
          Koreksi salah serah terima
        </Button>
      )}
      {active && (
        <Button variant="ghost" className={`${actionClass} text-destructive`} onClick={() => choose("cancel")}>
          {emptyActive ? "Selesaikan pembatalan dan refund" : "Batalkan keep"}
        </Button>
      )}
    </div>

    <section>
      <SectionLabel>Histori pembayaran</SectionLabel>
      {order.payments.length ? (
        <InsetGroup as="ul" ariaLabel="Histori pembayaran">
          {order.payments.map((payment) => (
            <li key={payment.id} className="grid gap-0.5 px-4 py-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-medium text-foreground">{payment.kind === "refund" ? "Refund" : "Pembayaran"} · {payment.account_label}</span>
                <span className={`font-semibold tabular-nums ${payment.kind === "refund" ? "text-destructive" : "text-ready"}`}>
                  {payment.kind === "refund" ? "-" : "+"}{formatRupiah(payment.amount)}
                </span>
              </div>
              <span className="text-xs text-muted-foreground">
                {payment.method === "cash" ? "Tunai" : payment.method === "transfer" ? "Transfer" : "Metode tidak diketahui"}
                {payment.is_historical ? " · Waktu estimasi (histori lama)" : ""}
                {payment.reference ? ` · Ref ${payment.reference}` : ""}
                {" · "}{orderDate.format(payment.created_at * 1000)} WIB
              </span>
              {payment.reason && <span className="text-xs text-muted-foreground wrap-anywhere">{payment.reason}</span>}
            </li>
          ))}
        </InsetGroup>
      ) : (
        <InsetGroup>
          <p className="px-4 py-3.5 text-sm text-muted-foreground">Belum ada pembayaran tercatat.</p>
        </InsetGroup>
      )}
    </section>

    <section>
      <SectionLabel>Aktivitas pesanan</SectionLabel>
      <InsetGroup as="ul" ariaLabel="Aktivitas pesanan">
        {order.events.map((event, index) => (
          <li key={`${event.kind}/${event.created_at}/${index}`} className="px-4 py-3 text-sm">
            <span className="font-medium text-foreground">{eventLabels[event.kind] ?? event.kind}</span>
            {event.detail && <span className="mt-0.5 block whitespace-pre-wrap wrap-anywhere text-xs text-muted-foreground">{event.detail}</span>}
            <span className="mt-0.5 block text-[11px] text-muted-foreground tabular-nums">{orderDate.format(event.created_at * 1000)} WIB</span>
          </li>
        ))}
      </InsetGroup>
    </section>

    {preview && <OrderTotalSheet order={order} onClose={() => setPreview(undefined)} />}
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

function Pair({ label, value, tabular }: { label: string; value: string; tabular?: boolean }) {
  return <div className="flex justify-between gap-3 px-4 py-3"><dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className={`text-right text-foreground whitespace-pre-wrap wrap-anywhere ${tabular ? "tabular-nums" : ""}`}>{value}</dd></div>;
}

function useOrderSheet(latest: OrderDetail, retryLoad: OrderView["retryLoad"], onSaved: () => void, isDirty: (order: OrderDetail) => boolean) {
  const [order, setOrder] = useState(latest);
  const mutation = useOrderWrite(onSaved, isDirty(order), [], onSaved);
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
    <p>{isRefundOnly(order) ? "Perlu refund / pembatalan" : `${statuses[order.status]} · ${payments[order.payment_status]}`} · {order.synergy_quantity > 0
      ? `Total ${order.quantity} pcs (Sendiri ${order.quantity - order.synergy_quantity} · Sinergi ${order.synergy_quantity})`
      : `${order.quantity} pcs`}</p>
    <strong className="tabular-nums">{isRefundOnly(order) ? `Sisa kewajiban refund ${formatRupiah(order.refund_due ?? 0)}` : `Total ${formatRupiah(order.total_amount)}${order.outstanding_amount > 0 ? ` · Sisa ${formatRupiah(order.outstanding_amount)}` : ""}`}</strong>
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
        <InsetGroup>
          <dl className="divide-y divide-border/70 text-[13px]">
            <Pair label="Penerimaan" value={deliveries[order.channel]} />
            <Pair label="Jadwal" value={fulfillmentLabel(order.fulfillment_at)} />
            {order.delivery_address && <Pair label="Alamat" value={order.delivery_address} />}
            <Pair label="Ongkir" value={formatRupiah(order.shipping_fee)} tabular />
            <Pair label="Catatan" value={order.notes || "—"} />
          </dl>
        </InsetGroup>
        {children}
        {onReview && <Button className={actionClass} onClick={onReview}>Tinjau ulang</Button>}
      </>}
      <Button className={actionClass} variant="secondary" onClick={() => discardAndRun(onClose)}>Kembali ke pesanan</Button>
    </div>
  </InventorySheet>;
}

function isActive(order: OrderDetail) {
  return (order.status === "keep" || order.status === "prepared") && !isRefundOnly(order);
}

function ReduceItemSheet({ order: latest, retryLoad, item: original, onCancelOrder, onClose }: OrderView & {
  item: OrderItem;
  onCancelOrder: () => void;
  onClose: () => void;
}) {
  const [rawQty, setRawQty] = useState("1");
  const [rows, setRows] = useState<PaymentEntryDraft[]>([{ account_id: 0, amount: "", reference: "" }]);
  const [refundReason, setRefundReason] = useState("Pengurangan barang");
  const { order, mutation, stale, review } = useOrderSheet(latest, retryLoad, () => {
    emitToast({
      title: "Jumlah barang diperbarui",
      detail: `${orderItemName(original)} (${original.size}) · Pesanan ${orderNumber(latest.id)}`,
    });
    onClose();
  }, () => rawQty !== "1" || rows.some((row) => row.account_id || row.amount || row.reference));

  const match = (entry: OrderItem) => entry.id === original.id && entry.variant_id === original.variant_id && entry.unit_price === original.unit_price;
  const item = order.items.find(match) ?? original;
  const current = latest.items.find(match);
  if (stale) return <ReviewOrder order={latest} retryLoad={retryLoad} onClose={onClose}
    onReview={isActive(latest) && current ? review : undefined}>
    <p className="text-sm">{orderItemName(item)} · {item.size} · {current ? `${current.quantity} pcs tersisa` : "Barang sudah dihapus"}</p>
  </ReviewOrder>;
  const parsed = /^\d+$/.test(rawQty.trim()) ? Number(rawQty.trim()) : undefined;
  const qtyInvalid = parsed === undefined || parsed < 1 || parsed > item.quantity;
  const emptiesOrder = !qtyInvalid && order.quantity - parsed <= 0;
  const netPaid = order.amount_paid - order.amount_refunded;
  const requiredRefund = qtyInvalid || emptiesOrder ? 0
    : Math.max(0, netPaid - (order.total_amount - parsed * item.unit_price));
  const paymentError = requiredRefund > 0
    ? paymentDraftError(rows, requiredRefund, { requireReference: true }) ?? (!refundReason.trim() ? "Alasan refund wajib diisi." : undefined)
    : undefined;
  return (
    <InventorySheet title="Kurangi barang" dismissible={!mutation.busy && !mutation.retryOnly} beforeClose={mutation.confirmDiscard} onClose={onClose}>
      <div className="mt-3 grid gap-3">
        <p className="text-sm text-muted-foreground">
          {orderItemName(item)} (Ukuran {item.size}) — saat ini {item.quantity} pcs
        </p>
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
            {!qtyInvalid && !emptiesOrder && requiredRefund > 0 && <>
              <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">
                Kelebihan bayar {formatRupiah(requiredRefund)} wajib direfund pada transaksi yang sama.
              </p>
              <PaymentEntries label="Sumber refund" target={requiredRefund} rows={rows} onChange={setRows}
                disabled={mutation.busy || mutation.retryOnly} requireReference />
              <Field label="Alasan refund">
                <input className={fieldClass} maxLength={300} value={refundReason} disabled={mutation.busy || mutation.retryOnly}
                  onChange={(e) => setRefundReason(e.currentTarget.value)} />
              </Field>
              {paymentError && <p role="alert" className="text-sm text-destructive">{paymentError}</p>}
            </>}
        </>
        <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} pending={mutation.busy} pendingLabel="Menyimpan perubahan pesanan…" />
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className={actionClass} onClick={() => discardAndRun(onClose)} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
          <Button type="button" variant="destructive" className={actionClass}
            disabled={mutation.busy || (!mutation.retryOnly && (qtyInvalid || emptiesOrder || !!paymentError))}
            onClick={mutation.retryOnly ? mutation.retry : () => mutation.send(`/api/orders/${order.id}/actions`, {
              action: "reduce_item",
              item_id: item.id,
              remove_quantity: parsed,
              payments: requiredRefund > 0 ? toPaymentEntries(rows) : undefined,
              refund_reason: requiredRefund > 0 ? refundReason.trim() : undefined,
              expected_revision: order.revision,
            })}>
            {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : parsed === item.quantity ? "Hapus item" : "Kurangi"}
          </Button>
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
  const isPaid = order.amount_paid - order.amount_refunded > 0;
  const parsedFee = channel === "btc" ? 0 : parseShippingFee(fee);
  const parsedSchedule = scheduleChange(order.fulfillment_at, fulfillment);
  const nextAddress = channel === "btc" ? "" : address.trim();
  const changed = channel !== order.channel || nextAddress !== order.delivery_address || parsedFee !== order.shipping_fee ||
    notes.trim() !== order.notes || parsedSchedule !== undefined;
  function validate() {
    if (channel !== "btc" && !nextAddress) return "Alamat penerimaan wajib diisi.";
    if (parsedFee === undefined) return "Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000.";
    if (isPaid && parsedFee !== order.shipping_fee) return "Ongkir tidak dapat diubah setelah ada pembayaran.";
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
            <Field label={isPaid ? "Ongkir (Rp, terkunci setelah pembayaran)" : "Ongkir (Rp)"}>
              <input type="text" inputMode="numeric" className={fieldClass} value={fee} disabled={isPaid || mutation.busy || mutation.retryOnly}
                onChange={(e) => setDraft({ ...draft, fee: e.currentTarget.value })} />
            </Field>
          </>
        )}
        <Field label="Jadwal penerimaan (WIB)">
          <input type="datetime-local" className={fieldClass} value={fulfillment} disabled={mutation.busy || mutation.retryOnly}
            onChange={(e) => setDraft({ ...draft, fulfillment: e.currentTarget.value })} />
        </Field>
        {order.keep_extension_count > 0 && parsedSchedule != null && (
          <p className="text-xs text-muted-foreground">
            Pending sudah dipakai. Koreksi jam atau pindah ke tanggal batas awal atau Pending tidak menambah waktu.
            Jika memilih tanggal lain, batas Pending dihitung ulang sehari setelah batas Keep baru.
          </p>
        )}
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
  const netPaid = latest.amount_paid - latest.amount_refunded;
  const initialTarget = action === "pay" ? latest.outstanding_amount : netPaid;
  const initialAmount = initialTarget > 0 ? String(initialTarget) : "";
  const [initialReference] = useState(() => (action === "refund" || action === "cancel" ? `refund-${latest.id}-${Date.now()}` : ""));
  const [rows, setRows] = useState<PaymentEntryDraft[]>(() => [{
    account_id: 0,
    amount: initialAmount,
    reference: initialReference,
  }]);
  const defaultRefundReason = action === "cancel" ? "Pembatalan pesanan" : "";
  const [reason, setReason] = useState("");
  const [refundReason, setRefundReason] = useState(defaultRefundReason);
  const [refundKind, setRefundKind] = useState<OrderAction["refund_kind"]>();
  const successLabels: Partial<Record<OrderAction["action"], string>> = {
    pay: "Pembayaran dicatat",
    refund: "Refund dicatat",
    prepare: "Barang ditandai siap",
    complete: "Serah terima selesai", undo_handover: "Serah terima dikoreksi",
    cancel: "Keep dibatalkan", extend_keep: "Pending Keep dicatat",
    add_items: "Barang ditambahkan",
  };
  const { order, mutation, stale, review } = useOrderSheet(latest, retryLoad, () => {
    emitToast({ title: successLabels[action] ?? "Perubahan disimpan", detail: `Pesanan ${orderNumber(latest.id)}` });
    onClose();
  }, () => !!reason || !!refundKind || refundReason !== defaultRefundReason
    || rows.length > 1
    || rows.some((row) => row.account_id !== 0 || row.amount !== initialAmount || row.reference !== initialReference));
  if (stale) {
    const available = action === "pay" ? latest.status !== "cancelled" && latest.outstanding_amount > 0
      : action === "refund" ? latest.status !== "cancelled" && latest.amount_paid - latest.amount_refunded > 0
        : action === "prepare" ? isActive(latest) && latest.status === "keep"
          : action === "complete" ? isActive(latest) && latest.status === "prepared" && latest.outstanding_amount <= 0
            : action === "undo_handover" ? canUndoHandover(latest)
            : action === "extend_keep" ? isActive(latest) && latest.keep_extension_count === 0
              : action === "cancel" ? latest.status === "keep" || latest.status === "prepared" : isActive(latest);
    return <ReviewOrder order={latest} retryLoad={retryLoad} onClose={onClose} onReview={available ? review : undefined}>
      <ul className="text-sm">{latest.items.map((item) => <li key={item.id} className="wrap-anywhere">
        {orderItemName(item)} · {item.size} × {item.quantity}
      </li>)}</ul>
    </ReviewOrder>;
  }
  const total = order.total_amount;
  const currentNetPaid = order.amount_paid - order.amount_refunded;
  const needsRefund = action === "cancel" && currentNetPaid > 0;
  const blockedUnpaidComplete = action === "complete" && order.outstanding_amount > 0;
  const paymentTarget = action === "pay" ? order.outstanding_amount : currentNetPaid;
  // Refund sebagian setelah lunas dan diserahkan: niatnya tidak terlihat dari nominal.
  const needsRefundKind = action === "refund" && order.status === "completed" && order.outstanding_amount <= 0
    && toPaymentEntries(rows).reduce((sum, row) => sum + row.amount, 0) < currentNetPaid;
  const paymentError = action === "pay"
    ? paymentDraftError(rows, paymentTarget)
    : action === "refund"
      ? paymentDraftError(rows, paymentTarget, { exact: false, requireReference: true })
        ?? (needsRefundKind && !refundKind ? "Pilih jenis refund." : undefined)
        ?? (!refundReason.trim() ? "Alasan refund wajib diisi." : undefined)
      : action === "undo_handover"
        ? (!reason.trim() ? "Alasan koreksi wajib diisi." : undefined)
        : needsRefund
        ? paymentDraftError(rows, paymentTarget, { requireReference: true })
          ?? (!refundReason.trim() ? "Alasan refund wajib diisi." : undefined)
        : undefined;
  const titles: Partial<Record<OrderAction["action"], string>> = {
    pay: "Catat pembayaran", refund: "Refund dana", prepare: "Tandai barang siap", complete: "Konfirmasi serah terima", undo_handover: "Koreksi salah serah terima",
    cancel: "Batalkan keep pesanan?", add_items: "Tambah barang", extend_keep: "Pending Keep satu kali?",
  };
  return <InventorySheet centered={action === "cancel"} title={titles[action] ?? "Konfirmasi"} dismissible={!mutation.busy && !mutation.retryOnly} beforeClose={mutation.confirmDiscard} onClose={onClose}>
    <div className="mt-3 grid gap-3">
      <OrderSummary order={order} />
      {action === "pay" && <>
        <p className="text-sm">Sisa tagihan <strong>{formatRupiah(order.outstanding_amount)}</strong> harus dicatat lunas sekaligus, boleh kombinasi tunai dan transfer.</p>
        <PaymentEntries label="Penerima pembayaran" target={paymentTarget} rows={rows} onChange={setRows}
          disabled={mutation.busy || mutation.retryOnly} />
      </>}
      {action === "refund" && <>
        <p className="text-sm">
          Dana diterima bersih {formatRupiah(currentNetPaid)}. Refund sebagian atau penuh dicatat sebagai histori baru;
          stok tidak berubah otomatis{order.status === "completed" ? " karena barang sudah diserahkan" : ""}.
        </p>
        <PaymentEntries label="Sumber refund" target={paymentTarget} rows={rows} onChange={setRows}
          disabled={mutation.busy || mutation.retryOnly} requireReference />
        {needsRefundKind && <div role="group" aria-label="Jenis refund" className="grid gap-2">
          {([
            { kind: "compensation", title: "Kompensasi", detail: "Barang tetap di pelanggan. Tagihan tetap lunas dan setoran toko tidak berubah." },
            { kind: "correction", title: "Koreksi pembayaran", detail: "Sisa tagihan dibuka lagi dan setoran toko menunggu sampai lunas." },
          ] as const).map(({ kind, title, detail }) => (
            <button key={kind} type="button" aria-pressed={refundKind === kind} disabled={mutation.busy || mutation.retryOnly}
              className="min-h-11 rounded-search border border-border bg-card px-3 py-2.5 text-left text-sm disabled:opacity-60 aria-pressed:border-primary aria-pressed:bg-secondary"
              onClick={() => setRefundKind(kind)}>
              <span className="font-semibold">{title}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{detail}</span>
            </button>
          ))}
        </div>}
        <Field label="Alasan refund">
          <textarea className={fieldClass} maxLength={300} rows={1} value={refundReason}
            disabled={mutation.busy || mutation.retryOnly} onChange={(e) => setRefundReason(e.currentTarget.value)} />
        </Field>
      </>}
      {action === "undo_handover" && <>
        <p className="text-sm">Gunakan hanya jika barang sebenarnya <strong>belum diserahkan</strong> dan pembayaran salah sudah direfund penuh. Pesanan kembali Siap diserahkan, belum lunas dengan tagihan {formatRupiah(total)}. Histori pembayaran tetap tersimpan, saldo kas tidak berubah.</p>
        <p className="text-sm text-keep">Stok fisik dan Keep masing-masing kembali {order.quantity} pcs; stok Ready tidak berubah. Koreksi ditolak jika stok sudah berubah setelah serah terima.</p>
        <Field label="Alasan koreksi">
          <textarea className={fieldClass} maxLength={300} rows={2} value={reason}
            placeholder="Contoh: barang belum diserahkan, salah input" disabled={mutation.busy || mutation.retryOnly}
            onChange={(event) => setReason(event.currentTarget.value)} />
        </Field>
      </>}
      {action === "extend_keep" && (
        <p className="text-sm">
          Batas Keep berubah dari {orderDate.format(order.keep_until * 1000)} WIB menjadi Pending sampai{" "}
          <strong>{orderDate.format(pendingDeadline(order.keep_initial_until || order.keep_until) * 1000)} WIB</strong>.
          Pending hanya bisa dipakai satu kali.{" "}
          {order.fulfillment_at > 0
            ? <>Jadwal ambil/kirim bergeser satu hari ke <strong>{fulfillmentLabel(order.fulfillment_at + 86_400)}</strong>.</>
            : "Pesanan tetap tanpa jadwal."}
        </p>
      )}
      {action === "cancel" && <>
        <p className="text-sm">{isRefundOnly(order) ? "Tidak ada stok aktif. Selesaikan pengembalian dana dan tutup pesanan." : "Stok Keep yang belum diserahkan kembali menjadi Ready."}</p>
        <Field label="Alasan pembatalan (opsional)"><textarea className={fieldClass} placeholder="Contoh: pelanggan batal ambil" maxLength={300} rows={1}
          value={reason} disabled={mutation.busy || mutation.retryOnly} onChange={(event) => setReason(event.currentTarget.value)} /></Field>
        {needsRefund && <>
          <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">
            Dana bersih {formatRupiah(currentNetPaid)} wajib direfund pada transaksi pembatalan yang sama.
          </p>
          <PaymentEntries label="Sumber refund" target={paymentTarget} rows={rows} onChange={setRows}
            disabled={mutation.busy || mutation.retryOnly} requireReference />
          <Field label="Alasan refund">
            <input className={fieldClass} maxLength={300} value={refundReason}
              disabled={mutation.busy || mutation.retryOnly} onChange={(e) => setRefundReason(e.currentTarget.value)} />
          </Field>
        </>}
      </>}
      {action === "complete" && (
        blockedUnpaidComplete ? (
          <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm text-keep">
            <p><strong>Sisa tagihan {formatRupiah(order.outstanding_amount)}.</strong> Serah terima hanya dapat diselesaikan setelah lunas.</p>
            <Button type="button" className={actionClass} onClick={() => discardAndRun(() => onSwitchAction("pay"))}>
              Catat pembayaran
            </Button>
          </div>
        ) : (
          <p className="text-sm">
            {order.quantity - order.synergy_quantity > 0 && (
              <span>{order.quantity - order.synergy_quantity} pcs barang sendiri akan dikurangi dari stok fisik dan Keep.</span>
            )}
            {order.quantity - order.synergy_quantity > 0 && order.synergy_quantity > 0 && " "}
            {order.synergy_quantity > 0 && (
              <span>{order.synergy_quantity} pcs barang Sinergi ditandai diserahkan (tanpa mengurangi stok sendiri).</span>
            )}
          </p>
        )
      )}
      {paymentError && <p role="alert" className="text-sm text-destructive">{paymentError}</p>}
      <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} pending={mutation.busy} pendingLabel="Memproses tindakan pesanan…" />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" className={actionClass} onClick={() => discardAndRun(onClose)} disabled={mutation.busy || mutation.retryOnly}>Kembali</Button>
        {!blockedUnpaidComplete && (
          <Button variant={action === "cancel" || action === "refund" ? "destructive" : "default"} className={actionClass}
            disabled={mutation.busy || (!mutation.retryOnly && !!paymentError)}
            onClick={mutation.retryOnly ? mutation.retry : () => mutation.send(`/api/orders/${order.id}/actions`, {
              action,
              reason,
              payments: action === "pay" || action === "refund" || needsRefund ? toPaymentEntries(rows) : undefined,
              refund_reason: action === "refund" || needsRefund ? refundReason.trim() : undefined,
              refund_kind: needsRefundKind ? refundKind : undefined,
              expected_revision: order.revision,
              confirmed_total: action === "pay" || action === "undo_handover" || needsRefund ? total : undefined,
            })}>
            {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi"
              : action === "cancel" ? "Batalkan keep"
              : action === "extend_keep" ? "Ya, Pending"
              : action === "pay" ? "Catat lunas"
              : action === "refund" ? "Catat refund"
              : action === "undo_handover" ? "Koreksi pesanan" : "Konfirmasi"}
          </Button>
        )}
      </div>
    </div>
  </InventorySheet>;
}
