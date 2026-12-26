import { useDeferredValue, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { customerKey, fetchCustomers, type Customer } from "@/api/customers";
import { actionClass, Feedback, Field, fieldClass } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { CustomerForm } from "./customer-form";

export function CustomerPicker({ value, onChange }: { value?: Customer; onChange: (customer?: Customer) => void }) {
  const [search, setSearch] = useState("");
  const [create, setCreate] = useState(false);
  const term = useDeferredValue(search.trim());
  const result = useInfiniteQuery({
    queryKey: [...customerKey, "picker", term],
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => fetchCustomers(term, pageParam, signal),
    getNextPageParam: (page) => page.next || undefined,
    enabled: !value && term.length >= 2,
  });
  const customers = result.data?.pages.flatMap((page) => page.customers) ?? [];
  const select = (customer: Customer) => { onChange(customer); setSearch(""); setCreate(false); };
  return <div className="grid gap-2">
    {value ? <div className="flex items-center justify-between gap-2 rounded-search bg-secondary p-3">
      <div>
        <p className="font-semibold">{value.name}</p>
        <p className="text-sm text-muted-foreground">{value.phone ? `+${value.phone}` : "Tanpa nomor WhatsApp"}</p>
      </div>
      <Button type="button" variant="ghost" className={actionClass} onClick={() => onChange()}>Ganti</Button>
    </div> : <>
      <Field label="Cari pelanggan"><input className={fieldClass} type="search" maxLength={120} placeholder="Nama atau nomor WhatsApp" value={search}
        onChange={(event) => setSearch(event.currentTarget.value)} /></Field>
      {result.isError && <div className="grid gap-2">
        <Feedback error={result.error} />
        <Button type="button" variant="secondary" className={actionClass} disabled={result.isFetching} onClick={() => {
          if (result.isFetchNextPageError) void result.fetchNextPage();
          else void result.refetch();
        }}>Coba lagi</Button>
      </div>}
      {term.length === 1 && <p className="text-xs text-muted-foreground">Ketik minimal 2 karakter untuk mencari pelanggan.</p>}
      {term.length >= 2 && result.isPending && <p role="status" className="text-sm text-muted-foreground">Mencari pelanggan…</p>}
      {result.data && (customers.length ? <ul aria-label="Hasil pencarian pelanggan" className="max-h-48 overflow-y-auto rounded-search bg-card">
        {customers.map((customer) => <li key={customer.id}>
          <Button type="button" variant="ghost" className="min-h-11 w-full justify-start whitespace-normal text-left" onClick={() => select(customer)}>
            {customer.phone ? `${customer.name} · +${customer.phone}` : customer.name}
          </Button>
        </li>)}
        {result.hasNextPage && !result.isFetchNextPageError && <li>
          <Button type="button" variant="ghost" className="min-h-11 w-full" disabled={result.isFetching}
            onClick={() => { void result.fetchNextPage(); }}>{result.isFetchingNextPage ? "Memuat…" : "Muat pelanggan lagi"}</Button>
        </li>}
      </ul> : <p className="text-sm text-muted-foreground">Pelanggan tidak ditemukan.</p>)}
      <Button type="button" variant="secondary" className={actionClass} onClick={() => setCreate(true)}>Tambah pelanggan</Button>
    </>}
    {create && <CustomerForm onSaved={select} onCancel={() => setCreate(false)} />}
  </div>;
}
