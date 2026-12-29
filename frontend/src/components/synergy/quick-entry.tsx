import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Customer } from "@/api/customers";
import { fetchOrder, ordersKey, type Delivery, type OrderInput } from "@/api/orders";
import { financeKey } from "@/api/finance";
import {
  createPartnerStore, fetchPartnerStores, partnerStoresKey, synergyKey, synergyTotals, type SynergyInput,
} from "@/api/synergy";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CustomerPicker } from "@/components/customers/customer-picker";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { PaymentEntries } from "@/components/orders/payment-entries";
import { parseRupiahAmount, paymentDraftError, toPaymentEntries, type PaymentEntryDraft } from "@/components/orders/payment-entry-data";
import { fulfillmentDateTimestamp, fulfillmentExpired, fulfillmentInRange, parseShippingFee } from "@/components/orders/order-form-data";
import { wibDateValue } from "@/components/orders/order-schedule";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import {
  UNCERTAIN_MESSAGE, useReportUncertainLock, useUncertainMutation, type UncertainLockReporter,
} from "@/lib/use-uncertain-mutation";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { useOrderWrite } from "@/components/orders/use-order-write";
import { useOrderTime } from "@/components/orders/use-order-time";

interface Row {
  store_id: number;
  item_name: string;
  variant_label: string;
  quantity: string;
  share_price: string;
  deduction_per_pcs: string;
}

const emptyRow = (storeId = 0): Row => ({
  store_id: storeId, item_name: "", variant_label: "", quantity: "1",
  share_price: "", deduction_per_pcs: "10000",
});

function rowAmount(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  if (raw.trim() === "0") return 0;
  return parseRupiahAmount(raw);
}

export function QuickEntry({ existingOrderId, onLockedChange, onDirtyChange }: {
  existingOrderId?: number;
  onLockedChange?: UncertainLockReporter;
  onDirtyChange?: UncertainLockReporter;
}) {
  const stores = useQuery({
    queryKey: [...partnerStoresKey, "active"],
    queryFn: ({ signal }) => fetchPartnerStores(false, signal),
  });
  const existing = useQuery({
    queryKey: [...ordersKey, existingOrderId],
    queryFn: ({ signal }) => fetchOrder(existingOrderId!, signal),
    enabled: !!existingOrderId,
  });
  const [customer, setCustomer] = useState<Customer>();
  const [owner, setOwner] = useState<"Kyan" | "Mama">("Mama");
  const [channel, setChannel] = useState<Delivery>("btc");
  const [address, setAddress] = useState("");
  const [shippingFee, setShippingFee] = useState("0");
  const [fulfillmentDate, setFulfillmentDate] = useState("");
  const [notes, setNotes] = useState("");
  const [paid, setPaid] = useState(false);
  const [rows, setRows] = useState<Row[]>([emptyRow()]);
  const [newStore, setNewStore] = useState("");
  const [paymentRows, setPaymentRows] = useState<PaymentEntryDraft[]>([{ account_id: 1, amount: "", reference: "" }]);
  const [navigateTo, setNavigateTo] = useState<number>();
  const resetForm = () => {
    setCustomer(undefined);
    setAddress("");
    setShippingFee("0");
    setFulfillmentDate("");
    setNotes("");
    setNewStore("");
    setPaid(false);
    setRows([emptyRow()]);
    setPaymentRows([{ account_id: 1, amount: "", reference: "" }]);
  };

  const addStore = useUncertainMutation({
    mutationFn: ({ payload, key }: { payload: { name: string }; key: string }) => createPartnerStore(payload.name, key),
    persist: () => ({
      scope: "synergy:store:create",
      kindLabel: "Penambahan toko asal Sinergi",
    }),
    invalidate: [partnerStoresKey],
    onSuccess: (store) => {
      setNewStore("");
      setRows((current) => current.map((row, index) => index === 0 && !row.store_id ? { ...row, store_id: store.id } : row));
      emitToast({ title: "Toko ditambahkan", detail: store.name });
    },
    onRecoveredCommit: () => {
      setNewStore("");
    },
  });

  const synergyItems: SynergyInput[] = rows.map((row) => ({
    store_id: row.store_id,
    item_name: row.item_name.trim(),
    variant_label: row.variant_label.trim() || undefined,
    quantity: Number(row.quantity) || 0,
    share_price: rowAmount(row.share_price),
    deduction_per_pcs: rowAmount(row.deduction_per_pcs),
  }));
  const { subtotal, unknownPrice } = synergyTotals(synergyItems);
  const parsedFee = channel === "btc" ? 0 : parseShippingFee(shippingFee);
  const feeInvalid = channel !== "btc" && parsedFee === undefined;
  const fee = parsedFee ?? 0;
  const total = subtotal + fee;
  const fulfillmentValue = fulfillmentDateTimestamp(fulfillmentDate);
  const nowUnix = useOrderTime(existing.data?.server_now);
  const fulfillmentError = fulfillmentDate.trim()
    ? (fulfillmentValue === null || fulfillmentValue === undefined
      ? "Tanggal jadwal tidak valid."
      : fulfillmentExpired(fulfillmentValue, nowUnix)
        ? "Jadwal sudah kedaluwarsa. Pilih ulang tanggal."
        : !fulfillmentInRange(fulfillmentValue, nowUnix)
          ? "Pilih jadwal antara hari ini dan satu tahun ke depan."
          : undefined)
    : undefined;
  const rowError = rows.some((row, index) => !row.store_id || !row.item_name.trim()
    || !Number.isSafeInteger(synergyItems[index].quantity) || synergyItems[index].quantity <= 0
    || (row.share_price.trim() !== "" && rowAmount(row.share_price) === undefined)
    || (row.deduction_per_pcs.trim() !== "" && rowAmount(row.deduction_per_pcs) === undefined)
    || (synergyItems[index].share_price !== undefined && synergyItems[index].deduction_per_pcs !== undefined
      && synergyItems[index].deduction_per_pcs! > synergyItems[index].share_price!))
    ? "Periksa toko asal, nama barang, pcs, harga share, dan potongan tiap baris."
    : undefined;
  const paymentError = paid && !existingOrderId ? paymentDraftError(paymentRows, total) : undefined;
  const formError = (existingOrderId && !existing.data ? "Pesanan asal belum termuat." : undefined)
    ?? (existingOrderId && existing.data && (existing.data.quantity === 0
      || (existing.data.status !== "keep" && existing.data.status !== "prepared"))
      ? "Pesanan asal tidak dapat ditambah karena selesai, dibatalkan, atau hanya menunggu refund." : undefined)
    ?? rowError
    ?? (!existingOrderId && !customer ? "Pilih pelanggan dulu." : undefined)
    ?? (!existingOrderId && channel !== "btc" && !address.trim() ? "Alamat penerimaan wajib diisi." : undefined)
    ?? (!existingOrderId && feeInvalid ? "Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000 (contoh: 50000 atau 50.000)." : undefined)
    ?? (!existingOrderId ? fulfillmentError : undefined)
    ?? (paid && unknownPrice ? "Harga share wajib dilengkapi sebelum pembayaran." : undefined)
    ?? paymentError;

  const dirty = !!customer || address.trim() !== "" || notes.trim() !== "" || newStore.trim() !== ""
    || fulfillmentDate.trim() !== ""
    || rows.some((row) => row.store_id !== 0 || row.item_name.trim() !== "" || row.variant_label.trim() !== ""
      || row.share_price.trim() !== "");
  // Entry cepat memakai jalur tulis pesanan yang sama (snapshot+retry),
  // plus invalidasi Sinergi/Kas karena pembayaran ikut tercatat di sana.
  // Bersihkan form dan status dirty induk sebelum navigasi agar useDraftGuard
  // tidak memunculkan dialog "Buang perubahan?" setelah pesanan berhasil tersimpan.
  const submit = useOrderWrite((id) => {
    resetForm();
    onDirtyChange?.("quick-entry", false);
    onLockedChange?.("quick-entry", false);
    emitToast({ title: existingOrderId ? "Barang Sinergi ditambahkan" : "Pesanan Sinergi dicatat", detail: `Pesanan #${id}` });
    setNavigateTo(id);
  }, dirty, [synergyKey, partnerStoresKey, financeKey], (orderId) => {
    resetForm();
    onDirtyChange?.("quick-entry", false);
    onLockedChange?.("quick-entry", false);
    if (orderId) setNavigateTo(orderId);
  });
  useEffect(() => {
    if (navigateTo && !dirty) window.location.hash = `/pesanan/${navigateTo}`;
  }, [navigateTo, dirty]);
  const locked = submit.locked || addStore.locked;
  // Tab Sinergi dikunci induk selama kiriman/tambah toko belum pasti,
  // agar formulir ini tidak dilepas dan snapshot retry-nya hilang.
  useReportUncertainLock("quick-entry", locked, onLockedChange);
  useReportUncertainLock("quick-entry", dirty && !locked, onDirtyChange);
  useDraftGuard(addStore.locked, UNCERTAIN_MESSAGE);

  function sendOrder() {
    if (existingOrderId) {
      if (!existing.data) return;
      submit.send(`/api/orders/${existingOrderId}/actions`, {
        action: "add_items", items: [], synergy_items: synergyItems,
        expected_revision: existing.data.revision,
        confirmed_total: unknownPrice ? undefined : existing.data.total_amount + subtotal,
      });
      return;
    }
    const input: OrderInput = {
      customer_id: customer!.id, owner, channel,
      delivery_address: channel === "btc" ? "" : address.trim(),
      shipping_fee: fee, notes: notes.trim(),
      fulfillment_at: fulfillmentValue ?? undefined,
      payment_status: paid ? "paid" : "unpaid",
      payment_method: "transfer",
      payments: paid ? toPaymentEntries(paymentRows) : undefined,
      confirmed_total: paid ? total : undefined,
      items: [], synergy_items: synergyItems,
    };
    submit.send("/api/orders", input);
  }

  // Konflik 409: revisi/total pesanan asal sudah berubah. Reset membuka
  // kiriman berikutnya dan refetch memuat revisi+total terbaru; isian
  // formulir dipertahankan untuk ditinjau, tidak dikirim otomatis.
  function reviewConflict() {
    submit.reset();
    if (existingOrderId) void existing.refetch();
  }

  const updateRow = (index: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row, i) => i === index ? { ...row, ...patch } : row));

  return <div className="grid gap-4">
    <fieldset disabled={locked} className="contents">
    <p className="text-sm text-muted-foreground">
      Catat barang toko lain tanpa katalog permanen dan tanpa mengurangi stok sendiri.
      Foto tidak wajib. Harga dan potongan boleh dilengkapi belakangan.
    </p>
    {existingOrderId
      ? <p className="rounded-search bg-secondary p-3 text-sm">
          Menambah ke pesanan #{existingOrderId}
          {existing.data && <> · {existing.data.customer_name} · total sekarang {formatRupiah(existing.data.total_amount)}</>}.
          Satu tagihan dan satu pembayaran bersama barang sendiri.
        </p>
      : <>
        <CustomerPicker value={customer} onChange={setCustomer} />
        <div className="grid grid-cols-2 gap-2">
          <Field label="Pencatat">
            <select className={fieldClass} value={owner} onChange={(event) => setOwner(event.currentTarget.value as "Kyan" | "Mama")}>
              <option value="Mama">Mamah</option>
              <option value="Kyan">Kyan</option>
            </select>
          </Field>
          <Field label="Penerimaan">
            <select className={fieldClass} value={channel} onChange={(event) => setChannel(event.currentTarget.value as Delivery)}>
              <option value="btc">Ambil di toko BTC</option>
              <option value="courier">Kirim ekspedisi</option>
              <option value="direct">Diantar langsung</option>
            </select>
          </Field>
        </div>
        {channel !== "btc" && <div className="grid gap-2">
          <Field label="Alamat penerimaan">
            <input className={fieldClass} maxLength={500} value={address}
              onChange={(event) => setAddress(event.currentTarget.value)} />
          </Field>
          <Field label="Ongkir (Rp, terpisah dari share)">
            <input className={fieldClass} inputMode="numeric" value={shippingFee}
              aria-invalid={feeInvalid || undefined}
              onChange={(event) => setShippingFee(event.currentTarget.value)} />
          </Field>
          {feeInvalid && (
            <p role="alert" className="text-sm text-destructive">
              Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000 (contoh: 50000 atau 50.000).
            </p>
          )}
        </div>}
      </>}

    <details open={!!stores.data && stores.data.stores.length === 0} className="rounded-search bg-secondary px-3 py-1">
      <summary className="app-control flex min-h-11 cursor-pointer items-center text-sm font-medium text-muted-foreground">
        Tambah toko asal baru
      </summary>
      <div className="grid gap-2 pb-2">
        <Field label="Toko asal baru (nama saja)">
          <input className={fieldClass} maxLength={80} value={newStore} placeholder="Contoh: Toko Berkah"
            onChange={(event) => setNewStore(event.currentTarget.value)} />
        </Field>
        <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
          disabled={!newStore.trim() || locked} onClick={() => addStore.send({ name: newStore.trim() })}>
          Tambah toko
        </Button>
      </div>
    </details>

    {rows.map((row, index) => <fieldset key={index} className="grid gap-2 rounded-motif bg-card p-3">
      <legend className="px-1 text-sm font-semibold">Barang {index + 1}</legend>
      <Field label="Toko asal">
        <select className={fieldClass} value={row.store_id || ""}
          onChange={(event) => updateRow(index, { store_id: Number(event.currentTarget.value) })}>
          <option value="">Pilih toko asal</option>
          {(stores.data?.stores ?? []).map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
        </select>
      </Field>
      <Field label="Nama barang">
        <input className={fieldClass} maxLength={120} value={row.item_name} placeholder="Contoh: Gamis polos"
          onChange={(event) => updateRow(index, { item_name: event.currentTarget.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Ukuran/warna (opsional)">
          <input className={fieldClass} maxLength={80} value={row.variant_label} placeholder="L · Marun"
            onChange={(event) => updateRow(index, { variant_label: event.currentTarget.value })} />
        </Field>
        <Field label="Jumlah pcs">
          <input className={fieldClass} inputMode="numeric" value={row.quantity}
            onChange={(event) => updateRow(index, { quantity: event.currentTarget.value })} />
        </Field>
        <Field label="Harga share / pcs (Rp)">
          <input className={fieldClass} inputMode="numeric" value={row.share_price} placeholder="Belum tahu"
            onChange={(event) => updateRow(index, { share_price: event.currentTarget.value })} />
        </Field>
        <Field label="Potongan / pcs (Rp)">
          <input className={fieldClass} inputMode="numeric" value={row.deduction_per_pcs}
            onChange={(event) => updateRow(index, { deduction_per_pcs: event.currentTarget.value })} />
        </Field>
      </div>
      {synergyItems[index].share_price !== undefined && synergyItems[index].deduction_per_pcs !== undefined && (
        <p className="text-sm text-muted-foreground tabular-nums">
          Tagihan pelanggan {formatRupiah(synergyItems[index].share_price! * synergyItems[index].quantity)}
          {" · "}Setoran toko {formatRupiah((synergyItems[index].share_price! - synergyItems[index].deduction_per_pcs!) * synergyItems[index].quantity)}
        </p>
      )}
      {rows.length > 1 && <Button type="button" variant="ghost" className="h-11 justify-start rounded-full px-3 text-destructive"
        onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>
        <Trash2 aria-hidden="true" className="size-4" /> Hapus baris
      </Button>}
    </fieldset>)}
    <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
      onClick={() => setRows((current) => [...current, emptyRow(current[0]?.store_id ?? 0)])}>
      <Plus aria-hidden="true" className="size-4" /> Tambah barang Sinergi
    </Button>

    {!existingOrderId && <>
      <Field label="Jadwal ambil/kirim (WIB, opsional — terpisah dari batas Keep)">
        <input type="date" className={fieldClass} min={wibDateValue(nowUnix)} value={fulfillmentDate}
          aria-invalid={!!fulfillmentError || undefined}
          onChange={(event) => setFulfillmentDate(event.currentTarget.value)} />
      </Field>
      {fulfillmentError && <p role="alert" className="text-sm text-destructive">{fulfillmentError}</p>}
      <Field label="Catatan (opsional)">
        <input className={fieldClass} maxLength={500} value={notes}
          onChange={(event) => setNotes(event.currentTarget.value)} />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={paid}
          onChange={(event) => setPaid(event.currentTarget.checked)} />
        Langsung lunas
      </label>
      {paid && !unknownPrice && (
        <PaymentEntries label="Penerima pembayaran" target={total} rows={paymentRows} onChange={setPaymentRows} />
      )}
    </>}

    <div className="grid gap-1 rounded-motif bg-card p-3 text-sm tabular-nums">
      <p className="flex justify-between"><span>Subtotal share diketahui</span><span>{formatRupiah(subtotal)}</span></p>
      {!existingOrderId && <p className="flex justify-between"><span>Ongkir</span><span>{formatRupiah(fee)}</span></p>}
      <p className="flex justify-between font-semibold"><span>{unknownPrice ? "Total sementara" : "Total tagihan"}</span><span>{formatRupiah(total)}</span></p>
      {unknownPrice && <p className="text-keep">Ada harga share belum diisi; total belum final dan belum bisa dibayar.</p>}
      <p className="text-xs text-muted-foreground">Batas Keep otomatis pukul 15.00 WIB di hari jadwal, Pending satu kali bila perlu.</p>
    </div>
    {formError && (dirty || feeInvalid || !!fulfillmentError || !!existingOrderId) && (
      <p role="alert" className="text-sm text-destructive">{formError}</p>
    )}
    </fieldset>
    <UncertainFeedback error={addStore.error} busy={addStore.busy}
      retryOnly={addStore.retryOnly} onRetry={addStore.retry} />
    <UncertainFeedback error={submit.error} busy={submit.busy}
      retryOnly={submit.retryOnly} onRetry={submit.retry} />
    {submit.conflict && <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm">
      <p>
        {existingOrderId
          ? "Pesanan asal berubah sejak formulir dibuka. Tekan Tinjau ulang untuk memuat pesanan terbaru, periksa isian dan totalnya, lalu kirim lagi. Isian Anda tidak hilang."
          : "Data berubah sejak formulir dibuka. Tekan Tinjau ulang, periksa kembali isian dan totalnya, lalu kirim lagi. Isian Anda tidak hilang."}
      </p>
      <Button type="button" variant="secondary" className="h-11 justify-self-start rounded-full px-4"
        onClick={reviewConflict}>
        Tinjau ulang
      </Button>
    </div>}
    <Button type="button" className="h-[50px] rounded-full text-base font-semibold"
      disabled={!!formError || locked || submit.conflict} onClick={sendOrder}>
      {existingOrderId ? "Tambahkan ke pesanan" : "Catat pesanan Sinergi"}
    </Button>
  </div>;
}
