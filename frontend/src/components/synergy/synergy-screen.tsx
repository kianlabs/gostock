import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  bulkDeduction, fetchPartnerStores, fetchSynergyItems, partnerStoresKey, synergyKey,
  updatePartnerStore, type SynergyItem, type SynergyView,
} from "@/api/synergy";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { parseRupiahAmount } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { UNCERTAIN_MESSAGE, useUncertainMutation } from "@/lib/use-uncertain-mutation";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { QuickEntry } from "./quick-entry";
import { SettlementPanel } from "./settlement-panel";
import { SynergyItemCard } from "./synergy-item-card";

type Tab = "entry" | SynergyView | "rekap";

const tabs: { id: Tab; label: string }[] = [
  { id: "entry", label: "Entry cepat" },
  { id: "active", label: "Aktif" },
  { id: "pickup", label: "Ambil per toko" },
  { id: "pending", label: "Pending" },
  { id: "returns", label: "Retur" },
  { id: "history", label: "Riwayat" },
  { id: "rekap", label: "Toko & rekap" },
];

export function SynergyScreen({ params }: { params: URLSearchParams }) {
  const existingOrderId = Number(params.get("pesanan")) || undefined;
  const [tab, setTab] = useState<Tab>(existingOrderId || params.get("tab") === "entry" ? "entry" : "active");
  const [storeFilter, setStoreFilter] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkValue, setBulkValue] = useState("10000");

  const stores = useQuery({
    queryKey: [...partnerStoresKey, "all"],
    queryFn: ({ signal }) => fetchPartnerStores(true, signal),
  });
  const view = tab !== "entry" && tab !== "rekap" ? tab : undefined;
  const items = useInfiniteQuery({
    queryKey: [...synergyKey, "items", view, storeFilter],
    queryFn: ({ signal, pageParam }) => fetchSynergyItems(view!, storeFilter, signal, pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: !!view,
  });
  const allItems = useMemo(() => items.data?.pages.flatMap((page) => page.items) ?? [], [items.data]);
  const itemsTotal = items.data?.pages[0]?.total ?? allItems.length;
  const grouped = useMemo(() => {
    const groups = new Map<string, SynergyItem[]>();
    for (const item of allItems) {
      const group = groups.get(item.store_name) ?? [];
      group.push(item);
      groups.set(item.store_name, group);
    }
    return [...groups.entries()];
  }, [allItems]);

  const bulk = useUncertainMutation({
    mutationFn: ({ payload, key }: { payload: { itemIds: number[]; deduction: number }; key: string }) =>
      bulkDeduction(payload.itemIds, payload.deduction, key),
    invalidate: [synergyKey, partnerStoresKey],
    onSuccess: () => {
      setSelected(new Set());
      emitToast({ title: "Potongan massal diterapkan" });
    },
  });
  useDraftGuard(bulk.locked, UNCERTAIN_MESSAGE);
  const toggleStore = useUncertainMutation({
    mutationFn: ({ payload }: { payload: { id: number; archived: boolean }; key: string }) =>
      updatePartnerStore(payload.id, { archived: payload.archived }),
    invalidate: [partnerStoresKey],
    onSuccess: (store) => {
      emitToast({ title: store.archived ? "Toko diarsipkan" : "Toko diaktifkan kembali", detail: store.name });
    },
  });
  const [rekapStoreId, setRekapStoreId] = useState(0);
  const rekapStore = stores.data?.stores.find((store) => store.id === rekapStoreId)
    ?? stores.data?.stores.find((store) => !store.archived);

  return <AppLayout navigation={{ activeTab: "orders" }}>
    <ScreenHeader title="Sinergi Toko" back="#/beranda"
      subtitle="Barang toko lain, checklist ambil, retur, dan settlement" />
    <div className="mb-4 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Tampilan Sinergi">
      {tabs.map(({ id, label }) => (
        <Button key={id} type="button" role="tab" aria-selected={tab === id}
          variant={tab === id ? "default" : "secondary"}
          className="h-11 shrink-0 rounded-full px-4"
          disabled={bulk.locked || toggleStore.locked}
          onClick={() => { setTab(id); setSelected(new Set()); }}>
          {label}
        </Button>
      ))}
    </div>

    {tab === "entry" && <QuickEntry existingOrderId={existingOrderId} />}

    {view && <div className="grid gap-3">
      <Field label="Filter toko asal">
        <select className={fieldClass} value={storeFilter} disabled={bulk.locked}
          onChange={(event) => setStoreFilter(Number(event.currentTarget.value))}>
          <option value={0}>Semua toko</option>
          {(stores.data?.stores ?? []).map((store) => (
            <option key={store.id} value={store.id}>{store.name}{store.archived ? " (arsip)" : ""}</option>
          ))}
        </select>
      </Field>
      {view === "pickup" && <p className="text-sm text-muted-foreground">
        Checklist ambil dikelompokkan per toko asal, termasuk barang batal yang tetap harus diambil untuk dikembalikan.
      </p>}
      {view === "pending" && <p className="text-sm text-muted-foreground">
        Barang pada pesanan yang memakai Pending satu kali atau sudah lewat batas Keep 15.00 WIB.
      </p>}
      {items.isPending ? <CatalogState status={{ kind: "loading" }} />
        : items.isError && allItems.length === 0 ? <CatalogState status={{ kind: "error", message: "Barang Sinergi gagal dimuat.", onRetry: () => { void items.refetch(); } }} />
        : allItems.length === 0
          ? <p className="rounded-motif bg-card p-4 text-sm text-muted-foreground">Tidak ada barang pada tampilan ini.</p>
          : <>
            {view === "active" && <div className="grid gap-2 rounded-motif bg-card p-3">
              <p className="text-sm font-semibold">Potongan massal</p>
              <p className="text-xs text-muted-foreground">Centang barang, isi potongan per pcs, lalu terapkan. Bawaan umum Rp10.000/pcs.</p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-40 flex-1">
                  <Field label="Potongan / pcs (Rp)">
                    <input className={fieldClass} inputMode="numeric" value={bulkValue} disabled={bulk.locked}
                      onChange={(event) => setBulkValue(event.currentTarget.value)} />
                  </Field>
                </div>
                <Button type="button" className="h-11 rounded-full px-4"
                  disabled={selected.size === 0 || bulk.locked
                    || (bulkValue.trim() !== "0" && parseRupiahAmount(bulkValue) === undefined)}
                  onClick={() => bulk.send({
                    itemIds: [...selected],
                    deduction: bulkValue.trim() === "0" ? 0 : parseRupiahAmount(bulkValue)!,
                  })}>
                  Terapkan ke {selected.size} barang
                </Button>
              </div>
              <UncertainFeedback error={bulk.error} busy={bulk.busy} retryOnly={bulk.retryOnly} onRetry={bulk.retry} />
            </div>}
            <p className="text-xs text-muted-foreground tabular-nums">
              Menampilkan {allItems.length} dari {itemsTotal} barang
              {allItems.length < itemsTotal && ` · sisa ${itemsTotal - allItems.length}`}
            </p>
            {grouped.map(([storeName, group]) => <section key={storeName} className="grid gap-2">
              <h2 className="font-semibold">{storeName} <span className="text-sm font-normal text-muted-foreground">· {group.length} baris</span></h2>
              {group.map((item) => <SynergyItemCard key={item.id} item={item}
                disabled={bulk.locked}
                selectable={view === "active"}
                selected={selected.has(item.id)}
                onSelect={(checked) => setSelected((current) => {
                  const next = new Set(current);
                  if (checked) next.add(item.id); else next.delete(item.id);
                  return next;
                })} />)}
            </section>)}
            {items.hasNextPage && (
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                disabled={items.isFetchingNextPage || bulk.locked}
                onClick={() => { void items.fetchNextPage(); }}>
                {items.isFetchingNextPage ? "Memuat…" : `Muat lagi (sisa ${itemsTotal - allItems.length})`}
              </Button>
            )}
            {items.isFetchNextPageError && (
              <p role="alert" className="text-sm text-destructive">Halaman berikut gagal dimuat. Tekan Muat lagi untuk mencoba lagi.</p>
            )}
          </>}
    </div>}

    {tab === "rekap" && <div className="grid gap-4">
      {stores.isPending ? <CatalogState status={{ kind: "loading" }} />
        : stores.isError ? <CatalogState status={{ kind: "error", message: "Daftar toko gagal dimuat.", onRetry: () => { void stores.refetch(); } }} />
        : stores.data.stores.length === 0
          ? <p className="rounded-motif bg-card p-4 text-sm text-muted-foreground">
              Belum ada toko asal. Tambahkan lewat tab Entry cepat.
            </p>
          : <>
            <ul className="grid divide-y divide-border rounded-motif bg-card px-3">
              {stores.data.stores.map((store) => <li key={store.id} className={`grid gap-1 py-3 ${store.archived ? "opacity-60" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold wrap-anywhere">{store.name}{store.archived ? " · Arsip" : ""}</p>
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" className="h-11 rounded-full px-3 text-xs"
                      onClick={() => setRekapStoreId(store.id)}>Lihat rekap</Button>
                    <Button type="button" variant="ghost" className="h-11 rounded-full px-3 text-xs"
                      disabled={toggleStore.locked}
                      onClick={() => toggleStore.send({ id: store.id, archived: !store.archived })}>
                      {store.archived ? "Aktifkan" : "Arsipkan"}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Aktif {store.active_items} baris · Eligible {store.eligible_items} baris ({formatRupiah(store.eligible_due)})
                  {" · "}Kredit {formatRupiah(store.credit_balance)}
                </p>
              </li>)}
            </ul>
            <UncertainFeedback error={toggleStore.error} busy={toggleStore.busy} retryOnly={toggleStore.retryOnly} onRetry={toggleStore.retry} />
            {rekapStore && <SettlementPanel key={rekapStore.id} store={rekapStore} />}
          </>}
    </div>}
  </AppLayout>;
}
