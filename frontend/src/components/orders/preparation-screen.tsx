import { orderItemName } from "@/api/orders";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { deliveries, fetchPreparation, orderNumber, ordersKey, type Delivery, type PreparationRow } from "@/api/orders";
import { fetchPartnerStores, fetchSynergyItems, partnerStoresKey, synergyKey } from "@/api/synergy";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockMutationError } from "@/components/inventory/stock-controls";
import { AppLayout } from "@/components/layout/app-layout";
import { QuantityValue, SectionLabel, SegmentedControl, StatusDot } from "@/components/layout/inset-ui";
import { actionClass, panelClass, RefetchErrorBanner, ScreenHeader } from "@/components/layout/mvp-ui";
import { SynergyItemCard } from "@/components/synergy/synergy-item-card";
import { Button } from "@/components/ui/button";
import { UNCERTAIN_MESSAGE, updateUncertainLocks, type UncertainLockReporter } from "@/lib/use-uncertain-mutation";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { getSectionReturnHash } from "@/lib/navigation";
import { replaceHashParams } from "@/lib/utils";
import { OrderThumbnail } from "./orders-screen";
import { PickingByMotif } from "./picking-by-motif";
import { fulfillmentLabel, preparationGroupKey, scheduleDateLabel } from "./order-schedule";
import {
  groupSynergyPickupByStore, isItemPrepared, isNewItem, ownStockPreparationOrders,
  preparedPcs, splitPreparedItems, unpreparedPcs,
} from "./order-preparation";
import { ItemPreparedCheckbox, NewItemBadge } from "./prepared-items";
import { useOrderWrite } from "./use-order-write";
import { useWibDay } from "./use-wib-day";

type PrepSource = "own" | "synergy";

function readPrepParams() {
  const query = window.location.hash.split("?")[1] ?? "";
  return new URLSearchParams(query);
}

export function PreparationScreen({ params }: { params?: URLSearchParams }) {
  const paramKey = params?.toString() ?? "";
  const [prevParamKey, setPrevParamKey] = useState(paramKey);
  const [source, setSource] = useState<PrepSource>(() => ((params ?? readPrepParams()).get("sumber") === "sinergi" ? "synergy" : "own"));
  const [groupBy, setGroupBy] = useState<"orders" | "motifs">(() => ((params ?? readPrepParams()).get("group") === "motifs" ? "motifs" : "orders"));
  const [channel, setChannel] = useState<Delivery | "">(() => {
    const raw = (params ?? readPrepParams()).get("channel");
    return raw === "btc" || raw === "courier" || raw === "direct" ? raw : "";
  });
  const [hidePrepared, setHidePrepared] = useState(() => (params ?? readPrepParams()).get("pending") === "1");
  const [openedStores, setOpenedStores] = useState<Record<number, boolean>>({});
  const [childLocks, setChildLocks] = useState<ReadonlySet<string>>(new Set());
  const reportLock = useCallback<UncertainLockReporter>((key, locked) => {
    setChildLocks((current) => updateUncertainLocks(current, key, locked));
  }, []);
  const synergyLocked = childLocks.size > 0;
  useDraftGuard(synergyLocked, UNCERTAIN_MESSAGE);

  if (paramKey !== prevParamKey && !synergyLocked) {
    setPrevParamKey(paramKey);
    const incoming = new URLSearchParams(paramKey);
    const nextSource: PrepSource = incoming.get("sumber") === "sinergi" ? "synergy" : "own";
    const nextGroup = incoming.get("group") === "motifs" ? "motifs" : "orders";
    const rawChannel = incoming.get("channel");
    const nextChannel: Delivery | "" = rawChannel === "btc" || rawChannel === "courier" || rawChannel === "direct" ? rawChannel : "";
    const nextHide = incoming.get("pending") === "1";
    setSource(nextSource);
    setGroupBy(nextGroup);
    setChannel(nextChannel);
    setHidePrepared(nextHide);
  }

  function updateHash(next: Partial<{ source: PrepSource; group: "orders" | "motifs"; channel: Delivery | ""; pending: boolean }>) {
    const s = next.source ?? source;
    const g = next.group ?? groupBy;
    const c = next.channel ?? channel;
    const p = next.pending ?? hidePrepared;
    replaceHashParams("/siapkan", {
      sumber: s === "synergy" ? "sinergi" : "",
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
  const stores = useQuery({
    queryKey: [...partnerStoresKey, "all"],
    queryFn: ({ signal }) => fetchPartnerStores(true, signal),
  });
  const synergyPickup = useInfiniteQuery({
    queryKey: [...synergyKey, "items", "pickup", 0],
    queryFn: ({ signal, pageParam }) => fetchSynergyItems("pickup", 0, signal, pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: !synergyLocked,
  });

  const mutation = useOrderWrite();
  const [target, setTarget] = useState<number>();
  const allLoaded = useMemo(() => result.data?.pages.flatMap((page) => page.orders) ?? [], [result.data]);
  const ownAll = useMemo(() => ownStockPreparationOrders(allLoaded, false), [allLoaded]);
  const groups = useMemo(() => ownStockPreparationOrders(allLoaded, hidePrepared), [allLoaded, hidePrepared]);

  const ownTotalPcs = useMemo(() => ownAll.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0), [ownAll]);
  const ownReadyPcs = useMemo(() => ownAll.reduce((sum, order) => sum + preparedPcs(order.items), 0), [ownAll]);
  const ownReadyOrders = useMemo(() => ownAll.filter((order) => unpreparedPcs(order.items) === 0).length, [ownAll]);
  const loadedPcs = useMemo(() => groups.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0), [groups]);

  const synergyItems = useMemo(() => synergyPickup.data?.pages.flatMap((page) => page.items) ?? [], [synergyPickup.data]);
  const synergyTotal = synergyPickup.data?.pages[0]?.total ?? synergyItems.length;
  const synergyGroups = useMemo(() => {
    const names = new Map((stores.data?.stores ?? []).map((store) => [store.id, store.name]));
    return groupSynergyPickupByStore(synergyItems, names);
  }, [synergyItems, stores.data]);

  const byDate = new Map<string, PreparationRow[]>();
  for (const order of groups) {
    const key = preparationGroupKey(order);
    const entries = byDate.get(key) ?? [];
    entries.push(order);
    byDate.set(key, entries);
  }
  for (const entries of byDate.values()) {
    entries.sort((a, b) => Number(unpreparedPcs(a.items) === 0) - Number(unpreparedPcs(b.items) === 0));
  }
  const dateSections = [...byDate.entries()].map(([key, entries]) => ({
    key,
    count: entries.length,
    quantity: entries.reduce((sum, order) => sum + order.items.reduce((pieces, item) => pieces + item.quantity, 0), 0),
    entries,
  }));

  const toggleItem = (order: PreparationRow, item: PreparationRow["items"][number]) => {
    setTarget(order.id);
    mutation.send(`/api/orders/${order.id}/actions`, {
      action: "set_item_prepared", item_id: item.id,
      prepared: !isItemPrepared(item), expected_revision: order.revision,
    });
  };
  const renderItem = (order: PreparationRow, item: PreparationRow["items"][number]) => {
    const done = isItemPrepared(item);
    return <li key={item.id} className="flex items-center gap-3 py-3">
      <ItemPreparedCheckbox checked={done} disabled={mutation.busy || mutation.retryOnly || mutation.conflict}
        label={`${done ? "Batalkan siap" : "Tandai siap"} ${orderItemName(item)} ukuran ${item.size}`}
        onToggle={() => toggleItem(order, item)} />
      <OrderThumbnail url={item.photo_url} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-foreground wrap-anywhere">
          {orderItemName(item)}{isNewItem(item, order.created_at) && <NewItemBadge />}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span className="font-medium text-foreground">Ukuran {item.size}</span>
          {done && <StatusDot tone="ready">Sudah disiapkan</StatusDot>}
        </div>
      </div>
      <QuantityValue
        value={catalogNumber.format(item.quantity)}
        scale="prep"
        tone={done ? "ready" : "foreground"}
        className="shrink-0 pl-1"
      />
    </li>;
  };
  const renderOrders = (subset: PreparationRow[]) => groupBy === "motifs" ? <PickingByMotif orders={subset} /> : <ul className="app-list-enter grid gap-3">
    {subset.map((order) => {
      const { pending, done } = splitPreparedItems(order.items);
      const remaining = unpreparedPcs(order.items);
      const ready = preparedPcs(order.items);
      const ownDone = remaining === 0;
      return <li key={order.id} className={panelClass}>
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-foreground">{order.customer_name} · {orderNumber(order.id)}</h3>
            <StatusDot tone={ownDone ? "ready" : "keep"} className="shrink-0">
              {ownDone ? "Stok sendiri siap" : "Belum siap"}
            </StatusDot>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{deliveries[order.channel]} · {fulfillmentLabel(order.fulfillment_at)}</p>
          {order.delivery_address && <p className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">{order.delivery_address}</p>}
          {remaining > 0
            ? <p className="mt-1.5 text-xs font-semibold text-keep">Belum disiapkan {remaining} pcs{ready > 0 && <span className="text-ready"> · sudah disiapkan {ready} pcs</span>}</p>
            : order.status === "prepared"
              ? <p className="mt-1.5 text-xs font-semibold text-ready">Semua barang sudah disiapkan</p>
              : <p className="mt-1.5 text-xs font-semibold text-info">Barang sendiri sudah siap · barang Sinergi ada di tab Toko Sinergi</p>}
          {pending.length > 0 && <ul className="my-2 divide-y divide-border/70">{pending.map((item) => renderItem(order, item))}</ul>}
          {done.length > 0 && (pending.length > 0
            ? <details className="my-2">
                <summary className="app-control flex min-h-11 cursor-pointer items-center rounded-search text-xs font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  Sudah disiapkan sebelumnya ({preparedPcs(done)} pcs)
                </summary>
                <ul className="divide-y divide-border/70">{done.map((item) => renderItem(order, item))}</ul>
              </details>
            : <ul className="my-2 divide-y divide-border/70">{done.map((item) => renderItem(order, item))}</ul>)}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5">
            {!ownDone ? <Button className={actionClass} disabled={mutation.busy || mutation.retryOnly || mutation.conflict}
              onClick={() => { setTarget(order.id); mutation.send(`/api/orders/${order.id}/actions`, { action: "prepare", expected_revision: order.revision }); }}>
              {mutation.busy && target === order.id ? "Menyimpan…" : ready > 0 ? "Tandai semua siap" : "Tandai siap"}
            </Button> : <p className="flex min-h-10 items-center text-xs font-medium text-ready">Stok sendiri siap</p>}
            <Button variant="ghost" className="h-11 rounded-full px-3 text-xs font-medium text-muted-foreground hover:text-foreground" nativeButton={false} render={<a href={`#/pesanan/${order.id}`} />}>Lihat pesanan</Button>
          </div>
      </li>;
    })}
  </ul>;

  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title="Siapkan barang" subtitle="Dipisah antara stok gudang sendiri dan toko Sinergi" back={getSectionReturnHash("siapkan", "#/beranda")} />
    <div role="tablist" aria-label="Sumber barang disiapkan" className="mb-4 grid grid-cols-2 gap-1 rounded-[12px] border border-border/80 bg-secondary/70 p-1 dark:border-border/50">
      <button type="button" role="tab" aria-selected={source === "own"} disabled={synergyLocked}
        className={`app-control h-11 rounded-[9px] px-2 text-[13.5px] font-semibold transition-colors disabled:opacity-50 ${source === "own" ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"}`}
        onClick={() => { setSource("own"); updateHash({ source: "own" }); }}>
        Stok sendiri{ownAll.length > 0 ? ` (${ownAll.length})` : ""}
      </button>
      <button type="button" role="tab" aria-selected={source === "synergy"} disabled={synergyLocked}
        className={`app-control h-11 rounded-[9px] px-2 text-[13.5px] font-semibold transition-colors disabled:opacity-50 ${source === "synergy" ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"}`}
        onClick={() => { setSource("synergy"); updateHash({ source: "synergy" }); }}>
        Toko Sinergi{synergyTotal > 0 ? ` (${synergyTotal})` : ""}
      </button>
    </div>

    {synergyLocked && (
      <p role="status" className="mb-3 rounded-[12px] border border-border/80 bg-card p-3 text-sm dark:border-border/50">
        Sedang menunggu hasil kiriman Sinergi. Perpindahan tab dikunci sebentar sampai hasilnya terkonfirmasi.
      </p>
    )}

    {source === "own" ? <>
      <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Cara penerimaan">
        {([["", "Semua"], ["btc", "Ambil BTC"], ["courier", "Ekspedisi"], ["direct", "Diantar"]] as const).map(([value, label]) =>
          <Button key={value}
            className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-4 text-xs font-medium text-foreground dark:border-border/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            variant="secondary" aria-pressed={channel === value} onClick={() => { setChannel(value); updateHash({ channel: value }); }}>{label}</Button>)}
        <Button
          className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-4 text-xs font-medium text-foreground dark:border-border/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          variant="secondary" aria-pressed={hidePrepared} onClick={() => { const next = !hidePrepared; setHidePrepared(next); updateHash({ pending: next }); }}>Belum siap saja</Button>
      </div>
      {ownAll.length > 0 && <div className={`my-3.5 px-4 py-3 text-xs tabular-nums ${panelClass}`}>
        <p className="flex flex-wrap justify-between gap-1">
          <span className="font-medium text-foreground">Stok sendiri: {groups.length} pesanan · {loadedPcs} pcs</span>
          <span className="font-medium text-ready">{ownReadyOrders}/{ownAll.length} pesanan · {ownReadyPcs}/{ownTotalPcs} pcs siap</span>
        </p>
        <progress aria-label="Barang stok sendiri siap" value={ownReadyPcs} max={Math.max(1, ownTotalPcs)} className="mt-2 h-1.5 w-full accent-ready" />
      </div>}
      <SegmentedControl
        className="mb-3.5"
        label="Kelompokkan daftar ambil"
        value={groupBy}
        options={[
          { id: "motifs", label: "Model & motif" },
          { id: "orders", label: "Pesanan pelanggan" },
        ]}
        onChange={(next) => { setGroupBy(next); updateHash({ group: next }); }}
      />
      <StockMutationError error={mutation.error} uncertain={mutation.retryOnly} />
      {mutation.retryOnly && target && <Button className={actionClass} onClick={mutation.retry}>Coba lagi · {orderNumber(target)}</Button>}
      {mutation.conflict && target && <div role="alert" className="my-2 grid gap-2 rounded-[14px] border border-border/80 bg-card p-3.5 text-sm text-keep">
        <p>Periksa kembali barang pesanan {orderNumber(target)} sebelum melanjutkan.</p>
        <Button className={actionClass} disabled={result.isError || result.isFetching} onClick={mutation.reset}>Tinjau ulang</Button>
      </div>}
      {result.isError && result.data && <RefetchErrorBanner message="Daftar persiapan gagal diperbarui." onRetry={() => { void result.refetch(); }} />}
      {result.isPending ? <CatalogState status={{ kind: "loading" }} /> : result.isError && !result.data ? <CatalogState status={{
        kind: "error", message: "Daftar persiapan gagal dimuat.", onRetry: () => { void result.refetch(); },
      }} /> : !groups.length ? <CatalogState status={{
        kind: "empty",
        message: result.hasNextPage
          ? "Halaman ini tidak memuat barang stok sendiri yang belum siap. Muat lagi untuk melihat halaman berikutnya."
          : hidePrepared && ownAll.length > 0
            ? "Semua barang stok sendiri sudah disiapkan."
            : synergyTotal > 0
              ? `Tidak ada barang stok sendiri yang perlu disiapkan. Ada ${synergyTotal} barang di tab Toko Sinergi.`
              : "Belum ada barang stok sendiri yang perlu disiapkan.",
        action: synergyTotal > 0
          ? { label: "Lihat Toko Sinergi", onClick: () => { setSource("synergy"); updateHash({ source: "synergy" }); } }
          : !channel && !hidePrepared
            ? { label: "Lihat pesanan", onClick: () => { window.location.hash = "/pesanan"; } }
            : undefined,
      }} /> :
        <div className="grid gap-4">
          {dateSections.map((section) => <section key={section.key} className="grid gap-1.5">
            <SectionLabel
              action={
                <span className="inline-flex items-baseline gap-2">
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">{section.count} pesanan</span>
                  <QuantityValue value={catalogNumber.format(section.quantity)} scale="group" />
                </span>
              }
            >
              {section.key === "unscheduled" ? "Belum dijadwalkan" : scheduleDateLabel(section.key.slice(5))}
            </SectionLabel>
            {renderOrders(section.entries)}
          </section>)}
        </div>}
      {result.hasNextPage && <Button className={`mt-3 w-full ${actionClass}`} variant="secondary" disabled={result.isFetchingNextPage}
        onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
    </> : <>
      {synergyPickup.isError && synergyPickup.data && (
        <RefetchErrorBanner message="Daftar ambil Toko Sinergi gagal diperbarui." onRetry={() => { void synergyPickup.refetch(); }} />
      )}
      {synergyPickup.isPending ? <CatalogState status={{ kind: "loading" }} />
        : synergyPickup.isError && !synergyPickup.data ? <CatalogState status={{
            kind: "error", message: "Daftar ambil Toko Sinergi gagal dimuat.", onRetry: () => { void synergyPickup.refetch(); },
          }} />
        : synergyGroups.length === 0 ? <CatalogState status={{
            kind: "empty",
            message: "Belum ada barang Toko Sinergi yang perlu diambil.",
            action: { label: "Buka Sinergi Toko", onClick: () => { window.location.hash = "/sinergi"; } },
          }} />
        : <div className="grid gap-2.5">
            <p className="px-1 text-xs text-muted-foreground tabular-nums">
              {synergyGroups.length} toko · {synergyTotal} barang perlu diambil — ketuk nama toko untuk membuka daftar.
            </p>
            {synergyGroups.map((group) => {
              const open = !!openedStores[group.storeId];
              return <section key={group.storeId} className="grid">
                <button type="button" aria-expanded={open}
                  className="app-control flex min-h-[60px] w-full items-center gap-3 rounded-[14px] border border-border/80 bg-card px-4 py-3 text-left dark:border-border/50"
                  onClick={() => setOpenedStores((current) => ({ ...current, [group.storeId]: !open }))}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-foreground wrap-anywhere">{group.storeName}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                      {group.items.length} barang perlu diambil
                    </span>
                  </span>
                  <QuantityValue value={catalogNumber.format(group.totalPcs)} scale="group" className="shrink-0" />
                  <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
                </button>
                <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
                  <div>
                    <ul className="ml-2.5 grid gap-2.5 border-l border-border/70 pt-2 pl-2.5">
                      {group.items.map((item) => (
                        <li key={item.id}>
                          <SynergyItemCard item={item} disabled={synergyLocked} onLockedChange={reportLock} />
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </section>;
            })}
            {synergyPickup.hasNextPage && (
              <Button className={`w-full ${actionClass}`} variant="secondary" disabled={synergyPickup.isFetchingNextPage}
                onClick={() => { void synergyPickup.fetchNextPage(); }}>Muat lagi</Button>
            )}
          </div>}
    </>}
  </AppLayout>;
}
