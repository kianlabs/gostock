import { useDeferredValue, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus, ShoppingBag } from "lucide-react";
import { dashboardKey, fetchDashboardSummary } from "@/api/dashboard";
import { deliveries, fetchOrders, orderDate, orderNumber, ordersKey, payments, statuses, type Order } from "@/api/orders";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { replaceHashParams } from "@/lib/utils";
import { useOrderTime } from "./use-order-time";

export function OrderThumbnail({ url }: { url?: string }) {
  return <span className="grid h-14 w-10 shrink-0 place-items-center overflow-hidden rounded-photo bg-secondary text-muted-foreground">
    {url ? <img src={url} alt="" loading="lazy" className="size-full object-contain" /> : <ShoppingBag aria-hidden="true" className="size-4" />}
  </span>;
}

export function OrderCard({ order, now, showCustomer = true }: { order: Order; now: number; showCustomer?: boolean }) {
  const overdue = (order.status === "keep" || order.status === "prepared") && order.keep_until <= now;
  return <a href={`#/pesanan/${order.id}`} className="app-control flex min-h-[82px] items-center gap-3 rounded-motif bg-card p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
    <OrderThumbnail url={order.photo_url} />
    <div className="min-w-0 flex-1">
      <p className="font-semibold wrap-anywhere">{showCustomer ? order.customer_name : `Pesanan ${orderNumber(order.id)}`}</p>
      {showCustomer && <p className="text-xs text-muted-foreground">+{order.customer_phone}</p>}
      <p className="text-xs text-muted-foreground">{catalogNumber.format(order.quantity)} pcs · {deliveries[order.channel]}</p>
      <p className="mt-1 text-xs"><span className={overdue ? "text-destructive" : "text-info"}>{overdue ? "Keep jatuh tempo" : statuses[order.status]}</span>
        {" · "}<span className={order.payment_status === "paid" ? "text-ready" : "text-keep"}>{payments[order.payment_status]}</span></p>
    </div>
    <div className="shrink-0 text-right"><p className="text-sm font-semibold tabular-nums">{formatRupiah(order.subtotal + order.shipping_fee)}</p>
      <p className="max-w-[122px] text-xs text-muted-foreground">{orderNumber(order.id)} · {orderDate.format(order.created_at * 1000)}</p></div>
  </a>;
}

function useOrderList(params: URLSearchParams) {
  const filters = params.toString();
  return useInfiniteQuery({
    queryKey: [...ordersKey, "list", filters],
    queryFn: ({ signal, pageParam }) => {
      const query = new URLSearchParams(filters);
      if (pageParam) query.set("before", String(pageParam));
      return fetchOrders(query, signal);
    },
    initialPageParam: 0,
    getNextPageParam: (last) => last.next || undefined,
  });
}

export function OrdersScreen({ params }: { params: URLSearchParams }) {
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [status, setStatus] = useState(params.get("status") ?? "");
  const [payment, setPayment] = useState(params.get("payment") ?? "");
  const [channel, setChannel] = useState(params.get("channel") ?? "");
  const [date, setDate] = useState(params.get("date") ?? "");
  const [filter, setFilter] = useState(false);
  const term = useDeferredValue(search.trim());
  const customer = params.get("pelanggan") ?? "";
  const query = new URLSearchParams({ q: term, status, payment, channel, date });
  if (customer) query.set("customer", customer);

  useEffect(() => {
    replaceHashParams("/pesanan", { q: term, status, payment, channel, date, pelanggan: customer });
  }, [term, status, payment, channel, date, customer]);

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
  }

  return <AppLayout navigation={{ activeTab: "orders" }} mainClassName="px-5 pt-[max(54px,env(safe-area-inset-top,0px))]">
    <ScreenHeader title="Pesanan" action={<Button className={actionClass} nativeButton={false} render={<a href="#/pesanan/catat" />}><Plus aria-hidden="true" /> Catat</Button>} />
    <dl className="mb-3 grid grid-cols-2 gap-2 rounded-search bg-card p-3 tabular-nums">
      <div>
        <dt className="text-xs text-muted-foreground">Keep aktif</dt>
        <dd className="font-semibold text-keep">{summary.data ? summary.data.active : <span className="inline-block h-5 w-10 animate-pulse rounded bg-secondary align-middle motion-reduce:animate-none" />}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Belum bayar</dt>
        <dd className="font-semibold text-keep">{summary.data ? formatRupiah(summary.data.unpaid_amount) : <span className="inline-block h-5 w-24 animate-pulse rounded bg-secondary align-middle motion-reduce:animate-none" />}</dd>
      </div>
    </dl>
    <CatalogSearch label="Cari nama, WhatsApp atau pesanan" search={{ value: search, onChange: setSearch }} />
    <div className="my-3 flex flex-wrap gap-1" role="group" aria-label="Status pesanan">
      {[["", "Semua"], ["keep", "Keep"], ["prepared", "Siap"], ["expiring", "Jatuh tempo"], ["completed", "Selesai"], ["cancelled", "Batal"]].map(([value, label]) =>
        <Button key={value} variant={status === value && !payment ? "default" : "secondary"} aria-pressed={status === value && !payment}
          className={`px-3 text-xs ${actionClass}`} onClick={() => { setStatus(value); if (value) setPayment(""); }}>{label}</Button>)}
      <Button variant={payment === "unpaid" ? "default" : "secondary"} aria-pressed={payment === "unpaid"}
        className={`px-3 text-xs ${actionClass}`} onClick={() => { setPayment(payment === "unpaid" ? "" : "unpaid"); setStatus(""); }}>Belum bayar</Button>
      <Button variant="secondary" className={`px-3 text-xs ${actionClass}`} onClick={() => setFilter(true)}>Filter</Button>
    </div>
    {status === "expiring" && <p className="mb-3 text-sm text-keep">Keep jatuh tempo dalam dua jam atau sudah terlewat</p>}
    <OrderResults result={result} />
    {filter && <InventorySheet title="Filter pesanan" onClose={() => setFilter(false)}>
      <div className="mt-3 grid gap-3">
        <Field label="Status pesanan"><select className={fieldClass} value={status} onChange={(e) => setStatus(e.currentTarget.value)}>
          <option value="">Semua</option><option value="active">Keep aktif dan siap</option><option value="expiring">Jatuh tempo</option>
          {Object.entries(statuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></Field>
        <Field label="Pembayaran"><select className={fieldClass} value={payment} onChange={(e) => setPayment(e.currentTarget.value)}>
          <option value="">Semua</option>{Object.entries(payments).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></Field>
        <Field label="Penerimaan"><select className={fieldClass} value={channel} onChange={(e) => setChannel(e.currentTarget.value)}>
          <option value="">Semua</option>{Object.entries(deliveries).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></Field>
        <Field label="Tanggal pencatatan (WIB)"><input type="date" className={fieldClass} value={date} onChange={(e) => setDate(e.currentTarget.value)} /></Field>
        <div className={hasFilters ? "grid grid-cols-2 gap-2" : "grid"}>
          {hasFilters && <Button variant="secondary" className={actionClass} onClick={resetFilters}>Reset filter</Button>}
          <Button className={actionClass} onClick={() => setFilter(false)}>Lihat pesanan</Button>
        </div>
      </div>
    </InventorySheet>}
  </AppLayout>;
}

function OrderResults({ result, showCustomer = true }: { result: ReturnType<typeof useOrderList>; showCustomer?: boolean }) {
  const serverNow = result.data?.pages[0]?.server_now;
  const now = useOrderTime(serverNow);
  if (result.isPending) return <CatalogState status={{ kind: "loading" }} />;
  if (result.isError) return <CatalogState status={{ kind: "error", message: "Pesanan gagal dimuat.", onRetry: () => { void result.refetch(); } }} />;
  const orders = result.data.pages.flatMap((page) => page.orders);
  const group = (entries: Order[]) => <ul className="app-list-enter grid gap-2">
    {entries.map((order) => <li key={order.id}><OrderCard order={order} now={now} showCustomer={showCustomer} /></li>)}
  </ul>;
  const active = orders.filter((order) => order.status === "keep" || order.status === "prepared");
  const previous = orders.filter((order) => order.status === "completed" || order.status === "cancelled");
  return <>
    {showCustomer ? orders.length ? group(orders) : <CatalogState status={{ kind: "empty", message: "Belum ada pesanan yang cocok." }} /> : <>
      <h2 className="mt-2 font-semibold">Pesanan aktif</h2>
      {active.length ? group(active) : <p className="text-sm text-muted-foreground">Belum ada pesanan aktif.</p>}
      <h2 className="mt-2 font-semibold">Riwayat pesanan</h2>
      {previous.length ? group(previous) : <p className="text-sm text-muted-foreground">Belum ada pesanan selesai atau dibatalkan.</p>}
    </>}
    {result.hasNextPage && <Button className={`mt-3 w-full ${actionClass}`} variant="secondary" disabled={result.isFetchingNextPage}
      onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
  </>;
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
