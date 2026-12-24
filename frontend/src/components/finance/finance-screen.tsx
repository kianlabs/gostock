import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  correctFinanceEntry, createManualFinance, fetchFinance, financeCategoryLabels, financeKey,
  type FinanceCategory, type FinanceEntry,
} from "@/api/finance";
import { generateRequestKey } from "@/api/inventory";
import { orderDate } from "@/api/orders";
import { fetchPaymentAccounts, paymentAccountsKey } from "@/api/payments";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { Feedback, Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { parseRupiahAmount } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import { useDraftGuard } from "@/lib/use-draft-guard";

const manualCategories: { id: string; label: string }[] = [
  { id: "salary", label: "Ambil gaji" },
  { id: "opp_plastic", label: "Plastik OPP" },
  { id: "tape", label: "Lakban" },
  { id: "packing", label: "Perlengkapan packing" },
  { id: "other_operational", label: "Operasional lainnya" },
];

function todayWib(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
}

export function FinanceScreen() {
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState("month");
  const [date, setDate] = useState(todayWib());
  const [accountId, setAccountId] = useState(0);
  const [direction, setDirection] = useState("");
  const [category, setCategory] = useState("");
  const params = useMemo(() => {
    const next = new URLSearchParams({ period, limit: "200" });
    if (period !== "all") next.set("date", date);
    if (accountId) next.set("account_id", String(accountId));
    if (direction) next.set("direction", direction);
    if (category) next.set("category", category);
    return next;
  }, [period, date, accountId, direction, category]);
  const summary = useQuery({
    queryKey: [...financeKey, params.toString()],
    queryFn: ({ signal }) => fetchFinance(params, signal),
  });
  const accounts = useQuery({
    queryKey: paymentAccountsKey,
    queryFn: ({ signal }) => fetchPaymentAccounts(false, signal),
  });

  const [manualCategory, setManualCategory] = useState("salary");
  const [manualAmount, setManualAmount] = useState("");
  const [manualAccount, setManualAccount] = useState(1);
  const [manualDate, setManualDate] = useState(todayWib());
  const [manualNote, setManualNote] = useState("");
  const [manualKey, setManualKey] = useState(generateRequestKey);
  const releaseDraft = useDraftGuard(manualAmount.trim() !== "" || manualNote.trim() !== "");
  const addManual = useMutation({
    mutationFn: () => createManualFinance({
      category: manualCategory,
      amount: parseRupiahAmount(manualAmount)!,
      account_id: manualAccount,
      // Tanggal dipilih sebagai hari WIB; jam tengah hari agar tidak geser hari.
      occurred_at: Math.floor(new Date(`${manualDate}T12:00:00+07:00`).getTime() / 1000),
      note: manualNote.trim(),
    }, manualKey),
    onSuccess: async () => {
      releaseDraft();
      setManualKey(generateRequestKey());
      setManualAmount("");
      setManualNote("");
      await queryClient.invalidateQueries({ queryKey: financeKey });
      emitToast({ title: "Pengeluaran manual tercatat" });
    },
  });

  const [correcting, setCorrecting] = useState<FinanceEntry>();
  const [correctionReason, setCorrectionReason] = useState("");
  const correct = useMutation({
    mutationFn: () => correctFinanceEntry(correcting!.id, correctionReason.trim()),
    onSuccess: async () => {
      setCorrecting(undefined);
      setCorrectionReason("");
      await queryClient.invalidateQueries({ queryKey: financeKey });
      emitToast({ title: "Koreksi tercatat", detail: "Catatan lama tetap tersimpan sebagai histori." });
    },
  });

  const data = summary.data;
  const methodLabel = (method: string) =>
    method === "cash" ? "Tunai" : method === "transfer" ? "Transfer" : "Tidak diketahui";

  return <AppLayout navigation={{ activeTab: "orders" }}>
    <ScreenHeader title="Buku Kas" back="#/beranda"
      subtitle="Uang masuk dan keluar tercatat, bukan laba atau saldo" />
    <div className="grid gap-3">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Periode">
          <select className={fieldClass} value={period} onChange={(event) => setPeriod(event.currentTarget.value)}>
            <option value="day">Harian</option>
            <option value="week">Mingguan (Senin–Minggu)</option>
            <option value="month">Bulanan</option>
            <option value="all">Semua</option>
          </select>
        </Field>
        <Field label="Tanggal acuan (WIB)">
          <input type="date" className={fieldClass} value={date} disabled={period === "all"}
            onChange={(event) => setDate(event.currentTarget.value)} />
        </Field>
        <Field label="Kas / rekening">
          <select className={fieldClass} value={accountId}
            onChange={(event) => setAccountId(Number(event.currentTarget.value))}>
            <option value={0}>Semua kas/rekening</option>
            {(accounts.data?.accounts ?? []).map((account) => (
              <option key={account.id} value={account.id}>{account.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Jenis">
          <select className={fieldClass} value={direction} onChange={(event) => setDirection(event.currentTarget.value)}>
            <option value="">Masuk & keluar</option>
            <option value="in">Uang masuk</option>
            <option value="out">Uang keluar</option>
          </select>
        </Field>
      </div>
      <Field label="Kategori">
        <select className={fieldClass} value={category} onChange={(event) => setCategory(event.currentTarget.value)}>
          <option value="">Semua kategori</option>
          {(Object.entries(financeCategoryLabels) as [FinanceCategory, string][]).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
      </Field>

      {summary.isPending ? <CatalogState status={{ kind: "loading" }} />
        : summary.isError ? <CatalogState status={{ kind: "error", message: "Buku kas gagal dimuat.", onRetry: () => { void summary.refetch(); } }} />
        : data && <>
          <section className="grid gap-1 rounded-motif bg-card p-4 tabular-nums" aria-label="Ringkasan buku kas">
            <p className="flex justify-between"><span>Total uang masuk</span><strong className="text-ready">{formatRupiah(data.total_in)}</strong></p>
            <p className="flex justify-between"><span>Total uang keluar</span><strong className="text-destructive">{formatRupiah(data.total_out)}</strong></p>
            <p className="flex justify-between border-t pt-2 text-lg font-semibold">
              <span>Selisih kas tercatat</span><span>{formatRupiah(data.difference)}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              Selisih ini bukan laba dan bukan saldo rekening. Kredit toko tidak masuk kas;
              settlement hanya mencatat uang aktual yang dibayar.
            </p>
            <div className="mt-2 grid gap-1 text-sm">
              {Object.entries(data.by_method).map(([method, totals]) => (
                <p key={method} className="flex flex-wrap justify-between gap-2">
                  <span>{methodLabel(method)}</span>
                  <span>Masuk {formatRupiah(totals.in)} · Keluar {formatRupiah(totals.out)}</span>
                </p>
              ))}
              {data.by_account.map((account) => (
                <p key={`${account.account_id}-${account.account_label}`} className="flex flex-wrap justify-between gap-2 text-muted-foreground">
                  <span>{account.account_label}</span>
                  <span>Masuk {formatRupiah(account.in)} · Keluar {formatRupiah(account.out)}</span>
                </p>
              ))}
            </div>
          </section>

          <section className="grid gap-2 rounded-motif bg-card p-4">
            <h2 className="font-semibold">Catat pengeluaran manual</h2>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Kategori">
                <select className={fieldClass} value={manualCategory}
                  onChange={(event) => setManualCategory(event.currentTarget.value)}>
                  {manualCategories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </Field>
              <Field label="Nominal (Rp)">
                <input className={fieldClass} inputMode="numeric" value={manualAmount}
                  onChange={(event) => setManualAmount(event.currentTarget.value)} />
              </Field>
              <Field label="Sumber dana">
                <select className={fieldClass} value={manualAccount}
                  onChange={(event) => setManualAccount(Number(event.currentTarget.value))}>
                  {(accounts.data?.accounts ?? []).filter((account) => account.active).map((account) => (
                    <option key={account.id} value={account.id}>{account.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Tanggal (WIB)">
                <input type="date" className={fieldClass} value={manualDate}
                  onChange={(event) => setManualDate(event.currentTarget.value)} />
              </Field>
            </div>
            <Field label="Catatan">
              <input className={fieldClass} maxLength={300} value={manualNote}
                onChange={(event) => setManualNote(event.currentTarget.value)} />
            </Field>
            <Feedback error={addManual.error} pending={addManual.isPending} />
            <Button type="button" className="h-11 rounded-full px-4"
              disabled={parseRupiahAmount(manualAmount) === undefined || !manualAccount || !manualDate || addManual.isPending}
              onClick={() => addManual.mutate()}>
              Catat pengeluaran
            </Button>
          </section>

          {correcting && <section className="grid gap-2 rounded-motif bg-card p-4">
            <h2 className="font-semibold">Koreksi catatan manual</h2>
            <p className="text-sm text-muted-foreground">
              {financeCategoryLabels[correcting.category]} · {formatRupiah(correcting.amount)}.
              Koreksi membuat baris pembalik; catatan lama tidak dihapus.
            </p>
            <Field label="Alasan koreksi">
              <input className={fieldClass} maxLength={300} value={correctionReason}
                onChange={(event) => setCorrectionReason(event.currentTarget.value)} />
            </Field>
            <Feedback error={correct.error} pending={correct.isPending} />
            <div className="flex gap-2">
              <Button type="button" className="h-11 rounded-full px-4"
                disabled={!correctionReason.trim() || correct.isPending} onClick={() => correct.mutate()}>
                Simpan koreksi
              </Button>
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                onClick={() => setCorrecting(undefined)}>Batal</Button>
            </div>
          </section>}

          <section className="grid gap-2">
            <h2 className="font-semibold">Riwayat kas</h2>
            {data.entries.length === 0
              ? <p className="rounded-motif bg-card p-4 text-sm text-muted-foreground">Tidak ada catatan pada filter ini.</p>
              : <ul className="divide-y divide-border rounded-motif bg-card px-3">
                {data.entries.map((entry) => <li key={entry.id} className="grid gap-0.5 py-3 text-sm">
                  <p className="flex flex-wrap justify-between gap-2">
                    <span className="font-semibold">{financeCategoryLabels[entry.category]}</span>
                    <span className={`tabular-nums ${entry.direction === "in" ? "text-ready" : "text-destructive"}`}>
                      {entry.direction === "in" ? "+" : "-"}{formatRupiah(entry.amount)}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {entry.account_label} · {methodLabel(entry.method)}
                    {" · "}{orderDate.format(entry.occurred_at * 1000)} WIB
                    {entry.is_historical ? " · Histori lama" : ""}
                    {entry.correction_of ? ` · Koreksi catatan #${entry.correction_of}` : ""}
                  </p>
                  {entry.note && <p className="text-xs text-muted-foreground wrap-anywhere">{entry.note}</p>}
                  {entry.source_kind === "manual" && (
                    <Button type="button" variant="ghost" className="h-11 justify-start rounded-full px-3 text-xs"
                      onClick={() => setCorrecting(entry)}>Koreksi catatan ini</Button>
                  )}
                </li>)}
              </ul>}
          </section>
        </>}
    </div>
  </AppLayout>;
}
