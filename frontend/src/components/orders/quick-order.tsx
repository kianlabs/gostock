import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { customerKey, fetchCustomer } from "@/api/customers";
import { fetchOrder, orderNumber } from "@/api/orders";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { ActionBar, actionClass, Feedback, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { OrderPicker, type OrderDraft } from "./order-picker";
import { OrderInformation } from "./order-information";
import { buildOrderInput, initialOrderForm, maxOrderTotal, orderFormError, parseShippingFee, type OrderFormDraft } from "./order-form-data";
import { useOrderWrite } from "./use-order-write";

export function QuickOrder({ params, existing }: { params: URLSearchParams; existing?: number }) {
  const [selection, setSelection] = useState<OrderDraft>({});
  const [step, setStep] = useState(1);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [draft, setDraft] = useState<OrderFormDraft>(initialOrderForm);
  const customerId = Number(params.get("pelanggan"));
  const customer = useQuery({ queryKey: [...customerKey, customerId], queryFn: ({ signal }) => fetchCustomer(customerId, signal), enabled: customerId > 0 });
  const existingOrder = useQuery({ queryKey: ["orders", existing], queryFn: ({ signal }) => fetchOrder(existing!, signal), enabled: !!existing });
  const catalog = useQuery({ queryKey: productsQueryKey, queryFn: ({ signal }) => fetchProducts(signal) });
  const mutation = useOrderWrite((id) => {
    emitToast({
      title: existing ? `Barang ditambahkan ke ${orderNumber(id)}` : `Pesanan ${orderNumber(id)} tersimpan`,
      detail: "Ketuk untuk membuka detail pesanan",
      href: `#/pesanan/${id}`,
    });
    window.location.hash = `/pesanan/${id}`;
  });
  const products = catalog.data ?? [];
  const lines = products.flatMap((product) => product.motifs.flatMap((motif) => motif.variants
    .filter((variant) => selection[variant.id] > 0).map((variant) => ({ variant, quantity: selection[variant.id], name: `${product.name} · ${motif.name}` }))));
  const items = lines.map(({ variant, quantity }) => ({ variant_id: variant.id, quantity }));
  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = lines.reduce((sum, item) => sum + item.quantity * item.variant.price, 0);
  const fees = existing ? (existingOrder.data?.shipping_fee ?? 0) : (draft.channel !== "btc" ? (parseShippingFee(draft.fee) ?? 0) : 0);
  const totalOverflow = subtotal + fees > maxOrderTotal;
  const lineCountInvalid = items.length > 200;
  const stockMismatch = items.length !== Object.values(selection).filter((value) => value > 0).length || lines.some((item) => item.quantity > item.variant.available);
  const ready = items.length > 0 && !lineCountInvalid && !stockMismatch && !totalOverflow;
  const formError = existing ? undefined : orderFormError(draft);
  const input = buildOrderInput(draft, items);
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
    <div className="text-sm"><p className="text-muted-foreground">{quantity} pcs dipilih</p><p className="font-semibold tabular-nums">{formatRupiah(subtotal + fees)}</p></div>
    {step === 1 ? <Button className={actionClass} disabled={!ready} onClick={next}>Lanjut</Button> :
      <Button className={actionClass} disabled={mutation.busy || (!mutation.retryOnly && (!ready || !canSave))} onClick={submit}>
        {mutation.busy ? "Menyimpan…" : mutation.retryOnly ? "Coba lagi" : existing ? "Tambah barang" : "Simpan pesanan"}
      </Button>}
  </ActionBar>} enterFrom="right">
    <ScreenHeader title={step === 1 ? (existing ? "Tambah barang" : "Catat pesanan") : existing ? "Tinjau tambahan" : "Informasi pesanan"}
      back={step === 1 ? back : undefined} subtitle={`Langkah ${step} dari 2`}
      action={step === 2 && <Button variant="secondary" className={actionClass} onClick={() => setStep(1)} disabled={locked}>Ubah barang</Button>} />
    {customerId > 0 && customer.isPending && <p role="status" className="mb-2 text-sm text-muted-foreground">Memuat data pelanggan…</p>}
    {customerId > 0 && customer.isError && <div className="mb-2"><Feedback error={customer.error} /></div>}
    {step === 1 ? catalog.isPending ? <CatalogState status={{ kind: "loading" }} /> : catalog.isError ? <CatalogState status={{
      kind: "error", message: "Katalog gagal dimuat.", onRetry: () => { void catalog.refetch(); },
    }} /> : <OrderPicker products={products} selection={selection} onChange={setSelection}
      initialProduct={Number(params.get("model")) || undefined} initialMotif={Number(params.get("motif")) || undefined} /> :
      <>
        {existing ? <section className="grid gap-3">
          <Feedback error={existingOrder.error} />
          {existingOrder.data?.status === "prepared" && (
            <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">
              Menambah barang akan mengembalikan status pesanan ke <strong>Keep aktif</strong> untuk disiapkan ulang.
            </p>
          )}
          {existingOrder.data?.payment_status === "paid" && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-info" checked={paidConfirmed} disabled={locked}
              onChange={(e) => setPaidConfirmed(e.currentTarget.checked)} /> Pembayaran barang tambahan sudah diterima
          </label>}
        </section> : <OrderInformation draft={draft} update={setDraft} locked={locked} error={formError} />}
        <ul className="mt-4 divide-y divide-border rounded-motif bg-card px-3">
          {lines.map(({ variant, quantity, name }) => <li key={variant.id} className="flex justify-between gap-2 py-2 text-sm">
            <span>{name} · {variant.size} × {quantity}</span><span className="tabular-nums">{formatRupiah(variant.price * quantity)}</span>
          </li>)}
          {existing && existingOrder.data && existingOrder.data.shipping_fee > 0 && (
            <li className="flex justify-between gap-2 py-2 text-sm text-muted-foreground">
              <span>Ongkir pesanan saat ini</span><span className="tabular-nums">{formatRupiah(existingOrder.data.shipping_fee)}</span>
            </li>
          )}
        </ul>
        {lineCountInvalid && <p role="alert" className="mt-2 text-sm text-destructive">Maksimal 200 baris ukuran per pesanan.</p>}
        {totalOverflow && <p role="alert" className="mt-2 text-sm text-destructive">Total harga pesanan melebihi batas.</p>}
        {!lineCountInvalid && !totalOverflow && stockMismatch && <p role="alert" className="mt-2 text-sm text-destructive">Stok berubah. Sesuaikan pilihan barang.</p>}
        <div className="mt-3"><Feedback error={mutation.error} /></div>
      </>}
  </AppLayout>;
}
