import type { Product } from "@/types/product";
import { transitionPage } from "@/lib/motion";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { customerKey, fetchCustomer } from "@/api/customers";
import { fetchOrder, orderNumber, payments, statuses } from "@/api/orders";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { StockMutationError } from "@/components/inventory/stock-controls";
import { AppLayout } from "@/components/layout/app-layout";
import { QuantityValue } from "@/components/layout/inset-ui";
import { ActionBar, actionClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { getBackHash } from "@/lib/navigation";
import { pushDraftStepState } from "@/lib/use-draft-guard";
import { OrderPicker, type OrderDraft, type OrderPickerView } from "./order-picker";
import { OrderInformation } from "./order-information";
import { buildOrderInput, freshOrderInput, initialOrderForm, maxOrderTotal, orderFormError, parseShippingFee, type OrderFormDraft } from "./order-form-data";
import { useOrderWrite } from "./use-order-write";
import { useWibClock } from "./use-wib-day";

function selectedLines(products: Product[], selection: OrderDraft) {
  return products.flatMap((product) => product.motifs.flatMap((motif) => {
    const name = product.motifs.length === 1 ? product.name : `${product.name} · ${motif.name}`;
    return motif.variants.flatMap((variant) => {
      const quantity = selection[variant.id] ?? 0;
      return quantity > 0 ? [{ variant, quantity, name }] : [];
    });
  }));
}

export function QuickOrder({ params, existing }: { params: URLSearchParams; existing?: number }) {
  const rawId = useId();
  const instanceId = useRef(`qo-${rawId}`);
  const [selection, setSelection] = useState<OrderDraft>({});
  const [pickerView, setPickerView] = useState<OrderPickerView>(() => ({
    productId: Number(params.get("model")) || undefined,
    search: "",
    readyOnly: true,
  }));
  const [review, setReview] = useState<{ revision?: number; signature: string }>();
  const [enterFrom, setEnterFrom] = useState<"right" | "left">("right");
  const step = review ? 2 : 1;
  const [draft, setDraft] = useState<OrderFormDraft>(initialOrderForm);
  const [submitError, setSubmitError] = useState<string>();
  const customerId = existing ? 0 : Number(params.get("pelanggan"));
  const customer = useQuery({ queryKey: [...customerKey, customerId], queryFn: ({ signal }) => fetchCustomer(customerId, signal), enabled: customerId > 0 });
  const existingOrder = useQuery({ queryKey: ["orders", existing], queryFn: ({ signal }) => fetchOrder(existing!, signal), enabled: !!existing });
  const catalog = useQuery({ queryKey: productsQueryKey, queryFn: ({ signal }) => fetchProducts(signal), staleTime: 30_000 });
  const hasDraft = Object.values(selection).some((quantity) => quantity > 0) || draft !== initialOrderForm;
  const mutation = useOrderWrite((id) => {
    emitToast({
      title: existing ? `Barang ditambahkan ke ${orderNumber(id)}` : `Pesanan ${orderNumber(id)} tersimpan`,
      detail: "Ketuk untuk membuka detail pesanan",
      href: `#/pesanan/${id}`,
    });
    window.location.hash = `/pesanan/${id}`;
  }, hasDraft, [], (orderId) => {
    // Receipt confirmed by the server; discard the original draft and return
    // to the current order or list, rather than creating the same order again.
    setSelection({});
    setReview(undefined);
    setDraft(initialOrderForm);
    setSubmitError(undefined);
    const target = orderId ?? existing;
    window.location.hash = target ? `/pesanan/${target}` : "/pesanan";
  });
  const products = catalog.data ?? [];
  const lines = selectedLines(products, selection);
  const items = lines.map(({ variant, quantity }) => ({
    variant_id: variant.id, quantity, expected_size: variant.size, expected_unit_price: variant.price,
  }));
  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = lines.reduce((sum, item) => sum + item.quantity * item.variant.price, 0);
  const order = existingOrder.data;
  const active = !!order && (order.status === "keep" || order.status === "prepared") && order.quantity > 0;
  const fees = existing ? (order?.shipping_fee ?? 0) : (draft.channel !== "btc" ? (parseShippingFee(draft.fee) ?? 0) : 0);
  const total = subtotal + (order?.subtotal ?? 0) + fees;
  const totalOverflow = total > maxOrderTotal;
  const lineCountInvalid = items.length + (order?.items.length ?? 0) > 200;
  const missingItems = items.length !== Object.values(selection).filter((value) => value > 0).length;
  const shortOnStock = lines.filter(({ variant, quantity }) => quantity > variant.available);
  const stockMismatch = missingItems || shortOnStock.length > 0;
  const ready = items.length > 0 && !lineCountInvalid && !stockMismatch && !totalOverflow && !catalog.isError &&
    (!existing || (active && !existingOrder.isError)) && !(customerId > 0 && customer.isPending);
  const signature = JSON.stringify(lines.map(({ variant, quantity, name }) => [variant.id, variant.size, name, variant.price, quantity]));
  const stale = !!review && (mutation.conflict || review.revision !== order?.revision || review.signature !== signature);
  const { day, now } = useWibClock();
  const formError = existing ? undefined : orderFormError(draft, now);
  const input = buildOrderInput(draft, items, now);
  const locked = mutation.locked;
  const canSave = existing ? true : !!input;
  const back = existing ? `#/pesanan/${existing}` : getBackHash("#/pesanan");
  const reviewRequired = stale && !locked;

  const isOurStep2State = (state: unknown) => {
    const entry = state as { quickOrderId?: string; quickOrderStep?: number } | null;
    return entry?.quickOrderId === instanceId.current && entry?.quickOrderStep === 2;
  };

  function applyStep1(resetPayment: boolean) {
    mutation.reset();
    setEnterFrom("left");
    setReview(undefined);
    if (resetPayment && draft.paid) setDraft((prev) => ({ ...prev, paid: false }));
  }

  function next() {
    if (customer.data && draft === initialOrderForm) {
      const selected = customer.data;
      setDraft({ ...draft, customer: selected, address: selected.address });
    }
    pushDraftStepState({ quickOrderId: instanceId.current, quickOrderStep: 2 });
    setEnterFrom("right");
    setReview({ revision: order?.revision, signature });
  }

  function reviewItems() {
    if (locked) return;
    if (isOurStep2State(history.state)) {
      window.history.back();
      return;
    }
    transitionPage(true, () => applyStep1(reviewRequired));
  }

  const stateRef = useRef({ step, locked, ready, reviewRequired, revision: order?.revision, signature });
  useEffect(() => {
    stateRef.current = { step, locked, ready, reviewRequired, revision: order?.revision, signature };
  }, [step, locked, ready, reviewRequired, order?.revision, signature]);

  useEffect(() => {
    function onPopState() {
      const current = stateRef.current;
      const onStep2State = isOurStep2State(history.state);
      if (current.step === 2 && !onStep2State) {
        if (current.locked) {
          window.history.forward();
          return;
        }
        transitionPage(true, () => {
          mutation.reset();
          setEnterFrom("left");
          setReview(undefined);
          if (current.reviewRequired) {
            setDraft((prev) => (prev.paid ? { ...prev, paid: false } : prev));
          }
        });
      } else if (current.step === 1 && onStep2State) {
        if (!current.ready) {
          window.history.back();
          return;
        }
        transitionPage(false, () => {
          setEnterFrom("right");
          setReview({ revision: current.revision, signature: current.signature });
        });
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [mutation]);

  // Hari bisa berganti antara render dan submit.
  function rejectIfStale(at: number, fresh: ReturnType<typeof buildOrderInput>) {
    if (fresh) {
      setSubmitError(undefined);
      return false;
    }
    setSubmitError(orderFormError(draft, at) ?? "Jadwal sudah kedaluwarsa. Pilih ulang tanggal.");
    return true;
  }

  function submit() {
    if (locked || !ready || !canSave || stale) return;
    if (existing && review?.revision) {
      mutation.send(`/api/orders/${existing}/actions`, {
        action: "add_items", items,
        expected_revision: review.revision, confirmed_total: total,
      });
    } else if (!existing) {
      const { at, input: fresh } = freshOrderInput(draft, items);
      if (rejectIfStale(at, fresh)) return;
      if (fresh) mutation.send("/api/orders", { ...fresh, confirmed_total: total });
    }
  }

  // Request pertama mungkin sudah berhasil. Ulangi payload dan kunci asli meski hari WIB berganti.
  // Jika belum tersimpan, penolakan server membuka kembali formulir dengan draft utuh.
  function retryOriginal() {
    setSubmitError(undefined);
    mutation.retry();
  }

  const buttonClass = "h-[52px] max-w-[52%] rounded-full text-sm font-semibold whitespace-normal";
  return <AppLayout key={step} footer={<ActionBar className="justify-between">
    <div className="min-w-0 pl-1 text-sm wrap-anywhere">
      <p className="flex flex-wrap items-baseline gap-x-1.5">
        <QuantityValue value={<span className="app-count" key={quantity}>{catalogNumber.format(quantity)}</span>} scale="item" />
        <span className="text-xs text-muted-foreground">{existing ? "tambahan" : "dipilih"}</span>
      </p>
      <p className={review ? "mt-0.5 text-lg font-semibold tabular-nums" : "mt-0.5 text-xs text-muted-foreground tabular-nums"}>
        {formatRupiah(existing ? subtotal : total)}{!review && " · Belum dikunci"}
      </p>
    </div>
    {step === 1 ? <Button className={`${buttonClass} w-[110px]`} disabled={!ready} onClick={() => transitionPage(false, next)}>Lanjut <ArrowRight aria-hidden="true" /></Button> :
      reviewRequired ? <Button className={buttonClass} onClick={reviewItems}>Tinjau ulang</Button> :
      <Button className={`${buttonClass} w-[184px]`} disabled={mutation.busy || (!mutation.retryOnly && (!ready || !canSave))}
        onClick={mutation.retryOnly ? retryOriginal : submit}>
        {mutation.busy ? "Menyimpan pesanan…" : mutation.retryOnly ? "Coba lagi" : existing ? "Tambah barang" : "Simpan pesanan"}
      </Button>}
  </ActionBar>} enterFrom={enterFrom}>
    <ScreenHeader title={step === 1 ? (existing ? "Tambah barang" : "Catat pesanan") : existing ? "Tinjau tambahan" : "Informasi pesanan"}
      back={step === 1 ? back : { onClick: reviewItems, label: "Kembali ke pilih barang", disabled: locked }}
      subtitle={step === 1 ? "Langkah 1 dari 2 · Pilih barang" : "Langkah 2 dari 2"}
      action={step === 2 && <Button variant="secondary" className={actionClass} onClick={reviewItems} disabled={locked}>Ubah barang</Button>} />
    {customerId > 0 && customer.isPending && <p role="status" className="mb-2 text-sm text-muted-foreground">Memuat data pelanggan…</p>}
    {step === 1 && customerId > 0 && customer.isError && !draft.customer && <CatalogState status={{
      kind: "error", message: "Pelanggan awal gagal dimuat. Pilih pelanggan saat mengisi informasi pesanan.",
      onRetry: () => { void customer.refetch(); },
    }} />}
    {existing && existingOrder.isPending && <p role="status">Memuat pesanan…</p>}
    {existing && existingOrder.isError && <CatalogState status={{
      kind: "error", message: "Pesanan gagal dimuat.", onRetry: () => { void existingOrder.refetch(); },
    }} />}
    {order && !active && <p role="alert" className="text-sm text-keep">Pesanan sudah selesai, dibatalkan, atau hanya menunggu refund.</p>}
    {step === 1 && missingItems && !catalog.isError && <CatalogState status={{
      kind: "empty", message: "Sebagian barang sudah tidak ada di katalog.",
      action: { label: "Hapus yang hilang", onClick: () => setSelection(Object.fromEntries(items.map((item) => [item.variant_id, item.quantity]))) },
    }} />}
    {step === 1 ? catalog.isPending ? <CatalogState status={{ kind: "loading" }} /> : catalog.isError ? <CatalogState status={{
      kind: "error", message: "Katalog gagal dimuat.", onRetry: () => { void catalog.refetch(); },
    }} /> : <OrderPicker products={products} selection={selection} onChange={setSelection}
      view={pickerView} onViewChange={setPickerView}
      initialProduct={Number(params.get("model")) || undefined} initialMotif={Number(params.get("motif")) || undefined} /> :
      <>
        {reviewRequired && <p role="alert" className="mb-3 text-sm text-keep">Data berubah. Tinjau ulang pilihan dan pembayaran sebelum menyimpan.</p>}
        {catalog.isError && <CatalogState status={{ kind: "error", message: "Katalog gagal dimuat.", onRetry: () => { void catalog.refetch(); } }} />}
        {existing ? <section className="grid gap-3">
          {order && <div className="text-sm">
            <p>{order.customer_name} · {orderNumber(order.id)} · {statuses[order.status]} · {payments[order.payment_status]}</p>
            <p>Total saat ini {formatRupiah(order.subtotal + fees)} termasuk ongkir</p>
            <strong>Total baru {formatRupiah(total)}</strong>
          </div>}
          {order && order.prepared_quantity > 0 && (
            <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">
              Barang lama yang sudah disiapkan tetap siap. Barang tambahan ditandai <strong>Baru</strong> dan perlu disiapkan.
            </p>
          )}
          {order && order.amount_paid - order.amount_refunded > 0 && (
            <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">
              Setelah ditambah, sisa tagihan menjadi {formatRupiah(order.outstanding_amount + subtotal)}.
              Catat pembayaran tambahan dari detail pesanan; serah terima menunggu lunas.
            </p>
          )}
        </section> : <OrderInformation draft={draft} update={(next) => { setDraft(next); setSubmitError(undefined); }}
          locked={locked || reviewRequired} error={formError ?? submitError} day={day} total={total} />}
        <ul className="mt-4 divide-y divide-border rounded-motif border border-border/80 bg-card px-3.5 dark:border-border/50">
          {lines.map(({ variant, quantity, name }) => <li key={variant.id} className="flex items-center justify-between gap-2.5 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-foreground wrap-anywhere">{name}</p>
              <p className="text-xs text-muted-foreground">Ukuran {variant.size}</p>
            </div>
            <QuantityValue value={catalogNumber.format(quantity)} scale="order" className="shrink-0" />
            <span className="shrink-0 font-semibold text-foreground tabular-nums">{formatRupiah(variant.price * quantity)}</span>
          </li>)}
          {fees > 0 && (
            <li className="flex justify-between gap-2 py-2 text-sm text-muted-foreground">
              <span>Ongkir</span><span className="tabular-nums">{formatRupiah(fees)}</span>
            </li>
          )}
        </ul>
        <div className="mt-3"><StockMutationError error={mutation.error} uncertain={mutation.retryOnly} pending={mutation.busy} pendingLabel="Menyimpan pesanan…" /></div>
      </>}
    {lineCountInvalid && <p role="alert" className="mt-2 text-sm text-destructive">Maksimal 200 baris ukuran per pesanan.</p>}
    {totalOverflow && <p role="alert" className="mt-2 text-sm text-destructive">Total harga pesanan melebihi batas.</p>}
    {shortOnStock.length > 0 && <ul role="alert" className="mt-2 grid gap-1 text-sm text-destructive">
      {shortOnStock.map(({ name, variant, quantity }) => <li key={variant.id}>
        {name} · {variant.size}: dipilih {quantity} pcs, Ready {variant.available} pcs. Kurangi jumlah atau pilih barang lain.
      </li>)}
    </ul>}
  </AppLayout>;
}
