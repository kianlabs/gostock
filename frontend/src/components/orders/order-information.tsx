import { useState } from "react";
import { deliveries, type Delivery } from "@/api/orders";
import { addWibDays, chooseScheduleForDay, fulfillmentForDate, scheduleDateLabel } from "./order-schedule";
import { CustomerPicker } from "@/components/customers/customer-picker";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { InsetGroup, SectionLabel } from "@/components/layout/inset-ui";
import { parseShippingFee, type OrderFormDraft } from "./order-form-data";
import { PaymentEntries } from "./payment-entries";
import { paymentDraftError } from "./payment-entry-data";

export function OrderInformation({ draft, update, locked, error, day, total }: {
  draft: OrderFormDraft;
  update: (draft: OrderFormDraft) => void;
  locked: boolean;
  error?: string;
  day: string;
  total: number;
}) {
  const today = day;
  const tomorrow = addWibDays(today, 1);
  const selectedDate = draft.fulfillment ? draft.fulfillment.slice(0, 10) : "";
  const [pendingOther, setPendingOther] = useState(false);
  const staleDate = !!selectedDate && selectedDate < today;
  const otherDate = pendingOther || (!!selectedDate && selectedDate !== today && selectedDate !== tomorrow);
  function set<K extends keyof OrderFormDraft>(field: K, value: OrderFormDraft[K]) {
    update({ ...draft, [field]: value });
  }
  const feeInvalid = draft.channel !== "btc" && parseShippingFee(draft.fee) === undefined;
  return <fieldset disabled={locked} className="grid gap-5">
    <section className="grid gap-1">
      <SectionLabel>Pelanggan</SectionLabel>
      <CustomerPicker value={draft.customer} onChange={(customer) => update({ ...draft, customer, address: customer?.address ?? draft.address })} />
    </section>
    <fieldset className="grid gap-2">
      <legend className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">Pengambilan / Pengiriman</legend>
      <InsetGroup>
        {Object.entries(deliveries).map(([value, title]) => <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2.5 text-sm">
          <input type="radio" name="delivery" className="size-4 accent-foreground" checked={draft.channel === value} onChange={() => set("channel", value as Delivery)} />
          {title}
        </label>)}
      </InsetGroup>
      {draft.channel !== "btc" && <>
        <Field label="Alamat penerimaan"><textarea rows={2} maxLength={500} className={fieldClass} value={draft.address} onChange={(e) => set("address", e.currentTarget.value)} /></Field>
        <Field label="Ongkir (Rp, kosong = Rp0)"><input type="text" inputMode="numeric" autoComplete="off" placeholder="0" aria-invalid={feeInvalid || undefined} className={fieldClass}
          value={draft.fee} onChange={(e) => set("fee", e.currentTarget.value)} /></Field>
        {feeInvalid && <p role="alert" className="text-sm text-destructive">Ongkir harus berupa bilangan bulat 0 hingga Rp2.000.000.000.</p>}
      </>}
    </fieldset>
    <section className="grid gap-2">
      <SectionLabel>Pembayaran</SectionLabel>
      <fieldset className="grid grid-cols-2 gap-2">
        <legend className="sr-only">Status pembayaran</legend>
        {[false, true].map((paid) => <label key={String(paid)}
          className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-[12px] border border-border/80 bg-card px-3 text-sm font-medium dark:border-border/50 has-checked:border-foreground ${paid ? "text-ready" : "text-keep"}`}>
          <input type="radio" name="paid" className="size-4 accent-foreground" checked={draft.paid === paid} onChange={() => set("paid", paid)} />
          {paid ? "Lunas" : "Belum bayar"}
        </label>)}
      </fieldset>
      {draft.paid ? <>
        <PaymentEntries label="Penerima pembayaran" target={total} rows={draft.payments}
          onChange={(payments) => set("payments", payments)} />
        {paymentDraftError(draft.payments, total) && (
          <p role="alert" className="text-sm text-keep">{paymentDraftError(draft.payments, total)}</p>
        )}
      </> : (
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="mb-1 px-1 text-xs text-muted-foreground">Rencana metode pembayaran</legend>
          {(["transfer", "cash"] as const).map((method) => <label key={method}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[12px] border border-border/80 bg-card px-3 text-sm dark:border-border/50 has-checked:border-foreground">
            <input type="radio" name="payment" className="size-4 accent-foreground" checked={draft.method === method} onChange={() => set("method", method)} />
            {method === "cash" ? "Tunai" : "Transfer"}
          </label>)}
        </fieldset>
      )}
    </section>
    <Field label="Dicatat untuk"><select className={fieldClass} value={draft.owner} onChange={(e) => set("owner", e.currentTarget.value as OrderFormDraft["owner"])}>
      <option value="Mama">Mamah</option><option value="Kyan">Kyan</option>
    </select></Field>
    <fieldset className="grid gap-2">
      <legend className="mb-1 px-1 text-xs font-medium text-muted-foreground">Jadwal ambil / kirim (WIB)</legend>
      <p className="px-1 text-xs text-muted-foreground">Pilih tanggal secara manual. Batas Keep dihitung terpisah oleh sistem.</p>
      {staleDate && <p role="alert" className="rounded-[12px] border border-border/80 bg-card p-3 text-sm text-keep">
        Jadwal {selectedDate} sudah kedaluwarsa. Pilih ulang tanggal sebelum menyimpan; isian lain tetap dipertahankan.
      </p>}
      <InsetGroup>
        {[{ date: today, label: "Hari ini" }, { date: tomorrow, label: "Besok" }].map(({ date, label }) =>
          <label key={date} className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2.5 text-sm">
            <input type="radio" name="schedule" className="size-4 accent-foreground"
              checked={!otherDate && selectedDate === date}
              onChange={() => { setPendingOther(false); set("fulfillment", chooseScheduleForDay(today, date === today ? "today" : "tomorrow")); }} />
            <span className="flex flex-wrap gap-x-2"><span className="font-medium">{label}</span><span className="text-muted-foreground">{scheduleDateLabel(date)}</span></span>
          </label>)}
        <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2.5 text-sm">
          <input type="radio" name="schedule" className="size-4 accent-foreground" checked={otherDate}
            onChange={() => { setPendingOther(true); set("fulfillment", chooseScheduleForDay(today, "other")); }} />
          Pilih tanggal lain
        </label>
      </InsetGroup>
      <div className="app-collapse" data-open={otherDate ? "true" : "false"} aria-hidden={!otherDate} inert={!otherDate}>
        <Field label="Tanggal pengambilan atau pengiriman">
          <input type="date" min={today} tabIndex={otherDate ? 0 : -1} className={fieldClass} value={otherDate ? selectedDate : ""}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setPendingOther(!value);
              set("fulfillment", value ? fulfillmentForDate(value) : chooseScheduleForDay(today, "clear"));
            }} />
        </Field>
      </div>
      <p className="rounded-[12px] bg-secondary/70 p-3 text-xs text-muted-foreground">
        Batas Keep otomatis pukul 15.00 WIB di hari jadwal. Kalau jadwalnya hari ini dan sudah lewat 15.00, batasnya besok 15.00. Pending satu kali menggeser jadwal dan batas Keep masing-masing satu hari.
      </p>
    </fieldset>
    <Field label="Catatan pesanan (opsional)"><textarea rows={2} maxLength={500} placeholder="Contoh: titip plastik terpisah" className={fieldClass} value={draft.note} onChange={(e) => set("note", e.currentTarget.value)} /></Field>
    {error && <p role="status" className="rounded-[12px] border border-border/80 bg-card p-3 text-sm text-keep">{error}</p>}
  </fieldset>;
}
