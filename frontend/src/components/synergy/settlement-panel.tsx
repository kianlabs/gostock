import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { generateRequestKey } from "@/api/inventory";
import {
  createSettlement, fetchSettlementPreview, fetchSettlements, partnerStoresKey, synergyKey,
  type PartnerStore,
} from "@/api/synergy";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { Feedback, Field, fieldClass } from "@/components/layout/mvp-ui";
import { orderDate } from "@/api/orders";
import { PaymentEntries } from "@/components/orders/payment-entries";
import { paymentDraftError, toPaymentEntries, type PaymentEntryDraft } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { SynergyItemCard } from "./synergy-item-card";

export function SettlementPanel({ store }: { store: PartnerStore }) {
  const queryClient = useQueryClient();
  const preview = useQuery({
    queryKey: [...synergyKey, "settlement-preview", store.id],
    queryFn: ({ signal }) => fetchSettlementPreview(store.id, signal),
  });
  const history = useQuery({
    queryKey: [...synergyKey, "settlements", store.id],
    queryFn: ({ signal }) => fetchSettlements(store.id, signal),
  });
  const [rows, setRows] = useState<PaymentEntryDraft[]>([{ account_id: 1, amount: "", reference: "" }]);
  const [note, setNote] = useState("");
  const [key, setKey] = useState(generateRequestKey);
  const cashDue = preview.data?.cash_due ?? 0;
  const paymentError = cashDue > 0 ? paymentDraftError(rows, cashDue) : undefined;

  const releaseDraft = useDraftGuard(note.trim() !== "" || rows.some((row) => row.amount.trim() !== ""));
  const settle = useMutation({
    mutationFn: () => createSettlement(store.id, cashDue > 0 ? toPaymentEntries(rows) : [], note.trim(), key),
    onSuccess: async (settlement) => {
      releaseDraft();
      setKey(generateRequestKey());
      setRows([{ account_id: 1, amount: "", reference: "" }]);
      setNote("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: synergyKey }),
        queryClient.invalidateQueries({ queryKey: partnerStoresKey }),
        queryClient.invalidateQueries({ queryKey: ["finance"] }),
      ]);
      emitToast({
        title: "Settlement tercatat",
        detail: `${settlement.store_name} · bayar aktual ${formatRupiah(settlement.cash_paid)}`,
      });
    },
  });

  if (preview.isPending) return <CatalogState status={{ kind: "loading" }} />;
  if (preview.isError) return <CatalogState status={{ kind: "error", message: "Rekap toko gagal dimuat.", onRetry: () => { void preview.refetch(); } }} />;
  const data = preview.data;

  return <div className="grid gap-3">
    <div className="grid gap-1 rounded-motif bg-card p-3 text-sm tabular-nums">
      <h3 className="font-semibold">Rekap setoran {data.store_name}</h3>
      <p className="flex justify-between"><span>Barang eligible</span><span>{data.items.length} baris</span></p>
      <p className="flex justify-between"><span>Total share</span><span>{formatRupiah(data.gross_share)}</span></p>
      <p className="flex justify-between"><span>Total potongan</span><span>-{formatRupiah(data.total_deduction)}</span></p>
      <p className="flex justify-between font-semibold"><span>Total setoran</span><span>{formatRupiah(data.total_due)}</span></p>
      <p className="flex justify-between"><span>Kredit toko dipakai</span><span>-{formatRupiah(data.credit_applied)}</span></p>
      <p className="flex justify-between text-base font-semibold"><span>Bayar aktual sekarang</span><span>{formatRupiah(data.cash_due)}</span></p>
      <p className="text-xs text-muted-foreground">
        Hanya barang lunas, sudah diserahkan, harga dan potongan lengkap, dan belum disetor.
        Barang pending atau belum diserahkan tidak masuk. Settlement manual kapan saja,
        dibayar penuh saat konfirmasi, tanpa cicilan.
      </p>
      {data.credit_balance > data.credit_applied && (
        <p className="text-xs text-muted-foreground">Sisa kredit setelah settlement: {formatRupiah(data.credit_balance - data.credit_applied)}</p>
      )}
    </div>
    {data.items.map((item) => <SynergyItemCard key={item.id} item={item} />)}
    {data.items.length > 0 && <>
      {cashDue > 0
        ? <PaymentEntries label="Sumber uang setoran (tunai/rekening, boleh kombinasi)" target={cashDue} rows={rows} onChange={setRows} />
        : <p className="rounded-search bg-secondary p-3 text-sm">Settlement tertutup kredit toko; tidak ada uang aktual yang dibayar.</p>}
      <Field label="Catatan settlement (opsional)">
        <input className={fieldClass} maxLength={300} value={note}
          onChange={(event) => setNote(event.currentTarget.value)} />
      </Field>
      {paymentError && <p role="alert" className="text-sm text-destructive">{paymentError}</p>}
      <Feedback error={settle.error} pending={settle.isPending} />
      <Button type="button" className="h-[50px] rounded-full text-base font-semibold"
        disabled={!!paymentError || settle.isPending} onClick={() => settle.mutate()}>
        Konfirmasi settlement {formatRupiah(data.cash_due)}
      </Button>
    </>}
    <section className="grid gap-2">
      <h3 className="font-semibold">Riwayat settlement</h3>
      {history.isPending ? <p role="status" className="text-sm text-muted-foreground">Memuat riwayat…</p>
        : history.isError ? <Feedback error={history.error} />
        : history.data.settlements.length === 0
          ? <p className="rounded-motif bg-card p-3 text-sm text-muted-foreground">Belum ada settlement untuk toko ini.</p>
          : <ul className="divide-y divide-border rounded-motif bg-card px-3">
            {history.data.settlements.map((settlement) => <li key={settlement.id} className="grid gap-1 py-3 text-sm">
              <p className="flex flex-wrap justify-between gap-2">
                <span className="font-semibold">{orderDate.format(settlement.created_at * 1000)} WIB</span>
                <span className="tabular-nums">Bayar {formatRupiah(settlement.cash_paid)}</span>
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                Share {formatRupiah(settlement.gross_share)} · Potongan {formatRupiah(settlement.total_deduction)}
                {" · "}Setoran {formatRupiah(settlement.total_due)}
                {settlement.credit_applied > 0 && <> · Kredit {formatRupiah(settlement.credit_applied)}</>}
              </p>
              {(settlement.items ?? []).map((item) => (
                <p key={item.id} className="text-xs text-muted-foreground">
                  {item.item_name} · {item.quantity} pcs · setoran {formatRupiah(item.due_amount)}
                </p>
              ))}
              {(settlement.payments ?? []).map((payment) => (
                <p key={payment.id} className="text-xs text-muted-foreground">
                  {payment.account_label} · {formatRupiah(payment.amount)}
                </p>
              ))}
              {settlement.note && <p className="text-xs text-muted-foreground">{settlement.note}</p>}
            </li>)}
          </ul>}
    </section>
  </div>;
}
