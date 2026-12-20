import { ChevronRight, MessageCircle, Plus } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { customerKey, fetchCustomer, fetchCustomers } from "@/api/customers";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { CustomerOrders } from "@/components/orders/orders-screen";
import { emitToast } from "@/lib/toast";
import { replaceHashParams } from "@/lib/utils";
import { CustomerForm } from "./customer-form";

export function CustomersScreen({ id, mode }: { id?: number; mode?: "new" | "edit" }) {
  const record = useQuery({
    queryKey: [...customerKey, id],
    queryFn: ({ signal }) => fetchCustomer(id!, signal),
    enabled: id !== undefined,
  });
  if (!id && mode !== "new") return <CustomerList />;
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

function CustomerList() {
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("q") ?? "");
  const term = useDeferredValue(search.trim());
  useEffect(() => {
    replaceHashParams("/pelanggan", { q: term });
  }, [term]);
  const result = useInfiniteQuery({
    queryKey: [...customerKey, "list", term],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchCustomers(term, pageParam, signal),
    getNextPageParam: (page) => page.next || undefined,
  });
  const customers = result.data?.pages.flatMap((page) => page.customers) ?? [];
  return <AppLayout navigation={{ activeTab: "customers" }} mainClassName="px-5 pt-[max(54px,env(safe-area-inset-top,0px))]">
    <ScreenHeader title="Pelanggan" action={<Button className={actionClass} nativeButton={false} render={<a href="#/pelanggan/tambah" />}>
      <Plus aria-hidden="true" /> Pelanggan
    </Button>} />
    <CatalogSearch label="Cari nama atau WhatsApp" search={{ value: search, onChange: setSearch }} />
    <div className="mt-3 grid gap-2">
      {result.isPending ? <CatalogState status={{ kind: "loading" }} /> : result.isError ? <CatalogState status={{ kind: "error", message: "Pelanggan gagal dimuat.", onRetry: () => { void result.refetch(); } }} />
        : customers.length ? <ul className="app-list-enter divide-y divide-border overflow-hidden rounded-motif bg-card">
          {customers.map((customer) => <li key={customer.id}>
            <a className="app-control flex min-h-[68px] items-center gap-3 p-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring" href={`#/pelanggan/${customer.id}`}>
              <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary font-semibold">{[...customer.name][0].toLocaleUpperCase("id-ID")}</span>
              <span className="min-w-0 flex-1"><span className="block font-semibold wrap-anywhere">{customer.name}</span><span className="text-sm text-muted-foreground">+{customer.phone}</span></span>
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
            </a>
          </li>)}
        </ul> : <CatalogState status={{ kind: "empty", message: term ? "Pelanggan tidak ditemukan." : "Belum ada pelanggan." }} />}
      {result.hasNextPage && <Button variant="secondary" className={actionClass} disabled={result.isFetchingNextPage}
        onClick={() => { void result.fetchNextPage(); }}>Muat lagi</Button>}
    </div>
  </AppLayout>;
}
