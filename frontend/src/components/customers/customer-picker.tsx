import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customerKey, fetchCustomers, type Customer } from "@/api/customers";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { actionClass, Feedback, Field, fieldClass } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { CustomerForm } from "./customer-form";

export function CustomerPicker({ value, onChange }: { value?: Customer; onChange: (customer?: Customer) => void }) {
  const [search, setSearch] = useState("");
  const [create, setCreate] = useState(false);
  const term = useDeferredValue(search.trim());
  const result = useQuery({
    queryKey: [...customerKey, "picker", term],
    queryFn: ({ signal }) => fetchCustomers(term, 0, signal),
    enabled: !value && term.length >= 2,
  });
  const select = (customer: Customer) => { onChange(customer); setSearch(""); setCreate(false); };
  return <div className="grid gap-2">
    {value ? <div className="flex items-center justify-between gap-2 rounded-search bg-secondary p-3">
      <div><p className="font-semibold">{value.name}</p><p className="text-sm text-muted-foreground">+{value.phone}</p></div>
      <Button type="button" variant="ghost" className={actionClass} onClick={() => onChange()}>Ganti</Button>
    </div> : <>
      <Field label="Cari pelanggan"><input className={fieldClass} type="search" maxLength={120} placeholder="Nama atau nomor WhatsApp" value={search}
        onChange={(event) => setSearch(event.currentTarget.value)} /></Field>
      <Feedback error={result.error} />
      {term.length === 1 && <p className="text-xs text-muted-foreground">Ketik minimal 2 karakter untuk mencari pelanggan.</p>}
      {term.length >= 2 && result.isPending && <p role="status" className="text-sm text-muted-foreground">Mencari pelanggan…</p>}
      {result.data && (result.data.customers.length ? <ul aria-label="Hasil pencarian pelanggan" className="max-h-48 overflow-y-auto rounded-search bg-card">
        {result.data.customers.map((customer) => <li key={customer.id}>
          <Button type="button" variant="ghost" className="min-h-11 w-full justify-start" onClick={() => select(customer)}>{customer.name} · +{customer.phone}</Button>
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">Pelanggan tidak ditemukan.</p>)}
      <Button type="button" variant="secondary" className={actionClass} onClick={() => setCreate(true)}>Tambah pelanggan</Button>
    </>}
    {create && <InventorySheet title="Tambah pelanggan" onClose={() => setCreate(false)}>
      <div className="mt-3"><CustomerForm onSaved={select} /></div>
    </InventorySheet>}
  </div>;
}
