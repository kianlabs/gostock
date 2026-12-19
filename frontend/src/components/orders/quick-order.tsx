import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { customerKey, fetchCustomer } from "@/api/customers";
import { fetchOrder } from "@/api/orders";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { ActionBar, actionClass, Feedback, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { OrderPicker, type OrderDraft } from "./order-picker";
import { OrderInformation } from "./order-information";
import { buildOrderInput, initialOrderForm, type OrderFormDraft } from "./order-form-data";
import { useOrderWrite } from "./use-order-write";

export function QuickOrder({ params, existing }: { params: URLSearchParams; existing?: number }) {
  const [selection, setSelection] = useState<OrderDraft>({});
  const [step, setStep] = useState(1);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [draft, setDraft] = useState<OrderFormDraft>(initialOrderForm);
  const customerId = Number(params.get("pelanggan"));
  const customer = useQuery({ queryKey: [...customerKey, customerId], queryFn: ({ signal }) => fetchCustomer(customerId, signal), enabled: customerId > 0 });
  const existingOrder = useQuery({ queryKey: ["orders", existing], queryFn: ({ signal }) => fetchOrder(existing!, signal), enabled: !!existing });
  const catalog = useQuery({ queryKey: productsQueryKey, queryFn: fetchProducts });
  const mutation = useOrderWrite((id) => { window.location.hash = `/pesanan/${id}`; });
  const products = catalog.data ?? [];
  const lines = products.flatMap((product) => product.motifs.flatMap((motif) => motif.variants
    .filter((variant) => selection[variant.id] > 0).map((variant) => ({ variant, quantity: selection[variant.id], name: `${product.name} · ${motif.name}` }))));
  const items = lines.map(({ variant, quantity }) => ({ variant_id: variant.id, quantity }));
  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = lines.reduce((sum, item) => sum + item.quantity * item.variant.price, 0);
  const ready = items.length > 0 && items.length <= 200 && items.length === Object.values(selection).filter((value) => value > 0).length &&
    lines.every((item) => item.quantity <= item.variant.available);
  const input = buildOrderInput(draft, items);
  const fees = draft.channel !== "btc" ? Number(draft.fee) || 0 : 0;
  const locked = mutation.busy || mutation.retryOnly;
  const canSave = existing ? !!existingOrder.data && (existingOrder.data.payment_status !== "paid" || paidConfirmed) : !!input;
  const back = existing ? `#/pesanan/${existing}` : "#/pesanan";

  function next() {
    if (customer.data && !draft.customer) {
      const selected = customer.data;
      setDraft({ ...draft, customer: selected, address: selected.address });
    }
    setStep(2);
    window.scrollTo(0, 0);
  }

  function submit() {
    if ((!ready || !canSave) && !mutation.retryOnly) return;
    if (existing) mutation.send(`/api/orders/${existing}/actions`, { action: "add_items", items, paid_confirmed: paidConfirmed });
    else if (input) mutation.send("/api/orders", input);
  }

  return <AppLayout footer={<ActionBar className="justify-between">
    <div className="text-sm"><p className="text-muted-foreground">{quantity} pcs dipilih</p><p className="font-semibold">{formatRupiah(subtotal + fees)}</p></div>
    {step === 1 ? <Button className={actionClass} disabled={!ready} onClick={next}>Lanjut</Button> :
      <Button className={actionClass} disabled={mutation.busy || (!mutation.retryOnly && (!ready || !canSave))} onClick={submit}>
        {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : existing ? "Tambah barang" : "Simpan pesanan"}
      </Button>}
  </ActionBar>} enterFrom="right">
    <ScreenHeader title={step === 1 ? (existing ? "Tambah barang" : "Catat pesanan") : existing ? "Tinjau tambahan" : "Informasi pesanan"}
      back={step === 1 ? back : undefined} subtitle={`Langkah ${step} dari 2`}
      action={step === 2 && <Button variant="secondary" className={actionClass} onClick={() => setStep(1)} disabled={locked}>Ubah barang</Button>} />
    {step === 1 ? catalog.isPending ? <CatalogState status={{ kind: "loading" }} /> : catalog.isError ? <CatalogState status={{
      kind: "error", message: "Katalog gagal dimuat.", onRetry: () => { void catalog.refetch(); },
    }} /> : <OrderPicker products={products} selection={selection} onChange={setSelection}
      initialProduct={Number(params.get("model")) || undefined} initialMotif={Number(params.get("motif")) || undefined} /> :
      <>
        {existing ? <section className="grid gap-3">
          <Feedback error={existingOrder.error} />
          {existingOrder.data?.payment_status === "paid" && <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-4 accent-info" checked={paidConfirmed} disabled={locked}
              onChange={(e) => setPaidConfirmed(e.currentTarget.checked)} /> Pembayaran barang tambahan sudah diterima
          </label>}
        </section> : <OrderInformation draft={draft} update={setDraft} locked={locked} />}
        <ul className="mt-4 divide-y divide-border rounded-motif bg-card px-3">
          {lines.map(({ variant, quantity, name }) => <li key={variant.id} className="flex justify-between gap-2 py-2 text-sm">
            <span>{name} · {variant.size} × {quantity}</span><span>{formatRupiah(variant.price * quantity)}</span>
          </li>)}
        </ul>
        {!ready && <p className="mt-2 text-sm text-destructive">Stok berubah. Sesuaikan pilihan barang.</p>}
        <div className="mt-3"><Feedback error={mutation.error} /></div>
      </>}
  </AppLayout>;
}
