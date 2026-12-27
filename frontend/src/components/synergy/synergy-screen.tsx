import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { dailyReportKey } from "@/api/daily-report";
import { isInventoryConflict } from "@/api/inventory";
import {
  bulkDeduction, fetchPartnerStores, fetchSynergyItems, partnerStoresKey, synergyKey,
  updatePartnerStore, type SynergyItem, type SynergyView,
} from "@/api/synergy";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue, SectionLabel, StatusDot } from "@/components/layout/inset-ui";
import { Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { parseRupiahAmount } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import {
  UNCERTAIN_MESSAGE, updateUncertainLocks, useUncertainMutation, type UncertainLockReporter,
} from "@/lib/use-uncertain-mutation";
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

function isBulkEligible(item: SynergyItem): boolean {
  return item.settlement_status === "unsettled"
    && item.fulfillment_status !== "cancelled"
    && item.fulfillment_status !== "returned";
}

export function SynergyScreen({ params }: { params: URLSearchParams }) {
  const queryClient = useQueryClient();
  const paramKey = params.toString();
  const [prevParamKey, setPrevParamKey] = useState(paramKey);
  const routeOrderId = Number(params.get("pesanan")) || undefined;
  const routeTab: Tab = routeOrderId || params.get("tab") === "entry" ? "entry" : "active";
  const [tab, setTab] = useState<Tab>(routeTab);
  const [entryOrderId, setEntryOrderId] = useState<number | undefined>(routeOrderId);
  const [storeFilter, setStoreFilter] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkValue, setBulkValue] = useState("10000");

  const stores = useQuery({
    queryKey: [...partnerStoresKey, "all"],
    queryFn: ({ signal }) => fetchPartnerStores(true, signal),
  });

  const bulk = useUncertainMutation({
    mutationFn: ({ payload, key }: { payload: { itemIds: number[]; deduction: number; expected: (number | null)[] }; key: string }) =>
      bulkDeduction(payload.itemIds, payload.deduction, payload.expected, key).catch((error: unknown) => {
        if (isInventoryConflict(error)) void queryClient.invalidateQueries({ queryKey: synergyKey });
        throw error;
      }),
    persist: () => ({
      scope: "synergy:bulk-deduction",
      kindLabel: "Potongan massal Sinergi",
    }),
    invalidate: [synergyKey, partnerStoresKey, dailyReportKey],
    onSuccess: () => {
      setSelected(new Set());
      emitToast({ title: "Potongan massal diterapkan" });
    },
    onRecoveredCommit: () => {
      setSelected(new Set());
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
  useDraftGuard(toggleStore.locked, UNCERTAIN_MESSAGE);

  // Snapshot retry QuickEntry/kartu/settlement hidup di komponen anak.
  // Selama salah satunya belum pasti, tab, filter toko, Lihat rekap, dan
  // toggle toko dikunci agar anak itu tidak dilepas sebelum tombol
  // Coba lagi sempat dipakai. Kunci baru lepas setelah hasil diketahui.
  const [childLocks, setChildLocks] = useState<ReadonlySet<string>>(new Set());
  const reportLock = useCallback<UncertainLockReporter>((source, locked) => {
    setChildLocks((current) => updateUncertainLocks(current, source, locked));
  }, []);
  const navigationLocked = bulk.locked || toggleStore.locked || childLocks.size > 0;
  // Sinkronkan tab dan target pesanan hanya saat tidak terkunci uncertain agar
  // QuickEntry tidak pernah di-unmount sebelum snapshot retry selesai.
  if (paramKey !== prevParamKey && !navigationLocked) {
    setPrevParamKey(paramKey);
    setTab(routeTab);
    setEntryOrderId(routeOrderId);
    setSelected(new Set());
  }
  // Draft biasa (belum disubmit) dipisahkan dari kunci transaksi belum pasti (NEW14).
  const [childDirty, setChildDirty] = useState<ReadonlySet<string>>(new Set());
  const reportDirty = useCallback<UncertainLockReporter>((source, dirty) => {
    setChildDirty((current) => updateUncertainLocks(current, source, dirty));
  }, []);
  const hasOrdinaryDraft = childDirty.size > 0;
  useDraftGuard(hasOrdinaryDraft && !navigationLocked);

  async function confirmInternalSwitch(action: () => void) {
    if (navigationLocked) return;
    if (hasOrdinaryDraft) {
      const approved = await confirmAction(
        "Ada isian yang belum disimpan. Pindah tampilan akan membuang draft sementara tersebut.",
        {
          title: "Buang perubahan sementara?",
          confirmLabel: "Pindah & buang",
          cancelLabel: "Tetap di sini",
        },
      );
      if (!approved) return;
    }
    action();
  }

  const view = tab !== "entry" && tab !== "rekap" ? tab : undefined;
  const items = useInfiniteQuery({
    queryKey: [...synergyKey, "items", view, storeFilter],
    queryFn: ({ signal, pageParam }) => fetchSynergyItems(view!, storeFilter, signal, pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor || undefined,
    // Daftar dibekukan selama terkunci: refetch (fokus, invalidasi aksi
    // lain) bisa mengeluarkan kartu uncertain dari view dan membuang
    // snapshot retry-nya. Invalidasi tetap menandai stale, lalu daftar
    // dimuat ulang begitu kunci lepas.
    enabled: !!view && !navigationLocked,
  });
  const allItems = useMemo(() => items.data?.pages.flatMap((page) => page.items) ?? [], [items.data]);
  const itemsTotal = items.data?.pages[0]?.total ?? allItems.length;
  // Pangkas pilihan bulk yang sudah tidak eligible setelah refetch/perubahan status (P3).
  const eligibleIds = useMemo(() => new Set(allItems.filter(isBulkEligible).map((item) => item.id)), [allItems]);
  const selectedEligible = useMemo(() => [...selected].filter((id) => eligibleIds.has(id)), [selected, eligibleIds]);
  const grouped = useMemo(() => {
    // Kelompokkan berdasarkan store_id stabil agar rename toko tidak memecah
    // daftar dan dua toko dengan nama historis sama tidak tergabung (NEW17).
    const currentNames = new Map((stores.data?.stores ?? []).map((store) => [store.id, store.name]));
    const groups = new Map<number, { storeId: number; storeName: string; items: SynergyItem[] }>();
    for (const item of allItems) {
      const existing = groups.get(item.store_id);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(item.store_id, {
          storeId: item.store_id,
          storeName: currentNames.get(item.store_id) ?? item.store_name,
          items: [item],
        });
      }
    }
    return [...groups.values()];
  }, [allItems, stores.data]);

  const [rekapStoreId, setRekapStoreId] = useState(0);
  // Rekap dipin ke satu toko sejak pertama tampil. Tanpa pin, toggle
  // arsip/refetch daftar toko bisa mengganti toko bawaan dan melepas
  // panel settlement yang sedang uncertain.
  if (rekapStoreId === 0 && stores.data) {
    const first = stores.data.stores.find((store) => !store.archived) ?? stores.data.stores[0];
    if (first) setRekapStoreId(first.id);
  }
  const rekapStore = stores.data?.stores.find((store) => store.id === rekapStoreId)
    ?? stores.data?.stores.find((store) => !store.archived);

  return <AppLayout navigation={{ activeTab: "menu" }}>
    <ScreenHeader title="Sinergi Toko" back={getSectionReturnHash("sinergi", "#/beranda")}
      subtitle="Barang toko lain, checklist ambil, retur, dan settlement" />
    <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Tampilan Sinergi">
      {tabs.map(({ id, label }) => (
        <Button key={id} type="button" role="tab" aria-selected={tab === id}
          variant={tab === id ? "default" : "secondary"}
          className={`h-11 shrink-0 rounded-full px-4 text-xs font-medium ${tab === id ? "" : "border border-border/80 bg-card text-foreground dark:border-border/50"}`}
          disabled={navigationLocked}
          onClick={() => {
            if (tab === id) return;
            void confirmInternalSwitch(() => { setTab(id); setSelected(new Set()); });
          }}>
          {label}
        </Button>
      ))}
    </div>
    {navigationLocked && (
      <p role="status" className="mb-4 rounded-search bg-secondary p-3 text-sm">
        Sedang menunggu hasil kiriman. Tab, filter toko, dan rekap dikunci
        sebentar agar kiriman tidak hilang; bila muncul tombol Coba lagi,
        tekan tombol itu sampai hasilnya terkonfirmasi.
      </p>
    )}

    {tab === "entry" && <QuickEntry key={entryOrderId ?? "new"} existingOrderId={entryOrderId} onLockedChange={reportLock} onDirtyChange={reportDirty} />}

    {view && <div className="grid gap-3">
      <div className="flex items-center gap-2.5">
        <label htmlFor="synergy-store-filter" className="shrink-0 text-xs font-medium text-muted-foreground">Toko asal</label>
        <select id="synergy-store-filter" className={fieldClass} value={storeFilter} disabled={navigationLocked}
          onChange={(event) => {
            const nextStore = Number(event.currentTarget.value);
            if (nextStore === storeFilter) return;
            void confirmInternalSwitch(() => {
              setStoreFilter(nextStore);
              // Bersihkan pilihan bulk saat pindah filter toko agar ID tersembunyi
              // tidak ikut terproses diam-diam (NEW12).
              setSelected(new Set());
            });
          }}>
          <option value={0}>Semua toko</option>
          {(stores.data?.stores ?? []).map((store) => (
            <option key={store.id} value={store.id}>{store.name}{store.archived ? " (arsip)" : ""}</option>
          ))}
        </select>
      </div>
      {view === "pickup" && <p className="px-1 text-xs text-muted-foreground">
        Checklist ambil per toko asal, termasuk barang batal yang harus dikembalikan.
      </p>}
      {view === "pending" && <p className="px-1 text-xs text-muted-foreground">
        Barang pesanan Pending 1× atau lewat batas Keep 15.00 WIB.
      </p>}
      {items.isPending ? <CatalogState status={{ kind: "loading" }} />
        : items.isError && allItems.length === 0 ? <CatalogState status={{ kind: "error", message: "Barang Sinergi gagal dimuat.", onRetry: () => { void items.refetch(); } }} />
        : allItems.length === 0
          ? <p className="rounded-motif border border-border/80 bg-card p-4 text-sm text-muted-foreground dark:border-border/50">Tidak ada barang pada tampilan ini.</p>
          : <>
            {view === "active" && <details
              open={selectedEligible.length > 0 || bulk.locked || !!bulk.error}
              className="rounded-[14px] border border-border/80 bg-card px-4 py-1 dark:border-border/50"
            >
              <summary className="app-control flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-foreground">
                <span>Potongan massal</span>
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  {selectedEligible.length > 0 ? `${selectedEligible.length} dipilih` : "Opsional"}
                </span>
              </summary>
              <div className="grid gap-2.5 border-t border-border/70 pt-3 pb-3">
                <p className="text-xs text-muted-foreground">Centang barang di bawah, isi potongan per pcs, lalu terapkan. Bawaan umum Rp10.000/pcs.</p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-40 flex-1">
                    <Field label="Potongan / pcs (Rp)">
                      <input className={fieldClass} inputMode="numeric" value={bulkValue} disabled={navigationLocked}
                        onChange={(event) => setBulkValue(event.currentTarget.value)} />
                    </Field>
                  </div>
                  <Button type="button" className="h-11 rounded-full px-4 text-xs font-semibold"
                    disabled={selectedEligible.length === 0 || navigationLocked
                      || (bulkValue.trim() !== "0" && parseRupiahAmount(bulkValue) === undefined)}
                    onClick={() => bulk.send({
                      itemIds: selectedEligible,
                      expected: selectedEligible.map((id) => allItems.find((item) => item.id === id)?.deduction_per_pcs ?? null),
                      deduction: bulkValue.trim() === "0" ? 0 : parseRupiahAmount(bulkValue)!,
                    })}>
                    Terapkan ke {selectedEligible.length} barang
                  </Button>
                </div>
                <UncertainFeedback error={bulk.error} busy={bulk.busy} retryOnly={bulk.retryOnly} onRetry={bulk.retry} />
              </div>
            </details>}
            <p className="px-1 text-xs text-muted-foreground tabular-nums">
              Menampilkan {allItems.length} dari {itemsTotal} barang
              {allItems.length < itemsTotal && ` · sisa ${itemsTotal - allItems.length}`}
            </p>
            {grouped.map((group) => {
              const groupPcs = group.items.reduce((sum, item) => sum + item.quantity, 0);
              return <section key={group.storeId} className="grid gap-2">
                <SectionLabel
                  action={
                    <span className="inline-flex items-baseline gap-2">
                      <span className="text-xs font-normal text-muted-foreground tabular-nums">{group.items.length} baris</span>
                      <QuantityValue value={catalogNumber.format(groupPcs)} scale="group" />
                    </span>
                  }
                >
                  {group.storeName}
                </SectionLabel>
                {group.items.map((item) => <SynergyItemCard key={item.id} item={item}
                  disabled={navigationLocked}
                  onLockedChange={reportLock}
                  onDirtyChange={reportDirty}
                  selectable={view === "active" && isBulkEligible(item)}
                  selected={eligibleIds.has(item.id) && selected.has(item.id)}
                  onSelect={(checked) => setSelected((current) => {
                    const next = new Set(current);
                    if (checked && isBulkEligible(item)) next.add(item.id); else next.delete(item.id);
                    return next;
                  })} />)}
              </section>;
            })}
            {items.hasNextPage && (
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                disabled={items.isFetchingNextPage || navigationLocked}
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
      {/* Error refetch tidak boleh melepas panel settlement yang sedang
          uncertain; daftar lama tetap tampil selama datanya masih ada. */}
      {stores.isError && stores.data && (
        <p role="alert" className="rounded-search bg-destructive/10 p-3 text-sm text-destructive">
          Daftar toko gagal dimuat ulang; menampilkan data terakhir.
        </p>
      )}
      {stores.isPending && !stores.data ? <CatalogState status={{ kind: "loading" }} />
        : stores.isError && !stores.data ? <CatalogState status={{ kind: "error", message: "Daftar toko gagal dimuat.", onRetry: () => { void stores.refetch(); } }} />
        : !stores.data || stores.data.stores.length === 0
          ? <p className="rounded-motif bg-card p-4 text-sm text-muted-foreground">
              Belum ada toko asal. Tambahkan lewat tab Entry cepat.
            </p>
          : <>
            <InsetGroup as="ul" ariaLabel="Daftar toko Sinergi">
              {stores.data.stores.map((store) => <li key={store.id} className="grid gap-1.5 px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[15px] font-semibold text-foreground wrap-anywhere">{store.name}</p>
                    {store.archived && <StatusDot tone="muted">Arsip</StatusDot>}
                  </div>
                  <div className="flex gap-1.5">
                    <Button type="button" variant={rekapStoreId === store.id ? "default" : "secondary"} className="h-11 rounded-full px-3.5 text-xs font-medium"
                      disabled={navigationLocked}
                      onClick={() => {
                        if (rekapStoreId === store.id) return;
                        void confirmInternalSwitch(() => setRekapStoreId(store.id));
                      }}>Lihat rekap</Button>
                    <Button type="button" variant="ghost" className="h-11 rounded-full px-3.5 text-xs font-medium text-muted-foreground"
                      disabled={navigationLocked}
                      onClick={() => toggleStore.send({ id: store.id, archived: !store.archived })}>
                      {store.archived ? "Aktifkan" : "Arsipkan"}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Aktif {store.active_items} baris · Eligible {store.eligible_items} baris (
                  {store.eligible_overflow ? "melebihi batas aman" : formatRupiah(store.eligible_due)})
                  {" · "}Kredit {store.credit_overflow ? "melebihi batas aman" : formatRupiah(store.credit_balance)}
                </p>
              </li>)}
            </InsetGroup>
            <UncertainFeedback error={toggleStore.error} busy={toggleStore.busy} retryOnly={toggleStore.retryOnly} onRetry={toggleStore.retry} />
            {rekapStore && <SettlementPanel key={rekapStore.id} store={rekapStore}
              navigationLocked={navigationLocked} onLockedChange={reportLock} onDirtyChange={reportDirty} />}
          </>}
    </div>}
  </AppLayout>;
}
