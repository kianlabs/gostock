import { ChevronRight, MessageCircle, Plus } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { customerKey, fetchCustomer, fetchCustomers } from "@/api/customers";
import { orderDate, orderNumber } from "@/api/orders";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { CustomerOrders } from "@/components/orders/orders-screen";
import { emitToast } from "@/lib/toast";
import { replaceHashParams } from "@/lib/utils";
import { CustomerForm } from "./customer-form";

export function CustomersScreen({ id, mode, params }: { id?: number; mode?: "new" | "edit"; params?: URLSearchParams }) {
  const record = useQuery({
    queryKey: [...customerKey, id],
    queryFn: ({ signal }) => fetchCustomer(id!, signal),
    enabled: id !== undefined,
  });
  if (!id && mode !== "new") return <CustomerList params={params} />;
  const customer = record.data;
  const back = id && mode === "edit" ? `#/pelanggan/${id}` : "#/pelanggan";
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title={mode === "new" ? "Tambah pelanggan" : mode === "edit" ? "Edit pelanggan" : "Detail pelanggan"} back={back}
      action={customer && !mode && <Button variant="secondary" className={actionClass} nativeButton={false}
        render={<a href={`#/pelanggan/${id}/edit`} />}>Edit</Button>} />
    {record.error && <CatalogState status={{ kind: "error", message: record.error.message, onRetry: () => void record.refetch() }} />}
    {mode === "new" ? <CustomerForm fixedSubmit onSaved={(saved) => { emitToast({ title: "Pelanggan ditambahkan", detail: saved.name }); window.location.hash = `/pelanggan/${saved.id}`; }} />
      : record.error && !customer ? null
      : !customer ? <CatalogState status={{ kind: "loading" }} />
      : mode === "edit" ? <CustomerForm fixedSubmit key={id} customer={customer} onSaved={(saved) => { emitToast({ title: "Pelanggan diperbarui", detail: saved.name }); window.location.hash = `/pelanggan/${id}`; }} />
      : <div className="grid gap-4">
        <section className={panelClass}>
          <h2 className="text-xl font-semibold">{customer.name}</h2>
          <p className="mt-1 text-sm text-muted-foreground">+{customer.phone}</p>
          <Button variant="secondary" className={`mt-3 ${actionClass}`} nativeButton={false}
            render={<a href={`https://wa.me/${customer.phone}`} target="_blank" rel="noopener noreferrer" />}>
            <MessageCircle aria-hidden="true" /> WhatsApp
          </Button>
        </section>
        {(customer.address || customer.notes) && <dl className={`grid gap-3 ${panelClass}`}>
          {customer.address && <div><dt className="text-sm text-muted-foreground">Alamat</dt><dd className="whitespace-pre-wrap wrap-anywhere">{customer.address}</dd></div>}
          {customer.notes && <div><dt className="text-sm text-muted-foreground">Catatan</dt><dd className="whitespace-pre-wrap wrap-anywhere">{customer.notes}</dd></div>}
        </dl>}
        <CustomerOrders id={customer.id} />
      </div>}
  </AppLayout>;
}

function CustomerList({ params }: { params?: URLSearchParams }) {
  const paramKey = params?.toString() ?? "";
  const [prevParamKey, setPrevParamKey] = useState(paramKey);
  const [search, setSearch] = useState(() => (params ?? new URLSearchParams(window.location.hash.split("?")[1] ?? "")).get("q") ?? "");
  if (paramKey !== prevParamKey) {
    setPrevParamKey(paramKey);
    const nextQ = new URLSearchParams(paramKey).get("q") ?? "";
    if (search.trim() !== nextQ) setSearch(nextQ);
  }
  const term = useDeferredValue(search.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const current = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("q") ?? "";
      if (term !== current) replaceHashParams("/pelanggan", { q: term });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [term]);
  const result = useInfiniteQuery({
    queryKey: [...customerKey, "list", term],
    initialPageParam: 0,
    refetchInterval: 60_000,
    queryFn: ({ pageParam, signal }) => fetchCustomers(term, pageParam, signal),
    getNextPageParam: (page) => page.next || undefined,
  });
  const customers = result.data?.pages.flatMap((page) => page.customers) ?? [];
  return <AppLayout navigation={{ activeTab: "customers" }} mainClassName="px-4 pt-[max(28px,env(safe-area-inset-top,0px))]">
    <header className="mb-5 flex items-center justify-between gap-2">
      <h1 className="text-[clamp(24px,7.8vw,32px)] font-semibold tracking-tight">Pelanggan</h1>
      <Button className="h-11 rounded-photo px-3" nativeButton={false} render={<a href="#/pelanggan/tambah" />}>
        <Plus aria-hidden="true" /> Pelanggan
      </Button>
    </header>
    <CatalogSearch label="Cari nama atau nomor WA" search={{ value: search, onChange: setSearch }} />
    <div className="mt-5 grid gap-2">
      {result.isPending ? <CatalogState status={{ kind: "loading" }} /> : result.isError ? <CatalogState status={{ kind: "error", message: "Pelanggan gagal dimuat.", onRetry: () => { void result.refetch(); } }} />
        : customers.length ? <ul className="app-list-enter divide-y divide-border">
          {customers.map((customer) => <li key={customer.id}>
            <a className="app-control flex min-h-[100px] items-center gap-3 py-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring" href={`#/pelanggan/${customer.id}`}>
              <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-secondary font-semibold">{[...customer.name][0].toLocaleUpperCase("id-ID")}</span>
              <span className="grid min-w-0 flex-1 gap-0.5 text-sm text-muted-foreground">
                <span className="flex flex-wrap items-center gap-x-4">
                  <strong className="text-base font-semibold text-foreground wrap-anywhere">{customer.name}</strong>
                  {customer.overdue ? <span className="text-xs text-destructive">Keep jatuh tempo</span> :
                    customer.active_count > 0 && <span className="text-xs text-keep">{customer.active_count} keep aktif</span>}
                </span>
                <span className="wrap-anywhere">+{customer.phone} · {customer.order_count} pesanan</span>
                {customer.last_order_id > 0 && <span>Terakhir · {orderNumber(customer.last_order_id)} · {orderDate.format(customer.last_order_at * 1000)} WIB</span>}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
            </a>
          </li>)}
        </ul> : <CatalogState status={{ kind: "empty", message: term ? "Pelanggan tidak ditemukan." : "Belum ada pelanggan.",
          action: term ? undefined : { label: "Tambah kontak", onClick: () => { window.location.hash = "/pelanggan/tambah"; } }, }} />}
      {result.hasNextPage && <Button variant="secondary" className={actionClass} disabled={result.isFetchingNextPage}
        onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
    </div>
  </AppLayout>;
}
