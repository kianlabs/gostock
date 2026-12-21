import { orderItemName } from "@/api/orders";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { deliveries, fetchPreparation, orderDate, orderNumber, ordersKey, type Delivery, type PreparationRow } from "@/api/orders";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockMutationError } from "@/components/inventory/stock-controls";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { replaceHashParams } from "@/lib/utils";
import { OrderThumbnail } from "./orders-screen";
import { PickingByMotif } from "./picking-by-motif";
import { preparationGroupKey, scheduleDateLabel } from "./order-schedule";
import { useOrderWrite } from "./use-order-write";

function readPrepParams() {
  const query = window.location.hash.split("?")[1] ?? "";
  return new URLSearchParams(query);
}

export function PreparationScreen({ params }: { params?: URLSearchParams }) {
  const paramKey = params?.toString() ?? "";
  const [prevParamKey, setPrevParamKey] = useState(paramKey);
  const [groupBy, setGroupBy] = useState<"orders" | "motifs">(() => ((params ?? readPrepParams()).get("group") === "motifs" ? "motifs" : "orders"));
  const [channel, setChannel] = useState<Delivery | "">(() => {
    const raw = (params ?? readPrepParams()).get("channel");
    return raw === "btc" || raw === "courier" || raw === "direct" ? raw : "";
  });
  const [hidePrepared, setHidePrepared] = useState(() => (params ?? readPrepParams()).get("pending") === "1");

  if (paramKey !== prevParamKey) {
    setPrevParamKey(paramKey);
    const incoming = new URLSearchParams(paramKey);
    const nextGroup = incoming.get("group") === "motifs" ? "motifs" : "orders";
    const rawChannel = incoming.get("channel");
    const nextChannel: Delivery | "" = rawChannel === "btc" || rawChannel === "courier" || rawChannel === "direct" ? rawChannel : "";
    const nextHide = incoming.get("pending") === "1";
    setGroupBy(nextGroup);
    setChannel(nextChannel);
    setHidePrepared(nextHide);
  }

  function updateHash(next: Partial<{ group: "orders" | "motifs"; channel: Delivery | ""; pending: boolean }>) {
    const g = next.group ?? groupBy;
    const c = next.channel ?? channel;
    const p = next.pending ?? hidePrepared;
    replaceHashParams("/siapkan", {
      group: g === "motifs" ? "motifs" : "",
      channel: c,
      pending: p ? "1" : "",
    });
  }

  const result = useInfiniteQuery({
    queryKey: [...ordersKey, "preparation", channel],
    queryFn: ({ pageParam, signal }) => fetchPreparation(channel, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (page) => page.next || undefined,
  });
  const mutation = useOrderWrite();
  const [target, setTarget] = useState<number>();
  const allGroups = result.data?.pages.flatMap((page) => page.orders) ?? [];
  const groups = hidePrepared ? allGroups.filter((order) => order.status === "keep") : allGroups;
  const total = allGroups.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0);
  const ready = allGroups.filter((order) => order.status === "prepared").reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0);
  const byDate = new Map<string, PreparationRow[]>();
  for (const order of groups) {
    const key = preparationGroupKey(order);
    const entries = byDate.get(key) ?? [];
    entries.push(order);
    byDate.set(key, entries);
  }
  const dateTotals = hidePrepared ? [] : [...(result.data?.pages[0]?.groups ?? [])];
  const known = new Set(dateTotals.map((item) => item.key));
  for (const [key, entries] of byDate) {
    if (!known.has(key)) dateTotals.push({ key, count: entries.length, quantity: entries.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0) });
  }
  const partial = hidePrepared || !!result.hasNextPage;
  const renderOrders = (subset: PreparationRow[]) => groupBy === "motifs" ? <PickingByMotif orders={subset} /> : <ul className="app-list-enter grid gap-3">
    {subset.map((order) => <li key={order.id} className={panelClass}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-semibold">{order.customer_name} · {orderNumber(order.id)}</h3>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${order.status === "prepared" ? "bg-ready/15 text-ready" : "bg-keep/15 text-keep"}`}>
          {order.status === "prepared" ? "Siap" : "Belum siap"}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">{deliveries[order.channel]} · {orderDate.format(order.fulfillment_at * 1000)} WIB</p>
      {order.delivery_address && <p className="text-sm text-muted-foreground wrap-anywhere">{order.delivery_address}</p>}
      <ul className="my-2 divide-y divide-border">{order.items.map((item) => <li key={item.id} className="flex items-center gap-2 py-2">
        <OrderThumbnail url={item.photo_url} /><p className="min-w-0 flex-1 text-sm wrap-anywhere">{orderItemName(item)}<span className="block text-muted-foreground">Ukuran {item.size}</span></p>
        <strong className="text-info">{item.quantity} pcs</strong>
      </li>)}</ul>
      <div className="flex flex-wrap justify-between gap-1">
        {order.status === "keep" ? <Button className={actionClass} disabled={mutation.busy || mutation.retryOnly || mutation.conflict}
          onClick={() => { setTarget(order.id); mutation.send(`/api/orders/${order.id}/actions`, { action: "prepare", expected_revision: order.revision }); }}>
          {mutation.busy && target === order.id ? "Menyimpan…" : "Tandai siap"}
        </Button> : <p className="flex min-h-11 items-center text-sm text-ready">Sudah disiapkan</p>}
        <Button variant="ghost" className={actionClass} nativeButton={false} render={<a href={`#/pesanan/${order.id}`} />}>Lihat pesanan</Button>
      </div>
    </li>)}
  </ul>;
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title="Siapkan barang" subtitle="Daftar ambil gudang" back="#/beranda" />
    <div className="mb-3 flex flex-wrap gap-1" role="group" aria-label="Cara penerimaan">
      {([["", "Semua"], ["btc", "Ambil BTC"], ["courier", "Ekspedisi"], ["direct", "Diantar"]] as const).map(([value, label]) =>
        <Button key={value} className="h-11 rounded-photo bg-card px-3 text-xs aria-pressed:bg-[#41464D]" variant="secondary"
          aria-pressed={channel === value} onClick={() => { setChannel(value); updateHash({ channel: value }); }}>{label}</Button>)}
      <Button className="h-11 rounded-photo bg-card px-3 text-xs aria-pressed:bg-[#41464D]" variant="secondary"
        aria-pressed={hidePrepared} onClick={() => { const next = !hidePrepared; setHidePrepared(next); updateHash({ pending: next }); }}>Belum siap saja</Button>
    </div>
    {total > 0 && <div className="my-5 grid gap-1 px-3 text-xs tabular-nums">
      <p className="flex flex-wrap justify-between gap-1">
        <span>{allGroups.length} pesanan{result.hasNextPage ? " dimuat" : ""} · {total} pcs total</span>
        <span className="text-ready">{ready} / {total} disiapkan</span>
      </p>
      <progress aria-label="Barang siap dari daftar yang dimuat" value={ready} max={total} className="h-1.5 w-full accent-ready" />
    </div>}
    <div role="group" aria-label="Kelompokkan daftar ambil" className="mb-3 grid grid-cols-2 gap-1 rounded-search bg-card p-1">
      <Button className="h-11 whitespace-normal rounded-photo px-2" variant={groupBy === "motifs" ? "secondary" : "ghost"} aria-pressed={groupBy === "motifs"} onClick={() => { setGroupBy("motifs"); updateHash({ group: "motifs" }); }}>Model &amp; motif</Button>
      <Button className="h-11 whitespace-normal rounded-photo px-2" variant={groupBy === "orders" ? "secondary" : "ghost"} aria-pressed={groupBy === "orders"} onClick={() => { setGroupBy("orders"); updateHash({ group: "orders" }); }}>Pesanan pelanggan</Button>
    </div>
    <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} />
    {mutation.retryOnly && target && <Button className={actionClass} onClick={mutation.retry}>Coba lagi · {orderNumber(target)}</Button>}
    {mutation.conflict && target && <div role="alert" className="my-2 grid gap-2 text-sm text-keep">
      <p>Periksa kembali barang pesanan {orderNumber(target)} sebelum menandai siap.</p>
      <Button className={actionClass} disabled={result.isError || result.isFetching} onClick={mutation.reset}>Tinjau ulang</Button>
    </div>}
    {result.isPending ? <CatalogState status={{ kind: "loading" }} /> : result.isError ? <CatalogState status={{
      kind: "error", message: "Daftar persiapan gagal dimuat.", onRetry: () => { void result.refetch(); },
    }} /> : !groups.length ? <CatalogState status={{
      kind: "empty",
      message: hidePrepared && allGroups.length
        ? (result.hasNextPage ? "Semua pesanan yang dimuat sudah siap." : "Semua pesanan sudah disiapkan.")
        : "Belum ada barang yang perlu disiapkan.",
      action: !channel && !hidePrepared ? { label: "Lihat pesanan", onClick: () => { window.location.hash = "/pesanan"; } } : undefined,
    }} /> :
      <div className="grid gap-4">
        {dateTotals.map((item) => <section key={item.key} className="grid gap-2">
          <h2 className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-semibold">
            <span>{item.key === "unscheduled" ? "Belum dijadwalkan" : scheduleDateLabel(item.key.slice(5))}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{item.count} pesanan · {item.quantity} pcs{partial ? " (dimuat)" : ""}</span>
          </h2>
          {renderOrders(byDate.get(item.key) ?? [])}
        </section>)}
      </div>}
    {result.hasNextPage && <Button className={`mt-3 w-full ${actionClass}`} variant="secondary" disabled={result.isFetchingNextPage}
      onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
  </AppLayout>;
}
