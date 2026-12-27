import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { dailyReportKey } from "@/api/daily-report";
import { dashboardKey } from "@/api/dashboard";
import { isInventoryConflict } from "@/api/inventory";
import { ordersKey } from "@/api/orders";
import {
  fulfillmentLabels, physicalLabels, settlementLabels, synergyItemAction, synergyKey,
  type SynergyItem, type SynergyItemAction,
} from "@/api/synergy";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { QuantityValue, StatusDot, type SemanticTone } from "@/components/layout/inset-ui";
import { PaymentEntries } from "@/components/orders/payment-entries";
import { paymentDraftError, parseRupiahAmount, toPaymentEntries, type PaymentEntryDraft } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import {
  UNCERTAIN_MESSAGE, useReportUncertainLock, useUncertainMutation, type UncertainLockReporter,
} from "@/lib/use-uncertain-mutation";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { useDraftGuard } from "@/lib/use-draft-guard";

const paymentLabels = { paid: "Lunas", unpaid: "Belum lunas", refunded: "Dikembalikan" } as const;

export function SynergyItemCard({ item, selectable, selected, onSelect, disabled, onLockedChange, onDirtyChange, hideCustomerLink }: {
  item: SynergyItem;
  selectable?: boolean;
  selected?: boolean;
  onSelect?: (selected: boolean) => void;
  disabled?: boolean;
  onLockedChange?: UncertainLockReporter;
  onDirtyChange?: UncertainLockReporter;
  hideCustomerLink?: boolean;
}) {
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<"price" | "cancel" | "return">();
  const [price, setPrice] = useState(item.share_price ? String(item.share_price) : "");
  const [deduction, setDeduction] = useState(item.deduction_per_pcs === undefined ? "" : String(item.deduction_per_pcs));
  const [expected, setExpected] = useState<SynergyItemAction["expected"]>();
  const [reason, setReason] = useState("");
  const [returnMethod, setReturnMethod] = useState<"cash" | "credit">("credit");
  const [refundRows, setRefundRows] = useState<PaymentEntryDraft[]>(() => [
    {
      account_id: 0,
      amount: (item.cancel_refund_required ?? 0) > 0 ? String(item.cancel_refund_required) : "",
      reference: `RETUR-${item.id}`,
    },
  ]);
  const [storeRows, setStoreRows] = useState<PaymentEntryDraft[]>([
    { account_id: 1, amount: item.settlement_due ? String(item.settlement_due) : "", reference: `TOKO-${item.id}` },
  ]);

  const mutation = useUncertainMutation({
    mutationFn: ({ payload, key }: { payload: SynergyItemAction; key: string }) =>
      synergyItemAction(item.id, payload, key).catch((error: unknown) => {
        // Kartu ini juga tampil di detail pesanan; muat nilai terbaru di keduanya.
        if (isInventoryConflict(error)) for (const queryKey of [synergyKey, ordersKey]) void queryClient.invalidateQueries({ queryKey });
        throw error;
      }),
    persist: () => ({
      scope: `synergy:item:${item.id}`,
      kindLabel: "Tindakan barang Sinergi",
    }),
    invalidate: [synergyKey, ordersKey, dashboardKey, dailyReportKey, ["partner-stores"], ["finance"]],
    onSuccess: () => {
      setPanel(undefined);
      emitToast({ title: "Barang Sinergi diperbarui", detail: `${item.store_name} · ${item.item_name}` });
    },
    onRecoveredCommit: () => {
      setPanel(undefined);
    },
  });
  useDraftGuard(mutation.locked, UNCERTAIN_MESSAGE);
  // Laporkan kunci kartu ini saja; prop disabled adalah kunci gabungan
  // dari induk dan tidak boleh ikut dilaporkan balik.
  useReportUncertainLock(`item-${item.id}`, mutation.locked, onLockedChange);
  useReportUncertainLock(`item-${item.id}`, panel !== undefined && !mutation.locked, onDirtyChange);
  const busy = mutation.locked || !!disabled;
  const act = (action: SynergyItemAction) => mutation.send(action);
  // Isian selalu dimulai dari nilai terbaru, dan nilai itulah yang dikirim
  // sebagai pembanding walau daftar dimuat ulang selama panel terbuka.
  function togglePrice() {
    if (panel === "price") { setPanel(undefined); return; }
    setPrice(item.share_price ? String(item.share_price) : "");
    setDeduction(item.deduction_per_pcs === undefined ? "" : String(item.deduction_per_pcs));
    setExpected({ share_price: item.share_price, deduction_per_pcs: item.deduction_per_pcs });
    setPanel("price");
  }
  const editable = item.settlement_status === "unsettled"
    && item.fulfillment_status !== "cancelled" && item.fulfillment_status !== "returned";
  // Gunakan perhitungan otoritatif backend (kelebihan bayar aktual setelah
  // barang keluar dari tagihan), bukan asumsi harga penuh / status paid (NEW06).
  const refundTarget = item.cancel_refund_required ?? 0;
  const refundError = refundTarget > 0
    ? paymentDraftError(refundRows, refundTarget, { requireReference: true }) : undefined;
  const zeroDue = item.settlement_status === "settled" && (item.settlement_due ?? 0) === 0;
  const storeError = item.settlement_status === "settled" && !zeroDue && returnMethod === "cash"
    ? paymentDraftError(storeRows, item.settlement_due ?? 0, { requireReference: true }) : undefined;

  const fulfillmentTone: SemanticTone = item.fulfillment_status === "delivered" ? "ready"
    : item.fulfillment_status === "cancelled" || item.fulfillment_status === "returned" ? "destructive"
    : item.fulfillment_status === "picked_up" ? "info"
    : "keep";

  return <article className="grid gap-2.5 rounded-[14px] border border-border/80 bg-card p-4 dark:border-border/50">
    <div className="flex items-start gap-2.5">
      {selectable && <label className="-mt-2 -ml-2 grid size-11 shrink-0 cursor-pointer place-items-center">
        <input type="checkbox" className="size-5 accent-foreground" checked={!!selected} disabled={busy}
          aria-label={`Pilih ${item.item_name} untuk potongan massal`}
          onChange={(event) => onSelect?.(event.currentTarget.checked)} />
      </label>}
      <div className="min-w-0 flex-1">
        <p className="text-[15.5px] font-semibold text-foreground wrap-anywhere">{item.item_name}</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground wrap-anywhere">
          <span className="font-medium text-foreground">{item.store_name}</span>
          {item.variant_label && <> · {item.variant_label}</>}
        </p>
      </div>
      <div className="shrink-0 text-right tabular-nums">
        {item.share_total !== undefined
          ? <p className="text-[15.5px] font-semibold text-foreground">{formatRupiah(item.share_total)}</p>
          : <p className="text-xs font-semibold text-keep">Harga belum diisi</p>}
        {item.settlement_due !== undefined
          ? <p className="mt-0.5 text-xs text-muted-foreground">Setoran {formatRupiah(item.settlement_due)}</p>
          : <p className="mt-0.5 text-xs text-keep">Potongan belum lengkap</p>}
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <QuantityValue value={catalogNumber.format(item.quantity)} scale="synergy" />
      {item.customer_name && !hideCustomerLink && (
        <a className="app-control inline-flex min-h-11 items-center text-[13px] font-medium text-info underline" href={`#/pesanan/${item.order_id}`}>
          {item.customer_name}
        </a>
      )}
    </div>
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/60 pt-2 text-xs">
      <StatusDot tone={fulfillmentTone}>{fulfillmentLabels[item.fulfillment_status]}</StatusDot>
      <span aria-hidden="true" className="text-muted-foreground/50">·</span>
      <span className="text-muted-foreground">{physicalLabels[item.physical_status]}</span>
      <span aria-hidden="true" className="text-muted-foreground/50">·</span>
      <span className={item.payment_status === "paid" ? "font-medium text-ready" : item.payment_status === "refunded" ? "text-muted-foreground" : "font-medium text-keep"}>
        {paymentLabels[item.payment_status]}
      </span>
      <span aria-hidden="true" className="text-muted-foreground/50">·</span>
      <span className="text-muted-foreground">{settlementLabels[item.settlement_status]}</span>
    </div>
    {(item.share_price !== undefined || item.deduction_per_pcs !== undefined) && (
      <p className="text-xs text-muted-foreground tabular-nums">
        Share {item.share_price !== undefined ? `${formatRupiah(item.share_price)}/pcs` : "belum diisi"}
        {" · "}Potongan {item.deduction_per_pcs !== undefined ? `${formatRupiah(item.deduction_per_pcs)}/pcs` : "belum diisi"}
      </p>
    )}
    <UncertainFeedback error={mutation.error} busy={mutation.busy} retryOnly={mutation.retryOnly} onRetry={mutation.retry} />
    <div className="flex flex-wrap gap-2">
      {(item.fulfillment_status === "keep" || item.fulfillment_status === "reserved") && (
        <Button type="button" className="h-11 rounded-full px-4" disabled={busy}
          onClick={() => act({ action: "pickup" })}>Sudah diambil</Button>
      )}
      {item.physical_status === "awaiting_return_pickup" && (
        <Button type="button" className="h-11 rounded-full px-4" disabled={busy}
          onClick={() => act({ action: "return_pickup" })}>Ambil untuk dikembalikan</Button>
      )}
      {item.physical_status === "picked_up_for_return" && (
        <Button type="button" className="h-11 rounded-full px-4" disabled={busy}
          onClick={() => act({ action: "return_to_store" })}>Sudah dikembalikan ke toko</Button>
      )}
      {editable && (
        <Button type="button" variant="secondary" className="h-11 rounded-full px-4" disabled={busy}
          onClick={togglePrice}>Harga & potongan</Button>
      )}
      {(item.fulfillment_status === "keep" || item.fulfillment_status === "reserved" || item.fulfillment_status === "picked_up") && (
        <Button type="button" variant="ghost" className="h-11 rounded-full px-4 text-destructive" disabled={busy}
          onClick={() => setPanel(panel === "cancel" ? undefined : "cancel")}>Batalkan barang</Button>
      )}
      {(item.fulfillment_status === "delivered" || item.fulfillment_status === "return_pending") && (
        <Button type="button" variant="secondary" className="h-11 rounded-full px-4" disabled={busy}
          onClick={() => setPanel(panel === "return" ? undefined : "return")}>Retur barang</Button>
      )}
    </div>

    {panel === "price" && <div className="grid gap-2 rounded-search bg-secondary p-3">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Harga share / pcs (Rp)">
          <input className={fieldClass} disabled={busy} inputMode="numeric" value={price}
            onChange={(event) => setPrice(event.currentTarget.value)} />
        </Field>
        <Field label="Potongan / pcs (Rp)">
          <input className={fieldClass} disabled={busy} inputMode="numeric" value={deduction}
            placeholder="Kosong = belum tahu"
            onChange={(event) => setDeduction(event.currentTarget.value)} />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        Harga wajib sebelum totalan/pembayaran. Potongan wajib sebelum settlement.
        Setoran = (share − potongan) × pcs.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="h-11 rounded-full px-4" disabled={busy || parseRupiahAmount(price) === undefined}
          onClick={() => act({ action: "set_price", share_price: parseRupiahAmount(price), expected })}>Simpan harga</Button>
        <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
          disabled={busy || (deduction.trim() !== "" && deduction.trim() !== "0" && parseRupiahAmount(deduction) === undefined)}
          onClick={() => deduction.trim() === ""
            ? act({ action: "set_deduction", clear_deduction: true, expected })
            : act({ action: "set_deduction", deduction_per_pcs: deduction.trim() === "0" ? 0 : parseRupiahAmount(deduction), expected })}>
          Simpan potongan
        </Button>
      </div>
    </div>}

    {panel === "cancel" && <div className="grid gap-2 rounded-search bg-secondary p-3">
      <Field label="Alasan batal">
        <input className={fieldClass} disabled={busy} maxLength={300} value={reason}
          onChange={(event) => setReason(event.currentTarget.value)} />
      </Field>
      {item.physical_status === "set_aside" && (
        <p className="text-sm text-keep">Barang sudah disisihkan: tetap diambil lalu dikembalikan ke toko asal.</p>
      )}
      {item.physical_status === "picked_up" && (
        <p className="text-sm text-keep">Barang sudah diambil: kembalikan ke toko asal.</p>
      )}
      {refundTarget > 0 && <>
        <p className="text-sm">Kelebihan bayar pelanggan <strong>{formatRupiah(refundTarget)}</strong> wajib direfund pada transaksi yang sama.</p>
        <PaymentEntries label="Sumber refund ke pelanggan" target={refundTarget} rows={refundRows}
          onChange={setRefundRows} requireReference disabled={busy} />
        {refundError && <p role="alert" className="text-sm text-destructive">{refundError}</p>}
      </>}
      <Button type="button" variant="destructive" className="h-11 rounded-full px-4"
        disabled={busy || !!refundError}
        onClick={() => act({
          action: "cancel", reason,
          payments: refundTarget > 0 ? toPaymentEntries(refundRows) : undefined,
        })}>Konfirmasi batal</Button>
    </div>}

    {panel === "return" && <div className="grid gap-2 rounded-search bg-secondary p-3">
      <Field label="Alasan retur">
        <input className={fieldClass} disabled={busy} maxLength={300} value={reason}
          onChange={(event) => setReason(event.currentTarget.value)} />
      </Field>
      {zeroDue && (
        <p className="text-sm text-muted-foreground">
          Setoran barang ini Rp0, jadi retur selesai tanpa uang kembali dan tanpa kredit.
        </p>
      )}
      {item.settlement_status === "settled" && !zeroDue && <>
        <Field label="Pengembalian dari toko">
          <select className={fieldClass} disabled={busy} value={returnMethod}
            onChange={(event) => setReturnMethod(event.currentTarget.value as "cash" | "credit")}>
            <option value="credit">Kredit untuk settlement berikutnya</option>
            <option value="cash">Toko kembalikan uang sekarang</option>
          </select>
        </Field>
        <p className="text-sm text-muted-foreground">
          Nilai setoran barang ini {formatRupiah(item.settlement_due ?? 0)}.
          Kredit bukan pemasukan kas; uang kembali masuk buku kas.
        </p>
        {returnMethod === "cash" && <>
          <PaymentEntries label="Uang kembali dari toko masuk ke" target={item.settlement_due ?? 0}
            rows={storeRows} onChange={setStoreRows} requireReference disabled={busy} />
          {storeError && <p role="alert" className="text-sm text-destructive">{storeError}</p>}
        </>}
      </>}
      {refundTarget > 0 && <>
        <p className="text-sm">Refund ke pelanggan sebesar <strong>{formatRupiah(refundTarget)}</strong> dicatat bersamaan.</p>
        <PaymentEntries label="Sumber refund ke pelanggan" target={refundTarget} rows={refundRows}
          onChange={setRefundRows} requireReference disabled={busy} />
        {refundError && <p role="alert" className="text-sm text-destructive">{refundError}</p>}
      </>}
      <Button type="button" className="h-11 rounded-full px-4"
        disabled={busy || !!refundError || !!storeError}
        onClick={() => act({
          action: "return_confirm", reason,
          return_method: item.settlement_status === "settled" && !zeroDue ? returnMethod : undefined,
          payments: refundTarget > 0 ? toPaymentEntries(refundRows) : undefined,
          store_payments: item.settlement_status === "settled" && !zeroDue && returnMethod === "cash"
            ? toPaymentEntries(storeRows) : undefined,
        })}>Konfirmasi retur terkonfirmasi</Button>
    </div>}
  </article>;
}
