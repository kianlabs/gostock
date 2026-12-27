import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { dailyReportKey } from "@/api/daily-report";
import { isInventoryConflict } from "@/api/inventory";
import {
  createSettlement, fetchSettlementPreview, fetchSettlements, partnerStoresKey, synergyKey,
  type PartnerStore,
} from "@/api/synergy";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { InsetGroup, QuantityValue, SectionLabel } from "@/components/layout/inset-ui";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { orderDate } from "@/api/orders";
import { PaymentEntries } from "@/components/orders/payment-entries";
import { paymentDraftError, toPaymentEntries, type PaymentEntryDraft } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { useDraftGuard } from "@/lib/use-draft-guard";
import {
  UNCERTAIN_MESSAGE, useReportUncertainLock, useUncertainMutation, type UncertainLockReporter,
} from "@/lib/use-uncertain-mutation";
import { SynergyItemCard } from "./synergy-item-card";

export function SettlementPanel({ store, navigationLocked, onLockedChange, onDirtyChange }: {
  store: PartnerStore;
  navigationLocked?: boolean;
  onLockedChange?: UncertainLockReporter;
  onDirtyChange?: UncertainLockReporter;
}) {
  const preview = useQuery({
    queryKey: [...synergyKey, "settlement-preview", store.id],
    queryFn: ({ signal }) => fetchSettlementPreview(store.id, signal),
    // Preview dibekukan selama ada kiriman uncertain di layar ini:
    // refetch bisa mengeluarkan kartu uncertain dari rekap atau
    // mengganti angka di tengah retry. Invalidasi menandai stale dan
    // preview dimuat ulang setelah kunci lepas.
    enabled: !navigationLocked,
  });
  const history = useInfiniteQuery({
    queryKey: [...synergyKey, "settlements", store.id],
    queryFn: ({ signal, pageParam }) => fetchSettlements(store.id, signal, pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const [rows, setRows] = useState<PaymentEntryDraft[]>();
  const [note, setNote] = useState("");
  const cashDue = preview.data?.cash_due ?? 0;
  // Isi nominal awal otomatis sesuai bayar aktual agar tidak muncul error palsu sebelum disentuh.
  const effectiveRows = rows ?? [{ account_id: 1, amount: cashDue > 0 ? String(cashDue) : "", reference: "" }];
  const paymentError = cashDue > 0 ? paymentDraftError(effectiveRows, cashDue) : undefined;

  const settle = useUncertainMutation({
    mutationFn: ({ payload, key }: {
      payload: { expectedTotalDue: number; payments: ReturnType<typeof toPaymentEntries>; note: string }; key: string;
    }) => createSettlement(store.id, payload.expectedTotalDue, payload.payments, payload.note, key),
    persist: () => ({
      scope: "synergy:settlement",
      kindLabel: "Settlement toko Sinergi",
    }),
    invalidate: [synergyKey, partnerStoresKey, dailyReportKey, ["finance"]],
    onSuccess: (settlement) => {
      setRows(undefined);
      setNote("");
      emitToast({
        title: "Settlement tercatat",
        detail: `${settlement.store_name} · bayar aktual ${formatRupiah(settlement.cash_paid)}`,
      });
    },
    onRecoveredCommit: () => {
      setRows(undefined);
      setNote("");
    },
  });
  const settleConflict = isInventoryConflict(settle.error);
  const hasRowDraft = (preview.data?.items.length ?? 0) > 0 && cashDue > 0 && rows !== undefined
    && (rows.length > 1
      || rows[0]?.account_id !== 1
      || (rows[0]?.amount.trim() !== "" && rows[0]?.amount.trim() !== String(cashDue))
      || rows[0]?.reference.trim() !== "");
  const hasDraft = note.trim() !== "" || hasRowDraft;
  useDraftGuard(settle.locked || hasDraft, settle.locked ? UNCERTAIN_MESSAGE : undefined);
  useReportUncertainLock(`settlement-${store.id}`, settle.locked, onLockedChange);
  useReportUncertainLock(`settlement-${store.id}`, hasDraft && !settle.locked, onDirtyChange);
  // Pesan server ditampilkan apa adanya, mis. total setoran melebihi
  // batas aman (overflow), bukan diganti pesan generik gagal muat.
  const previewErrorMessage = preview.error instanceof Error
    ? preview.error.message : "Rekap toko gagal dimuat.";

  const settlements = useMemo(() => history.data?.pages.flatMap((page) => page.settlements) ?? [], [history.data]);
  const historyTotal = history.data?.pages[0]?.total ?? settlements.length;
  const historySection = <section className="grid gap-1.5">
    <SectionLabel>Riwayat settlement</SectionLabel>
    {history.isPending ? <p role="status" className="text-sm text-muted-foreground">Memuat riwayat…</p>
      : history.isError && settlements.length === 0
        ? <CatalogState status={{ kind: "error", message: "Riwayat settlement gagal dimuat.", onRetry: () => { void history.refetch(); } }} />
        : settlements.length === 0
          ? <InsetGroup><p className="px-4 py-3.5 text-sm text-muted-foreground">Belum ada settlement untuk toko ini.</p></InsetGroup>
          : <>
            <p className="px-1 text-xs text-muted-foreground tabular-nums">
              Menampilkan {settlements.length} dari {historyTotal} settlement
              {settlements.length < historyTotal && ` · sisa ${historyTotal - settlements.length}`}
            </p>
            <InsetGroup as="ul" ariaLabel="Riwayat settlement">
              {settlements.map((settlement) => <li key={settlement.id} className="grid gap-1 px-4 py-3.5 text-sm">
                <p className="flex flex-wrap justify-between gap-2">
                  <span className="font-semibold text-foreground">{orderDate.format(settlement.created_at * 1000)} WIB</span>
                  <span className="font-semibold tabular-nums">Bayar {formatRupiah(settlement.cash_paid)}</span>
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Share {formatRupiah(settlement.gross_share)} · Potongan {formatRupiah(settlement.total_deduction)}
                  {" · "}Setoran {formatRupiah(settlement.total_due)}
                  {settlement.credit_applied > 0 && <> · Kredit {formatRupiah(settlement.credit_applied)}</>}
                </p>
                {(settlement.items ?? []).map((item) => (
                  <div key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 pt-0.5 text-xs">
                    <span className="font-medium text-foreground wrap-anywhere">{item.item_name}</span>
                    <span className="inline-flex items-baseline gap-2.5 tabular-nums">
                      <QuantityValue value={catalogNumber.format(item.quantity)} scale="order" />
                      <span className="text-muted-foreground">setoran {formatRupiah(item.due_amount)}</span>
                    </span>
                  </div>
                ))}
                {(settlement.payments ?? []).map((payment) => (
                  <p key={payment.id} className="text-xs text-muted-foreground">
                    {payment.account_label} · {formatRupiah(payment.amount)}
                  </p>
                ))}
                {settlement.note && <p className="text-xs text-muted-foreground">{settlement.note}</p>}
              </li>)}
            </InsetGroup>
            {history.hasNextPage && (
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                disabled={history.isFetchingNextPage}
                onClick={() => { void history.fetchNextPage(); }}>
                {history.isFetchingNextPage ? "Memuat…" : `Muat lagi (sisa ${historyTotal - settlements.length})`}
              </Button>
            )}
            {history.isFetchNextPageError && (
              <p role="alert" className="text-sm text-destructive">
                Halaman riwayat berikut gagal dimuat. Tekan Muat lagi untuk mencoba lagi.
              </p>
            )}
          </>}
  </section>;

  // Retry settlement asli tetap tersedia walau preview gagal dimuat ulang
  // atau eligible sudah kosong karena kiriman pertama sebenarnya berhasil.
  const retryBlock = <>
    <UncertainFeedback error={settle.error} busy={settle.busy}
      retryOnly={settle.retryOnly} onRetry={settle.retry} />
    {settleConflict && (
      <div role="alert" className="grid gap-2 rounded-search bg-secondary p-3 text-sm">
        <p>Total setoran, barang eligible, atau kredit toko berubah saat konfirmasi. Muat ulang rekap terbaru sebelum mengirim ulang.</p>
        <Button type="button" variant="secondary" className="h-11 justify-self-start rounded-full px-4"
          onClick={() => { settle.reset(); void preview.refetch(); }}>
          Tinjau ulang rekap
        </Button>
      </div>
    )}
  </>;

  if (preview.isPending && !settle.locked) return <CatalogState status={{ kind: "loading" }} />;
  if (preview.isError && !preview.data) {
    return <div className="grid gap-3">
      {retryBlock}
      <CatalogState status={{ kind: "error", message: previewErrorMessage, onRetry: () => { void preview.refetch(); } }} />
      {historySection}
    </div>;
  }
  const data = preview.data;
  if (!data) {
    return <div className="grid gap-3">{retryBlock}{historySection}</div>;
  }

  return <div className="grid gap-3">
    {preview.isError && <div role="alert" className="grid gap-2 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
      <p>{previewErrorMessage}</p>
      <p>Angka di bawah adalah rekap terakhir yang berhasil dimuat dan belum tentu terbaru.</p>
      <Button type="button" variant="secondary" className="h-11 justify-self-start rounded-full px-4"
        disabled={navigationLocked}
        onClick={() => { void preview.refetch(); }}>
        Muat ulang rekap
      </Button>
    </div>}
    <InsetGroup className="text-sm tabular-nums">
      <div className="px-4 py-3.5">
        <p className="text-xs font-medium text-muted-foreground">Bayar aktual · {data.store_name}</p>
        <p className="mt-1 text-[24px] leading-tight font-semibold tracking-[-0.02em] text-foreground">{formatRupiah(data.cash_due)}</p>
      </div>
      <div className="grid gap-1.5 px-4 py-3 text-[13.5px]">
        <p className="flex justify-between"><span className="text-muted-foreground">Barang eligible</span><span>{data.items.length} baris</span></p>
        <p className="flex justify-between"><span className="text-muted-foreground">Total share</span><span>{formatRupiah(data.gross_share)}</span></p>
        <p className="flex justify-between"><span className="text-muted-foreground">Total potongan</span><span>-{formatRupiah(data.total_deduction)}</span></p>
        <p className="flex justify-between font-semibold"><span>Total setoran</span><span>{formatRupiah(data.total_due)}</span></p>
        <p className="flex justify-between"><span className="text-muted-foreground">Kredit toko dipakai</span><span>-{formatRupiah(data.credit_applied)}</span></p>
        <p className="pt-1 text-xs text-muted-foreground">
          Hanya barang lunas, sudah diserahkan, harga dan potongan lengkap, dan belum disetor.
          Barang pending atau belum diserahkan tidak masuk. Settlement manual kapan saja,
          dibayar penuh saat konfirmasi, tanpa cicilan.
        </p>
        {data.credit_balance > data.credit_applied && (
          <p className="text-xs font-medium text-info">Sisa kredit setelah settlement: {formatRupiah(data.credit_balance - data.credit_applied)}</p>
        )}
      </div>
    </InsetGroup>
    {data.items.map((item) => <SynergyItemCard key={item.id} item={item}
      disabled={navigationLocked} onLockedChange={onLockedChange} onDirtyChange={onDirtyChange} />)}
    {retryBlock}
    {data.items.length > 0 && <>
      {cashDue > 0
        ? <PaymentEntries label="Sumber uang setoran (tunai/rekening, boleh kombinasi)" target={cashDue}
            rows={effectiveRows} onChange={setRows} disabled={settle.locked} />
        : <p className="rounded-search bg-secondary p-3 text-sm">Settlement tertutup kredit toko; tidak ada uang aktual yang dibayar.</p>}
      <Field label="Catatan settlement (opsional)">
        <input className={fieldClass} maxLength={300} value={note} disabled={settle.locked}
          onChange={(event) => setNote(event.currentTarget.value)} />
      </Field>
      {paymentError && <p role="alert" className="text-sm text-destructive">{paymentError}</p>}
      <Button type="button" className="h-[50px] rounded-full text-base font-semibold"
        disabled={!!paymentError || navigationLocked || settleConflict || preview.isError}
        onClick={() => settle.send({
          expectedTotalDue: data.total_due,
          payments: cashDue > 0 ? toPaymentEntries(effectiveRows) : [], note: note.trim(),
        })}>
        Konfirmasi settlement {formatRupiah(data.cash_due)}
      </Button>
    </>}
    {historySection}
  </div>;
}
