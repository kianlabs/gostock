import { useState } from "react";
import { deliveries, type Delivery, type Payment } from "@/api/orders";
import { CustomerPicker } from "@/components/customers/customer-picker";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { parseShippingFee, type OrderFormDraft } from "./order-form-data";

export function OrderInformation({ draft, update, locked, error }: {
  draft: OrderFormDraft;
  update: (draft: OrderFormDraft) => void;
  locked: boolean;
  error?: string;
}) {
  const [schedule, setSchedule] = useState(!!draft.keep || !!draft.fulfillment);
  function set<K extends keyof OrderFormDraft>(field: K, value: OrderFormDraft[K]) {
    update({ ...draft, [field]: value });
  }
  const feeInvalid = draft.channel !== "btc" && parseShippingFee(draft.fee) === undefined;
  return <fieldset disabled={locked} className="grid gap-5">
    <section className="grid gap-2">
      <h2 className="font-semibold">Pelanggan</h2>
      <CustomerPicker value={draft.customer} onChange={(customer) => update({ ...draft, customer, address: customer?.address ?? draft.address })} />
    </section>
    <fieldset className="grid gap-2">
      <legend className="mb-2 font-semibold">Pengambilan / Pengiriman</legend>
      {Object.entries(deliveries).map(([value, title]) => <label key={value} className="flex min-h-11 items-center gap-3 rounded-search bg-card px-3 text-sm">
        <input type="radio" name="delivery" className="size-4 accent-info" checked={draft.channel === value} onChange={() => set("channel", value as Delivery)} />
        {title}
      </label>)}
      {draft.channel !== "btc" && <>
        <Field label="Alamat penerimaan"><textarea rows={2} maxLength={500} className={fieldClass} value={draft.address} onChange={(e) => set("address", e.currentTarget.value)} /></Field>
        <Field label="Ongkir (Rp, kosong = Rp0)"><input type="text" inputMode="numeric" autoComplete="off" placeholder="0" aria-invalid={feeInvalid || undefined} className={fieldClass}
          value={draft.fee} onChange={(e) => set("fee", e.currentTarget.value)} /></Field>
        {feeInvalid && <p role="alert" className="text-sm text-destructive">Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000.</p>}
      </>}
    </fieldset>
    <section className="grid gap-2">
      <h2 className="font-semibold">Pembayaran</h2>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Status pembayaran"><select className={fieldClass} value={draft.paid ? "paid" : "unpaid"} onChange={(e) => set("paid", e.currentTarget.value === "paid")}>
          <option value="unpaid">Belum bayar</option><option value="paid">Lunas</option>
        </select></Field>
        <Field label="Metode pembayaran"><select className={fieldClass} value={draft.method} onChange={(e) => set("method", e.currentTarget.value as Payment)}>
          <option value="transfer">Transfer</option><option value="cash">Cash</option>
        </select></Field>
      </div>
    </section>
    <Field label="Dicatat untuk"><select className={fieldClass} value={draft.owner} onChange={(e) => set("owner", e.currentTarget.value as OrderFormDraft["owner"])}>
      <option>Mama</option><option>Kyan</option>
    </select></Field>
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input className="size-4 accent-info" type="checkbox" checked={schedule} onChange={(e) => {
        setSchedule(e.currentTarget.checked);
        if (!e.currentTarget.checked) update({ ...draft, keep: "", fulfillment: "" });
      }} /> Atur jadwal (WIB)
    </label>
    <div className="app-collapse" data-open={schedule ? "true" : "false"} aria-hidden={!schedule}>
      <div className="grid gap-2">
        <Field label="Batas Keep (maks. 24 jam)"><input type="datetime-local" tabIndex={schedule ? 0 : -1} className={fieldClass} value={draft.keep} onChange={(e) => set("keep", e.currentTarget.value)} /></Field>
        <Field label="Jadwal penerimaan"><input type="datetime-local" tabIndex={schedule ? 0 : -1} className={fieldClass} value={draft.fulfillment} onChange={(e) => set("fulfillment", e.currentTarget.value)} /></Field>
      </div>
    </div>
    <Field label="Catatan pesanan (opsional)"><textarea rows={2} maxLength={500} className={fieldClass} value={draft.note} onChange={(e) => set("note", e.currentTarget.value)} /></Field>
    {error && <p role="status" className="rounded-search bg-secondary p-3 text-sm text-keep">{error}</p>}
  </fieldset>;
}
