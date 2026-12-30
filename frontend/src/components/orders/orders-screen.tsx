import { useDeferredValue, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Plus, Shirt } from "lucide-react";
import { dashboardKey, fetchDashboardSummary } from "@/api/dashboard";
import { deliveries, fetchOrders, orderDate, orderNumber, ordersKey, payments, paymentFilters, isRefundOnly, statuses, type Order } from "@/api/orders";
import { addWibDays, orderGroupKey, orderStoreGroups, scheduleDateLabel, wibDateValue } from "./order-schedule";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue, StatusDot, type SemanticTone } from "@/components/layout/inset-ui";
import { actionClass, Field, fieldClass, RefetchErrorBanner } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { replaceHashParams } from "@/lib/utils";
import { useOrderTime } from "./use-order-time";
import { useWibDay } from "./use-wib-day";

export function OrderThumbnail({ url, large }: { url?: string; large?: boolean }) {
  return <span className={`grid shrink-0 place-items-center overflow-hidden rounded-photo bg-secondary text-muted-foreground ${large ? "h-20 w-16" : "h-[60px] w-12"}`}>
    {url ? <img src={url} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <Shirt aria-hidden="true" className="size-5" />}
  </span>;
}

export function OrderCard({ order, now, showCustomer = true, onOpen }: { order: Order; now: number; showCustomer?: boolean; onOpen?: () => void }) {
  const refundOnly = isRefundOnly(order);
  const isActive = order.status === "keep" || order.status === "prepared";
  const overdue = !refundOnly && isActive && order.keep_until <= now;
  const isPending = !refundOnly && order.status === "keep" && order.keep_extension_count > 0;
  const statusLabel = refundOnly ? "Perlu refund / pembatalan"
    : overdue ? (order.keep_extension_count > 0 ? "Pending lewat batas" : "Keep lewat batas")
    : isPending ? "Pending"
    : statuses[order.status];
  const statusTone: SemanticTone = refundOnly || overdue ? "destructive"
    : order.status === "keep" ? "keep"
    : order.status === "prepared" ? "info"
    : order.status === "completed" ? "ready"
    : "muted";
  const storeGroups = orderStoreGroups(order);
  const paymentTone: SemanticTone = refundOnly ? "destructive"
    : order.payment_status === "paid" ? "ready"
    : order.payment_status === "refunded" ? "muted"
    : "keep";
  const paymentTextClass = paymentTone === "destructive" ? "text-destructive"
    : paymentTone === "ready" ? "text-ready"
    : paymentTone === "keep" ? "text-keep"
    : "text-muted-foreground";
  return <a href={`#/pesanan/${order.id}`} onClick={onOpen} className="app-control flex items-start gap-3 px-4 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
    <OrderThumbnail url={order.photo_url} />
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-x-2">
        <p className="truncate text-[15.5px] font-semibold text-foreground">{showCustomer ? order.customer_name : `Pesanan ${orderNumber(order.id)}`}</p>
        <p className="shrink-0 text-[15.5px] font-semibold text-foreground tabular-nums">{refundOnly ? formatRupiah(order.refund_due ?? 0) : formatRupiah(order.subtotal + order.shipping_fee)}</p>
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <QuantityValue value={catalogNumber.format(order.quantity)} scale="order" />
          <span className="text-[13px] text-muted-foreground">{deliveries[order.channel]}</span>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">{orderNumber(order.id)}</span>
      </div>
      {order.synergy_quantity > 0 && (
        <p className="mt-1 text-xs text-muted-foreground tabular-nums wrap-anywhere">
          Sendiri {catalogNumber.format(order.quantity - order.synergy_quantity)} · Sinergi {catalogNumber.format(order.synergy_quantity)}
          {storeGroups.length > 1 && <span className="text-info"> · {storeGroups.map((group) => group.label).join(" + ")}</span>}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
        <StatusDot tone={statusTone}>{statusLabel}</StatusDot>
        <span aria-hidden="true" className="text-muted-foreground/50">·</span>
        <span className={`font-medium ${paymentTextClass}`}>
          {refundOnly ? `Wajib refund ${formatRupiah(order.refund_due ?? 0)}`
            : `${payments[order.payment_status]}${order.outstanding_amount > 0 && order.amount_paid > 0 ? ` · Sisa ${formatRupiah(order.outstanding_amount)}` : ""}`}
        </span>
        {isActive && order.prepared_quantity > 0 && order.prepared_quantity < order.quantity && (
          <span className="text-keep tabular-nums">· {order.quantity - order.prepared_quantity} pcs belum siap</span>
        )}
      </div>
      {!refundOnly && isActive && (
        <p className={`mt-1 text-[11.5px] tabular-nums ${overdue ? "font-medium text-destructive" : "text-muted-foreground"}`}>
          {order.keep_extension_count > 0 ? "Pending s.d. " : "Keep s.d. "}{orderDate.format(order.keep_until * 1000)} WIB
        </p>
      )}
    </div>
  </a>;
}

function useOrderList(params: URLSearchParams) {
  const filters = params.toString();
  const day = useWibDay();
  const result = useInfiniteQuery({
    // Saat hari WIB berganti, buang cursor dan grup lama, tetapi pertahankan pencarian dan filter.
    queryKey: [...ordersKey, "list", filters, day],
    queryFn: async ({ signal, pageParam }) => {
      const query = new URLSearchParams(filters);
      if (pageParam) query.set("before", pageParam);
      const page = await fetchOrders(query, signal);
      const refreshAt = page.refresh_at && page.server_now
        ? Date.now() + (page.refresh_at - page.server_now) * 1000 : undefined;
      return { ...page, refreshAt };
    },
    initialPageParam: "",
    getNextPageParam: (last) => last.next || undefined,
  });

  // Halaman lanjutan memakai waktu cursor. Refetch dari awal agar seluruh grup ikut berpindah.
  const refreshAt = result.data?.pages[0]?.refreshAt;
  const { refetch } = result;
  useEffect(() => {
    if (!refreshAt) return;
    const delay = refreshAt - Date.now();
    // Hari WIB berikutnya sudah memakai query baru. Jangan jadwalkan timer lintas bulan.
    if (delay > 86_400_000) return;
    const timer = window.setTimeout(() => { void refetch(); }, Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [refreshAt, refetch]);
  return result;
}

export function OrdersScreen({ params }: { params: URLSearchParams }) {
  const paramKey = params.toString();
  const [prevParamKey, setPrevParamKey] = useState(paramKey);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [status, setStatus] = useState(params.get("status") ?? "");
  const [payment, setPayment] = useState(params.get("payment") ?? "");
  const [channel, setChannel] = useState(params.get("channel") ?? "");
  const [date, setDate] = useState(params.get("date") ?? "");
  const [filter, setFilter] = useState(false);

  // Back, Forward, atau tautan dashboard bisa mengubah filter lewat hash.
  if (paramKey !== prevParamKey) {
    setPrevParamKey(paramKey);
    const nextQ = params.get("q") ?? "";
    if (search.trim() !== nextQ) setSearch(nextQ);
    setStatus(params.get("status") ?? "");
    setPayment(params.get("payment") ?? "");
    setChannel(params.get("channel") ?? "");
    setDate(params.get("date") ?? "");
  }

  const term = useDeferredValue(search.trim());
  const customer = params.get("pelanggan") ?? "";
  const query = new URLSearchParams({ q: term, status, payment, channel, date });
  if (customer) query.set("customer", customer);

  function updateHash(next: Partial<{ q: string; status: string; payment: string; channel: string; date: string }>) {
    replaceHashParams("/pesanan", {
      q: next.q ?? term,
      status: next.status ?? status,
      payment: next.payment ?? payment,
      channel: next.channel ?? channel,
      date: next.date ?? date,
      pelanggan: customer,
    });
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const current = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("q") ?? "";
      if (term !== current) {
        replaceHashParams("/pesanan", { q: term, status, payment, channel, date, pelanggan: customer });
      }
    }, 0);
    return () => window.clearTimeout(timer);
    // Hanya pencarian tertunda yang perlu disinkronkan. Filter lain langsung memanggil updateHash.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  const result = useOrderList(query);
  const summary = useQuery({
    queryKey: dashboardKey,
    queryFn: ({ signal }) => fetchDashboardSummary(signal),
  });
  const hasFilters = !!(search || status || payment || channel || date);
  function resetFilters() {
    setSearch("");
    setStatus("");
    setPayment("");
    setChannel("");
    setDate("");
    updateHash({ q: "", status: "", payment: "", channel: "", date: "" });
  }

  return <AppLayout navigation={{ activeTab: "orders" }} mainClassName="pt-[max(24px,env(safe-area-inset-top,0px))]">
    <header className="mb-4 flex items-center justify-between gap-2">
      <h1 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.025em]">Pesanan</h1>
      <Button className="h-11 rounded-full px-4 text-[13.5px] font-semibold" nativeButton={false} render={<a href="#/pesanan/catat" />}>
        <Plus aria-hidden="true" className="size-4" /> Catat
      </Button>
    </header>
    <InsetGroup className="mb-4">
      <dl className="grid grid-cols-2 divide-x divide-border/70 tabular-nums">
        <div className="px-4 py-3">
          <dt className="text-xs text-muted-foreground">Keep aktif</dt>
          <dd className="mt-0.5 text-xl font-semibold tracking-tight text-keep wrap-anywhere">
            {summary.data ? summary.data.active : summary.isError ? "—" : <span className="inline-block h-5 w-10 animate-pulse rounded bg-secondary align-middle motion-reduce:animate-none" />}
          </dd>
        </div>
        <div className="px-4 py-3">
          <dt className="text-xs text-muted-foreground">Belum bayar</dt>
          <dd className="mt-0.5 text-xl font-semibold tracking-tight text-keep wrap-anywhere">
            {summary.data ? formatRupiah(summary.data.unpaid_amount) : summary.isError ? "—" : <span className="inline-block h-5 w-24 animate-pulse rounded bg-secondary align-middle motion-reduce:animate-none" />}
          </dd>
        </div>
      </dl>
      {!!summary.data?.refund_due && (
        <a href="#/pesanan?payment=refund_due" className="app-control flex items-center justify-between gap-2 px-4 py-3 text-[13.5px] text-destructive">
          <span className="flex items-center gap-2 font-medium">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive" />
            Perlu refund / pembatalan ({summary.data.refund_due})
          </span>
          <strong className="shrink-0 tabular-nums">{formatRupiah(summary.data.refund_due_amount)}</strong>
        </a>
      )}
    </InsetGroup>
    {summary.isError && <CatalogState status={{ kind: "error", message: "Ringkasan gagal dimuat.", onRetry: () => { void summary.refetch(); } }} />}
    <CatalogSearch label="Cari nama, WA, atau #pesanan" search={{ value: search, onChange: setSearch }} />
    <div className="my-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Status pesanan">
      {[["", "Tanpa batal"], ["keep", "Keep"], ["prepared", "Siap"], ["completed", "Selesai"], ["overdue", "Lewat Keep"], ["cancelled", "Batal"]].map(([value, label]) =>
        <Button key={value} variant="secondary" aria-pressed={status === value && !payment}
          className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-4 text-xs font-medium text-foreground dark:border-border/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          onClick={() => { setStatus(value); setPayment(""); updateHash({ status: value, payment: "" }); }}>{label}</Button>)}
      <Button variant="secondary" className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-4 text-xs font-medium text-foreground dark:border-border/50" onClick={() => setFilter(true)}>
        Filter <ChevronDown aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
    {(payment || channel || date || status === "cancelled" || status === "active") &&
      <p className="mb-3 px-1 text-xs font-medium text-muted-foreground">{[
        payment && paymentFilters[payment as keyof typeof paymentFilters], channel && deliveries[channel as Order["channel"]], date,
        status === "cancelled" && statuses.cancelled, status === "active" && "Keep dan siap",
      ].filter(Boolean).join(" · ")}</p>}
    {status === "expiring" && <p className="mb-3 px-1 text-xs font-medium text-keep">Keep jatuh tempo dalam dua jam atau sudah terlewat</p>}
    {status === "overdue" && <p className="mb-3 px-1 text-xs font-medium text-destructive">Keep yang sudah lewat batas</p>}
    <OrderResults result={result} filtered={hasFilters || !!customer} />
    {filter && <InventorySheet title="Filter pesanan" onClose={() => setFilter(false)}>
      <div className="mt-3 grid gap-3">
        <Field label="Status pesanan"><select className={fieldClass} value={status} onChange={(e) => { const v = e.currentTarget.value; setStatus(v); updateHash({ status: v }); }}>
          <option value="">Tanpa batal</option><option value="active">Keep aktif dan siap</option><option value="overdue">Lewat batas Keep</option><option value="expiring">Jatuh tempo</option>
          {Object.entries(statuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></Field>
        <Field label="Pembayaran"><select className={fieldClass} value={payment} onChange={(e) => { const v = e.currentTarget.value; setPayment(v); updateHash({ payment: v }); }}>
          <option value="">Semua</option>{Object.entries(paymentFilters).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></Field>
        <Field label="Penerimaan"><select className={fieldClass} value={channel} onChange={(e) => { const v = e.currentTarget.value; setChannel(v); updateHash({ channel: v }); }}>
          <option value="">Semua</option>{Object.entries(deliveries).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></Field>
        <Field label="Tanggal jadwal atau serah terima (WIB)"><input type="date" className={fieldClass} value={date} onChange={(e) => { const v = e.currentTarget.value; setDate(v); updateHash({ date: v }); }} /></Field>
        <p className="text-xs text-muted-foreground">Pesanan selesai mengikuti tanggal serah terima jika tercatat. Selebihnya mengikuti jadwal.</p>
        <div className={hasFilters ? "grid grid-cols-2 gap-2" : "grid"}>
          {hasFilters && <Button variant="secondary" className={actionClass} onClick={resetFilters}>Reset filter</Button>}
          <Button className={actionClass} onClick={() => setFilter(false)}>Lihat pesanan</Button>
        </div>
      </div>
    </InventorySheet>}
  </AppLayout>;
}

let restoredOrderTree: { opened: Record<string, boolean>; openedStores: Record<string, boolean> } | undefined;

function OrderResults({ result, showCustomer = true, filtered = false }: { result: ReturnType<typeof useOrderList>; showCustomer?: boolean; filtered?: boolean }) {
  const [opened, setOpened] = useState<Record<string, boolean>>(() => (showCustomer ? restoredOrderTree?.opened ?? {} : {}));
  const [openedStores, setOpenedStores] = useState<Record<string, boolean>>(() => {
    if (!showCustomer) return {};
    const initial = restoredOrderTree?.openedStores ?? {};
    restoredOrderTree = undefined;
    return initial;
  });
  function rememberTree() {
    if (!showCustomer) return;
    restoredOrderTree = { opened: { ...opened }, openedStores: { ...openedStores } };
  }
  const serverNow = result.data?.pages[0]?.server_now;
  const now = useOrderTime(serverNow);
  if (result.isPending) return <CatalogState status={{ kind: "loading" }} />;
  if (result.isError && !result.data) return <CatalogState status={{ kind: "error", message: "Pesanan gagal dimuat.", onRetry: () => { void result.refetch(); } }} />;
  const refetchBanner = result.isError
    ? <RefetchErrorBanner message="Pesanan gagal diperbarui." onRetry={() => { void result.refetch(); }} />
    : null;
  const orders = result.data.pages.flatMap((page) => page.orders);
  const more = result.hasNextPage && <Button className={`mt-3 w-full ${actionClass}`} variant="secondary" disabled={result.isFetchingNextPage}
    onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>;
  if (!orders.length) return <>{refetchBanner}<CatalogState status={{ kind: "empty", message: filtered ? "Tidak ada pesanan yang cocok." : "Belum ada pesanan.",
    action: showCustomer && !filtered ? { label: "Catat pesanan", onClick: () => { window.location.hash = "/pesanan/catat"; } } : undefined, }} /></>;
  const reference = serverNow ?? now;
  const groups = [...(result.data.pages[0]?.groups ?? [])];
  const byKey = new Map<string, Order[]>();
  for (const order of orders) {
    const key = orderGroupKey(order, reference);
    const entries = byKey.get(key) ?? [];
    entries.push(order);
    byKey.set(key, entries);
  }
  const known = new Set(groups.map((item) => item.key));
  for (const [key, entries] of byKey) {
    if (!known.has(key)) groups.push({ key, count: entries.length, quantity: entries.reduce((sum, order) => sum + order.quantity, 0) });
  }
  const today = wibDateValue(reference);
  const tomorrow = addWibDays(today, 1);
  const yesterday = addWibDays(today, -1);
  return <>{refetchBanner}<ul className="app-list-enter grid gap-2.5">
      {groups.map((item) => {
        const date = item.key.startsWith("date:") ? item.key.slice(5) : "";
        const label = item.key === "overdue" ? "Lewat jadwal" : item.key === "unscheduled" ? "Belum dijadwalkan" : scheduleDateLabel(date);
        const badge = item.key === "overdue" ? "Perlu ditangani"
          : date === today ? "Hari ini"
          : date === tomorrow ? "Besok"
          : date === yesterday ? "Kemarin" : "";
        const badgeClass = item.key === "overdue" ? "text-destructive"
          : date === yesterday ? "text-muted-foreground" : "text-info";
        const open = !!opened[item.key];
        const entries = byKey.get(item.key) ?? [];
        return <li key={item.key}>
          <button type="button" aria-expanded={open}
            className="app-control flex min-h-[60px] w-full items-center gap-3 rounded-[14px] border border-border/80 bg-card px-4 py-3 text-left dark:border-border/50"
            onClick={() => setOpened((current) => ({ ...current, [item.key]: !open }))}>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-2 text-[15px] font-semibold text-foreground">{label}
                {badge && <span className={`text-xs font-medium ${badgeClass}`}>{badge}</span>}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">{item.count} pesanan</span>
            </span>
            <QuantityValue value={catalogNumber.format(item.quantity)} scale="group" className="shrink-0" />
            <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
          </button>
          <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
            <div>
              <div className="grid gap-2 pt-2">
              {entries.length ? (() => {
                const storeBuckets = new Map<string, { key: string; label: string; rank: number; orders: Order[]; quantity: number; exactQty: boolean }>();
                for (const order of entries) {
                  for (const store of orderStoreGroups(order)) {
                    const bucket = storeBuckets.get(store.key) ?? { key: store.key, label: store.label, rank: store.rank, orders: [], quantity: 0, exactQty: true };
                    bucket.orders.push(order);
                    if (store.quantity !== undefined) {
                      bucket.quantity += store.quantity;
                    } else {
                      bucket.exactQty = false;
                    }
                    storeBuckets.set(store.key, bucket);
                  }
                }
                const sortedStores = [...storeBuckets.values()].sort((a, b) =>
                  a.rank - b.rank || a.label.localeCompare(b.label, "id-ID"));
                return <ul className="ml-2.5 grid gap-2 border-l border-border/70 pl-2.5">
                  {sortedStores.map((store) => {
                    const storeStateKey = `${item.key}::${store.key}`;
                    const storeOpen = !!openedStores[storeStateKey];
                    return <li key={store.key}>
                      <div className="overflow-hidden rounded-motif border border-border/80 bg-card dark:border-border/50">
                        <button type="button" aria-expanded={storeOpen}
                          className="app-control flex min-h-[54px] w-full items-center gap-2.5 px-4 py-2.5 text-left"
                          onClick={() => setOpenedStores((current) => ({ ...current, [storeStateKey]: !storeOpen }))}>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[14.5px] font-semibold text-foreground wrap-anywhere">{store.label}</span>
                            <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">{store.orders.length} pesanan</span>
                          </span>
                          {store.exactQty && (
                            <QuantityValue value={catalogNumber.format(store.quantity)} scale="group" className="shrink-0" />
                          )}
                          <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${storeOpen ? "" : "-rotate-90"}`} />
                        </button>
                        <div className="app-collapse" data-open={storeOpen ? "true" : "false"} aria-hidden={!storeOpen} inert={!storeOpen}>
                          <div>
                            <div className="grid divide-y divide-border/70 border-t border-border/70">
                              {store.orders.map((order) => <OrderCard key={order.id} order={order} now={now} showCustomer={showCustomer} onOpen={rememberTree} />)}
                            </div>
                          </div>
                        </div>
                      </div>
                    </li>;
                  })}
                </ul>;
              })()
                : <p className="px-4 py-3 text-sm text-muted-foreground">Pesanan kelompok ini ada pada halaman berikutnya.</p>}
              </div>
            </div>
          </div>
        </li>;
      })}
      {more && <li>{more}</li>}
    </ul></>;
}

export function CustomerOrders({ id }: { id: number }) {
  const result = useOrderList(new URLSearchParams({ customer: String(id) }));
  return <section className="grid gap-2">
    <Button className={actionClass} nativeButton={false} render={<a href={`#/pesanan/catat?pelanggan=${id}`} />}>
      <Plus aria-hidden="true" /> Catat pesanan
    </Button>
    <OrderResults result={result} showCustomer={false} />
    <a className="app-control flex min-h-11 items-center gap-1 rounded-search text-sm text-info focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" href={`#/pesanan?pelanggan=${id}`}>Semua pesanan pelanggan <ChevronRight size={16} aria-hidden="true" /></a>
  </section>;
}
