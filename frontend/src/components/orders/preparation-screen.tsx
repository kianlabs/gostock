import { orderItemName } from "@/api/orders";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { deliveries, fetchPreparation, orderNumber, ordersKey, type Delivery, type PreparationRow } from "@/api/orders";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockMutationError } from "@/components/inventory/stock-controls";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, panelClass, RefetchErrorBanner, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { replaceHashParams } from "@/lib/utils";
import { OrderThumbnail } from "./orders-screen";
import { PickingByMotif } from "./picking-by-motif";
import { fulfillmentLabel, preparationGroupKey, scheduleDateLabel } from "./order-schedule";
import { isItemPrepared, isNewItem, preparedPcs, splitPreparedItems, unpreparedPcs } from "./order-preparation";
import { ItemPreparedCheckbox, NewItemBadge } from "./prepared-items";
import { useOrderWrite } from "./use-order-write";
import { useWibDay } from "./use-wib-day";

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

  const day = useWibDay();
  const result = useInfiniteQuery({
    queryKey: [...ordersKey, "preparation", channel, hidePrepared ? "pending" : "all", day],
    queryFn: ({ pageParam, signal }) => fetchPreparation(channel, pageParam, hidePrepared, signal),
    initialPageParam: "",
    getNextPageParam: (page) => page.next || undefined,
  });
  const mutation = useOrderWrite();
  const [target, setTarget] = useState<number>();
  const summary = result.data?.pages[0];
  const allGroups = result.data?.pages.flatMap((page) => page.orders) ?? [];
  const groups = hidePrepared ? allGroups.filter((order) => order.status === "keep") : allGroups;
  const loadedPcs = groups.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0);
  const totalOrders = summary?.total_orders ?? 0;
  const totalPcs = summary?.total_pcs ?? 0;
  const readyOrders = summary?.prepared_orders ?? 0;
  const readyPcs = summary?.prepared_pcs ?? 0;
  const byDate = new Map<string, PreparationRow[]>();
  for (const order of groups) {
    const key = preparationGroupKey(order);
    const entries = byDate.get(key) ?? [];
    entries.push(order);
    byDate.set(key, entries);
  }
  for (const entries of byDate.values()) {
    entries.sort((a, b) => Number(a.status === "prepared") - Number(b.status === "prepared"));
  }
  const dateTotals = [...(summary?.groups ?? [])];
  const known = new Set(dateTotals.map((item) => item.key));
  const partialKeys = new Set<string>();
  for (const [key, entries] of byDate) {
    if (!known.has(key)) {
      dateTotals.push({ key, count: entries.length, quantity: entries.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0) });
      partialKeys.add(key);
    }
  }
  const toggleItem = (order: PreparationRow, item: PreparationRow["items"][number]) => {
    setTarget(order.id);
    mutation.send(`/api/orders/${order.id}/actions`, {
      action: "set_item_prepared", item_id: item.id,
      prepared: !isItemPrepared(item), expected_revision: order.revision,
    });
  };
  const renderItem = (order: PreparationRow, item: PreparationRow["items"][number]) => {
    const done = isItemPrepared(item);
    return <li key={item.id} className={`flex items-center gap-2 py-2 ${done ? "opacity-60" : ""}`}>
      <ItemPreparedCheckbox checked={done} disabled={mutation.busy || mutation.retryOnly || mutation.conflict}
        label={`${done ? "Batalkan siap" : "Tandai siap"} ${orderItemName(item)} ukuran ${item.size}`}
        onToggle={() => toggleItem(order, item)} />
      <OrderThumbnail url={item.photo_url} />
      <p className="min-w-0 flex-1 text-sm wrap-anywhere">
        <span className="flex flex-wrap items-center gap-2">{orderItemName(item)}{isNewItem(item, order.created_at) && <NewItemBadge />}</span>
        <span className="block text-muted-foreground">Ukuran {item.size}{done ? " · Sudah disiapkan" : ""}</span>
      </p>
      <strong className="text-info">{item.quantity} pcs</strong>
    </li>;
  };
  const renderOrders = (subset: PreparationRow[]) => groupBy === "motifs" ? <PickingByMotif orders={subset} /> : <ul className="app-list-enter grid gap-3">
    {subset.map((order) => {
      const { pending, done } = splitPreparedItems(order.items);
      const remaining = unpreparedPcs(order.items);
      const ready = preparedPcs(order.items);
      return <li key={order.id} className={panelClass}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-semibold">{order.customer_name} · {orderNumber(order.id)}</h3>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${order.status === "prepared" ? "bg-ready/15 text-ready" : "bg-keep/15 text-keep"}`}>
          {order.status === "prepared" ? "Siap" : "Belum siap"}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">{deliveries[order.channel]} · {fulfillmentLabel(order.fulfillment_at)}</p>
      {order.delivery_address && <p className="text-sm text-muted-foreground wrap-anywhere">{order.delivery_address}</p>}
      {remaining > 0
        ? <p className="mt-1 text-sm font-semibold text-keep">Belum disiapkan {remaining} pcs{ready > 0 && <span className="text-ready"> · sudah disiapkan {ready} pcs</span>}</p>
        : order.status === "prepared"
          ? <p className="mt-1 text-sm font-semibold text-ready">Semua barang sudah disiapkan</p>
          : <p className="mt-1 text-sm font-semibold text-info">{order.items.length === 0 ? "Menunggu barang Sinergi" : "Barang sendiri sudah disiapkan · menunggu barang Sinergi"}</p>}
      {pending.length > 0 && <ul className="my-2 divide-y divide-border">{pending.map((item) => renderItem(order, item))}</ul>}
      {done.length > 0 && (pending.length > 0
        ? <details className="my-2">
            <summary className="app-control flex min-h-11 cursor-pointer items-center rounded-search text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Sudah disiapkan sebelumnya ({preparedPcs(done)} pcs)
            </summary>
            <ul className="divide-y divide-border">{done.map((item) => renderItem(order, item))}</ul>
          </details>
        : <ul className="my-2 divide-y divide-border">{done.map((item) => renderItem(order, item))}</ul>)}
      <div className="flex flex-wrap justify-between gap-1">
        {order.status === "keep" ? <Button className={actionClass} disabled={mutation.busy || mutation.retryOnly || mutation.conflict}
          onClick={() => { setTarget(order.id); mutation.send(`/api/orders/${order.id}/actions`, { action: "prepare", expected_revision: order.revision }); }}>
          {mutation.busy && target === order.id ? "Menyimpan…" : ready > 0 ? "Tandai semua siap" : "Tandai siap"}
        </Button> : <p className="flex min-h-11 items-center text-sm text-ready">Sudah disiapkan</p>}
        <Button variant="ghost" className={actionClass} nativeButton={false} render={<a href={`#/pesanan/${order.id}`} />}>Lihat pesanan</Button>
      </div>
    </li>;
    })}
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
    {totalOrders > 0 && <div className="my-5 grid gap-1 px-3 text-xs tabular-nums">
      <p className="flex flex-wrap justify-between gap-1">
        <span>{totalOrders} pesanan · {totalPcs} pcs · {allGroups.length} dimuat · {loadedPcs} pcs dimuat</span>
        <span className="text-ready">{readyOrders}/{totalOrders} pesanan · {readyPcs}/{totalPcs} pcs siap</span>
      </p>
      <progress aria-label="Barang siap dari seluruh pesanan terfilter" value={readyPcs} max={totalPcs} className="h-1.5 w-full accent-ready" />
    </div>}
    <div role="group" aria-label="Kelompokkan daftar ambil" className="mb-3 grid grid-cols-2 gap-1 rounded-search bg-card p-1">
      <Button className="h-11 whitespace-normal rounded-photo px-2" variant={groupBy === "motifs" ? "secondary" : "ghost"} aria-pressed={groupBy === "motifs"} onClick={() => { setGroupBy("motifs"); updateHash({ group: "motifs" }); }}>Model &amp; motif</Button>
      <Button className="h-11 whitespace-normal rounded-photo px-2" variant={groupBy === "orders" ? "secondary" : "ghost"} aria-pressed={groupBy === "orders"} onClick={() => { setGroupBy("orders"); updateHash({ group: "orders" }); }}>Pesanan pelanggan</Button>
    </div>
    <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} />
    {mutation.retryOnly && target && <Button className={actionClass} onClick={mutation.retry}>Coba lagi · {orderNumber(target)}</Button>}
    {mutation.conflict && target && <div role="alert" className="my-2 grid gap-2 text-sm text-keep">
      <p>Periksa kembali barang pesanan {orderNumber(target)} sebelum melanjutkan.</p>
      <Button className={actionClass} disabled={result.isError || result.isFetching} onClick={mutation.reset}>Tinjau ulang</Button>
    </div>}
    {result.isError && result.data && <RefetchErrorBanner message="Daftar persiapan gagal diperbarui." onRetry={() => { void result.refetch(); }} />}
    {result.isPending ? <CatalogState status={{ kind: "loading" }} /> : result.isError && !result.data ? <CatalogState status={{
      kind: "error", message: "Daftar persiapan gagal dimuat.", onRetry: () => { void result.refetch(); },
    }} /> : !groups.length ? <CatalogState status={{
      kind: "empty",
      message: result.hasNextPage
        ? "Halaman ini tidak memuat pesanan yang belum siap. Muat lagi untuk melihat halaman berikutnya."
        : hidePrepared && totalOrders === 0
          ? "Semua pesanan sudah disiapkan."
          : "Belum ada barang yang perlu disiapkan.",
      action: !channel && !hidePrepared ? { label: "Lihat pesanan", onClick: () => { window.location.hash = "/pesanan"; } } : undefined,
    }} /> :
      <div className="grid gap-4">
        {dateTotals.map((item) => <section key={item.key} className="grid gap-2">
          <h2 className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-semibold">
            <span>{item.key === "unscheduled" ? "Belum dijadwalkan" : scheduleDateLabel(item.key.slice(5))}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{item.count} pesanan · {item.quantity} pcs{partialKeys.has(item.key) ? " (dimuat)" : ""}</span>
          </h2>
          {renderOrders(byDate.get(item.key) ?? [])}
        </section>)}
      </div>}
    {result.hasNextPage && <Button className={`mt-3 w-full ${actionClass}`} variant="secondary" disabled={result.isFetchingNextPage}
      onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
  </AppLayout>;
}
