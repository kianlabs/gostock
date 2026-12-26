import { ChevronRight, MessageCircle, Plus } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { customerKey, fetchCustomer, fetchCustomers } from "@/api/customers";
import { orderDate, orderNumber } from "@/api/orders";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, StatusDot } from "@/components/layout/inset-ui";
import { actionClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { CustomerOrders } from "@/components/orders/orders-screen";
import { getBackHash } from "@/lib/navigation";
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
  const back = id && mode === "edit" ? `#/pelanggan/${id}` : getBackHash("#/pelanggan");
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
        <InsetGroup className="p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold text-foreground">
                {[...customer.name][0]?.toLocaleUpperCase("id-ID") ?? "?"}
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-[17px] font-semibold text-foreground">{customer.name}</h2>
                <p className="text-[13px] text-muted-foreground">{customer.phone ? `+${customer.phone}` : "Tanpa nomor WhatsApp"}</p>
              </div>
            </div>
            {customer.phone && <Button variant="secondary" className="h-11 shrink-0 rounded-full px-4 text-xs font-medium" nativeButton={false}
              render={<a href={`https://wa.me/${customer.phone}`} target="_blank" rel="noopener noreferrer" />}>
              <MessageCircle aria-hidden="true" className="size-3.5" /> WhatsApp
            </Button>}
          </div>
        </InsetGroup>
        {(customer.address || customer.notes) && <InsetGroup>
          <dl className="divide-y divide-border/70 text-[13.5px]">
            {customer.address && <div className="px-4 py-3"><dt className="text-xs text-muted-foreground">Alamat</dt><dd className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-foreground">{customer.address}</dd></div>}
            {customer.notes && <div className="px-4 py-3"><dt className="text-xs text-muted-foreground">Catatan</dt><dd className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-foreground">{customer.notes}</dd></div>}
          </dl>
        </InsetGroup>}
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
  return <AppLayout navigation={{ activeTab: "menu" }} mainClassName="pt-[max(24px,env(safe-area-inset-top,0px))]">
    <ScreenHeader title="Pelanggan" back={getBackHash("#/menu")}
      action={<Button className="h-11 rounded-full px-4 text-[13.5px] font-semibold" nativeButton={false} render={<a href="#/pelanggan/tambah" />}>
        <Plus aria-hidden="true" className="size-4" /> Pelanggan
      </Button>} />
    <CatalogSearch label="Cari nama atau nomor WA" search={{ value: search, onChange: setSearch }} />
    <div className="mt-4 grid gap-2.5">
      {result.isPending ? <CatalogState status={{ kind: "loading" }} /> : result.isError ? <CatalogState status={{ kind: "error", message: "Pelanggan gagal dimuat.", onRetry: () => { void result.refetch(); } }} />
        : customers.length ? <InsetGroup as="ul" ariaLabel="Daftar pelanggan" className="app-list-enter">
          {customers.map((customer) => <li key={customer.id}>
            <a className="app-control flex min-h-[76px] items-center gap-3 px-4 py-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring" href={`#/pelanggan/${customer.id}`}>
              <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold text-foreground">{[...customer.name][0]?.toLocaleUpperCase("id-ID") ?? "?"}</span>
              <span className="grid min-w-0 flex-1 gap-0.5 text-[13px] text-muted-foreground">
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  <strong className="text-[15px] font-semibold text-foreground wrap-anywhere">{customer.name}</strong>
                  {customer.overdue ? <StatusDot tone="destructive">Keep jatuh tempo</StatusDot> :
                    customer.active_count > 0 && <StatusDot tone="keep">{customer.active_count} keep aktif</StatusDot>}
                </span>
                <span className="tabular-nums wrap-anywhere">{customer.phone ? `+${customer.phone}` : "Tanpa nomor WA"} · {customer.order_count} pesanan</span>
                {customer.last_order_id > 0 && <span className="text-xs tabular-nums">Terakhir · {orderNumber(customer.last_order_id)} · {orderDate.format(customer.last_order_at * 1000)} WIB</span>}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            </a>
          </li>)}
        </InsetGroup> : <CatalogState status={{ kind: "empty", message: term ? "Pelanggan tidak ditemukan." : "Belum ada pelanggan.",
          action: term ? undefined : { label: "Tambah kontak", onClick: () => { window.location.hash = "/pelanggan/tambah"; } }, }} />}
      {result.hasNextPage && <Button variant="secondary" className={actionClass} disabled={result.isFetchingNextPage}
        onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
    </div>
  </AppLayout>;
}
