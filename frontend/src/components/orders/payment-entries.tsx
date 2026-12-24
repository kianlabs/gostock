import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { fetchPaymentAccounts, paymentAccountsKey } from "@/api/payments";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { parseRupiahAmount, paymentDraftTotal, type PaymentEntryDraft } from "./payment-entry-data";

export function PaymentEntries({ rows, onChange, target, disabled, requireReference, label }: {
  rows: PaymentEntryDraft[];
  onChange: (rows: PaymentEntryDraft[]) => void;
  target: number;
  disabled?: boolean;
  requireReference?: boolean;
  label: string;
}) {
  const accounts = useQuery({
    queryKey: [...paymentAccountsKey, "active"],
    queryFn: ({ signal }) => fetchPaymentAccounts(true, signal),
  });
  const options = accounts.data?.accounts ?? [];
  const total = paymentDraftTotal(rows);
  const remaining = target - total;
  function update(index: number, patch: Partial<PaymentEntryDraft>) {
    onChange(rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  }
  return <fieldset className="grid gap-2" disabled={disabled}>
    <legend className="mb-1 text-sm text-muted-foreground">{label} · {formatRupiah(target)}</legend>
    {accounts.isPending && <p role="status" className="text-sm text-muted-foreground">Memuat penerima…</p>}
    {accounts.isError && <p role="alert" className="text-sm text-destructive">Penerima gagal dimuat. Coba lagi.</p>}
    {rows.map((row, index) => (
      <div key={index} className="grid gap-2 rounded-search bg-secondary p-3">
        <Field label="Penerima">
          <select className={fieldClass} value={row.account_id || ""} aria-label={`Penerima ${index + 1}`}
            onChange={(e) => update(index, { account_id: Number(e.currentTarget.value) })}>
            <option value="">Pilih kas/rekening</option>
            {options.map((account) => (
              <option key={account.id} value={account.id} disabled={rows.some((other, i) => i !== index && other.account_id === account.id)}>
                {account.label}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Field label="Nominal (Rp)">
            <input type="text" inputMode="numeric" className={fieldClass} value={row.amount}
              placeholder={remaining > 0 && parseRupiahAmount(row.amount) === undefined ? String(remaining) : "0"}
              onChange={(e) => update(index, { amount: e.currentTarget.value })} />
          </Field>
          {remaining !== 0 && (
            <Button type="button" variant="secondary" className="h-11 rounded-full px-3 text-xs"
              onClick={() => {
                const current = parseRupiahAmount(row.amount) ?? 0;
                update(index, { amount: String(Math.max(0, current + remaining)) });
              }}>
              Isi sisa
            </Button>
          )}
        </div>
        <Field label={requireReference ? "Referensi refund (wajib)" : "Referensi (opsional)"}>
          <input type="text" maxLength={100} className={fieldClass} value={row.reference}
            placeholder="Contoh: bukti transfer / catatan kas"
            onChange={(e) => update(index, { reference: e.currentTarget.value })} />
        </Field>
        {rows.length > 1 && (
          <Button type="button" variant="ghost" className="min-h-11 justify-start px-2 text-xs text-destructive"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}>
            <Trash2 aria-hidden="true" className="size-4" /> Hapus rincian
          </Button>
        )}
      </div>
    ))}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button type="button" variant="secondary" className="h-11 rounded-full px-3 text-xs"
        disabled={rows.length >= options.length}
        onClick={() => onChange([...rows, { account_id: 0, amount: remaining > 0 ? String(remaining) : "", reference: "" }])}>
        <Plus aria-hidden="true" className="size-4" /> Kombinasi penerima lain
      </Button>
      <p className={`text-sm tabular-nums ${remaining === 0 ? "text-ready" : "text-keep"}`} role="status">
        {remaining === 0 ? "Total pas" : remaining > 0 ? `Kurang ${formatRupiah(remaining)}` : `Lebih ${formatRupiah(-remaining)}`}
      </p>
    </div>
  </fieldset>;
}
