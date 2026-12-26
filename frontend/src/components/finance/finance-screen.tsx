import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { dailyReportKey } from "@/api/daily-report";
import {
  correctFinanceEntry, createManualFinance, fetchFinance, financeCategoryLabels, financeKey,
  type FinanceCategory, type FinanceEntry,
} from "@/api/finance";
import { orderDate } from "@/api/orders";
import { fetchPaymentAccounts, paymentAccountsKey } from "@/api/payments";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, SectionLabel, SegmentedControl } from "@/components/layout/inset-ui";
import { Field, fieldClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { parseRupiahAmount } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { UNCERTAIN_MESSAGE, useUncertainMutation } from "@/lib/use-uncertain-mutation";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";

const manualIncomeCategories: { id: string; label: string }[] = [
  { id: "mama_order_payment", label: "Pembayaran pesanan Mamah" },
];

const manualExpenseCategories: { id: string; label: string }[] = [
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
  const summary = useInfiniteQuery({
    queryKey: [...financeKey, params.toString()],
    queryFn: ({ signal, pageParam }) => {
      const query = new URLSearchParams(params);
      if (pageParam) query.set("cursor", pageParam);
      return fetchFinance(query, signal);
    },
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const accounts = useQuery({
    queryKey: paymentAccountsKey,
    queryFn: ({ signal }) => fetchPaymentAccounts(false, signal),
  });

  const [manualDirection, setManualDirection] = useState<"in" | "out">("in");
  const [manualCategory, setManualCategory] = useState("mama_order_payment");
  const [manualAmount, setManualAmount] = useState("");
  const [manualAccount, setManualAccount] = useState(1);
  const [manualDate, setManualDate] = useState(todayWib());
  const [manualNote, setManualNote] = useState("");
  const activeManualCategories = manualDirection === "in" ? manualIncomeCategories : manualExpenseCategories;
  const addManual = useUncertainMutation({
    mutationFn: ({ payload, key }: {
      payload: { category: string; amount: number; account_id: number; occurred_at: number; note: string };
      key: string;
    }) => createManualFinance(payload, key),
    persist: ({ payload }) => ({
      scope: "finance:manual",
      kindLabel: payload.category === "mama_order_payment" ? "Catatan uang masuk kas" : "Catatan pengeluaran kas",
    }),
    invalidate: [financeKey, dailyReportKey],
    onSuccess: (_data, payload) => {
      setManualAmount("");
      setManualNote("");
      emitToast({
        title: payload.category === "mama_order_payment" ? "Uang masuk tercatat" : "Pengeluaran manual tercatat",
      });
    },
    onRecoveredCommit: () => {
      setManualAmount("");
      setManualNote("");
    },
  });

  const [correcting, setCorrecting] = useState<FinanceEntry>();
  const [correctionReason, setCorrectionReason] = useState("");
  const correct = useUncertainMutation({
    mutationFn: ({ payload, key }: { payload: { id: number; reason: string }; key: string }) =>
      correctFinanceEntry(payload.id, payload.reason, key),
    persist: ({ payload }) => ({
      scope: `finance:correction:${payload.id}`,
      kindLabel: "Koreksi catatan Buku Kas",
    }),
    invalidate: [financeKey, dailyReportKey],
    onSuccess: () => {
      setCorrecting(undefined);
      setCorrectionReason("");
      emitToast({ title: "Koreksi tercatat", detail: "Catatan lama tetap tersimpan sebagai histori." });
    },
    onRecoveredCommit: () => {
      setCorrecting(undefined);
      setCorrectionReason("");
    },
  });
  const locked = addManual.locked || correct.locked;
  useDraftGuard(locked || manualAmount.trim() !== "" || manualNote.trim() !== ""
    || correctionReason.trim() !== "",
  locked ? UNCERTAIN_MESSAGE : undefined);

  const data = summary.data?.pages[0];
  const entries = useMemo(() => summary.data?.pages.flatMap((page) => page.entries) ?? [], [summary.data]);
  const methodLabel = (method: string) =>
    method === "cash" ? "Tunai" : method === "transfer" ? "Transfer" : "Tidak diketahui";

  return <AppLayout navigation={{ activeTab: "menu" }}>
    <ScreenHeader title="Buku Kas" back={getSectionReturnHash("kas", "#/beranda")}
      subtitle="Uang masuk dan keluar tercatat, bukan laba atau saldo" />
    <div className="grid gap-4">
      <SegmentedControl
        label="Periode buku kas"
        value={period as "day" | "week" | "month" | "all"}
        disabled={locked}
        options={[
          { id: "day", label: "Hari" },
          { id: "week", label: "Minggu" },
          { id: "month", label: "Bulan" },
          { id: "all", label: "Semua" },
        ]}
        onChange={(next) => setPeriod(next)}
      />
      <div className="grid grid-cols-2 gap-2">
        <Field label="Tanggal acuan (WIB)">
          <input type="date" className={fieldClass} value={date} disabled={locked || period === "all"}
            onChange={(event) => setDate(event.currentTarget.value)} />
        </Field>
        <Field label="Kas / rekening">
          <select className={fieldClass} disabled={locked} value={accountId}
            onChange={(event) => setAccountId(Number(event.currentTarget.value))}>
            <option value={0}>Semua rekening</option>
            {(accounts.data?.accounts ?? []).map((account) => (
              <option key={account.id} value={account.id}>{account.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Jenis">
          <select className={fieldClass} disabled={locked} value={direction} onChange={(event) => setDirection(event.currentTarget.value)}>
            <option value="">Masuk & keluar</option>
            <option value="in">Uang masuk</option>
            <option value="out">Uang keluar</option>
          </select>
        </Field>
        <Field label="Kategori">
          <select className={fieldClass} disabled={locked} value={category} onChange={(event) => setCategory(event.currentTarget.value)}>
            <option value="">Semua kategori</option>
            {(Object.entries(financeCategoryLabels) as [FinanceCategory, string][]).map(([id, label]) => (
              <option key={id} value={id}>{label}</option>
            ))}
          </select>
        </Field>
      </div>

      <UncertainFeedback error={addManual.error} busy={addManual.busy}
        retryOnly={addManual.retryOnly} onRetry={addManual.retry} />
      <UncertainFeedback error={correct.error} busy={correct.busy}
        retryOnly={correct.retryOnly} onRetry={correct.retry} />
      {summary.isPending ? <CatalogState status={{ kind: "loading" }} />
        : summary.isError && !data ? <CatalogState status={{ kind: "error", message: "Buku kas gagal dimuat.", onRetry: () => { void summary.refetch(); } }} />
        : data && <>
          <InsetGroup ariaLabel="Ringkasan buku kas">
            <div className="px-4 py-4 tabular-nums">
              <p className="text-xs font-medium text-muted-foreground">Selisih kas tercatat</p>
              <p className="mt-1 text-[30px] leading-[1.12] font-semibold tracking-[-0.03em] text-foreground">
                {formatRupiah(data.difference)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Selisih ini bukan laba dan bukan saldo rekening.
              </p>
            </div>
            <dl className="grid grid-cols-2 divide-x divide-border/70 tabular-nums">
              <div className="px-4 py-3">
                <dt className="text-xs text-muted-foreground">Uang masuk</dt>
                <dd className="mt-1 text-[18px] leading-tight font-semibold text-ready wrap-anywhere">+{formatRupiah(data.total_in)}</dd>
              </div>
              <div className="px-4 py-3">
                <dt className="text-xs text-muted-foreground">Uang keluar</dt>
                <dd className="mt-1 text-[18px] leading-tight font-semibold text-destructive wrap-anywhere">-{formatRupiah(data.total_out)}</dd>
              </div>
            </dl>
            <div className="grid gap-1.5 px-4 py-3 text-[13px] tabular-nums">
              {Object.entries(data.by_method).map(([method, totals]) => (
                <p key={method} className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium text-foreground">{methodLabel(method)}</span>
                  <span className="text-muted-foreground">Masuk {formatRupiah(totals.in)} · Keluar {formatRupiah(totals.out)}</span>
                </p>
              ))}
              {data.by_account.map((account) => (
                <p key={`${account.account_id}-${account.account_label}`} className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                  <span>{account.account_label}</span>
                  <span>Masuk {formatRupiah(account.in)} · Keluar {formatRupiah(account.out)}</span>
                </p>
              ))}
              <details className="text-xs text-muted-foreground">
                <summary className="app-control inline-flex min-h-11 cursor-pointer items-center font-medium text-info">
                  Ketentuan pencatatan kas
                </summary>
                <p className="pt-1 pb-1 leading-relaxed">
                  Kredit toko tidak masuk kas; settlement hanya mencatat uang aktual yang dibayar.
                  Catatan manual yang sudah dikoreksi dan baris pembaliknya tetap tampil di riwayat
                  tetapi tidak dihitung sebagai arus kas. Filter harian, mingguan, dan bulanan tidak
                  memasukkan histori lama yang waktu aktualnya tidak diketahui (pilih Semua untuk melihat total keseluruhan).
                </p>
              </details>
            </div>
          </InsetGroup>

          <section>
            <SectionLabel>Catat kas manual</SectionLabel>
            <div className={`grid gap-3 ${panelClass}`}>
              <SegmentedControl
                label="Jenis catatan manual"
                value={manualDirection}
                disabled={locked}
                options={[
                  { id: "in", label: "Uang masuk" },
                  { id: "out", label: "Uang keluar" },
                ]}
                onChange={(next) => {
                  setManualDirection(next);
                  setManualCategory(next === "in" ? "mama_order_payment" : "salary");
                }}
              />
              <div className="grid grid-cols-2 gap-2">
                <Field label="Kategori">
                  <select className={fieldClass} disabled={locked} value={manualCategory}
                    onChange={(event) => setManualCategory(event.currentTarget.value)}>
                    {activeManualCategories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </Field>
                <Field label="Nominal (Rp)">
                  <input className={fieldClass} disabled={locked} inputMode="numeric" value={manualAmount}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setManualAmount(event.currentTarget.value)} />
                </Field>
                <Field label={manualDirection === "in" ? "Rekening / tunai" : "Sumber dana"}>
                  <select className={fieldClass} disabled={locked} value={manualAccount}
                    onChange={(event) => setManualAccount(Number(event.currentTarget.value))}>
                    {(accounts.data?.accounts ?? []).filter((account) => account.active).map((account) => (
                      <option key={account.id} value={account.id}>{account.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Tanggal (WIB)">
                  <input type="date" className={fieldClass} disabled={locked} value={manualDate}
                    onChange={(event) => setManualDate(event.currentTarget.value)} />
                </Field>
              </div>
              <Field label="Catatan">
                <input className={fieldClass} disabled={locked} maxLength={300} value={manualNote}
                  placeholder={manualDirection === "in" ? "Contoh: Pembayaran WA Mamah" : ""}
                  onChange={(event) => setManualNote(event.currentTarget.value)} />
              </Field>
              {manualDirection === "in" && (
                <p className="text-xs text-muted-foreground">
                  Masuk ke total kas &amp; Rekap Harian sesuai tanggal WIB tanpa mengubah stok, pesanan, atau settlement.
                </p>
              )}
              <Button type="button" className="h-11 rounded-full px-4 font-semibold"
                disabled={parseRupiahAmount(manualAmount) === undefined || !manualAccount || !manualDate || locked}
                onClick={() => addManual.send({
                  category: manualCategory,
                  amount: parseRupiahAmount(manualAmount)!,
                  account_id: manualAccount,
                  // Tanggal dipilih sebagai hari WIB; jam tengah hari agar tidak geser hari.
                  occurred_at: Math.floor(new Date(`${manualDate}T12:00:00+07:00`).getTime() / 1000),
                  note: manualNote.trim(),
                })}>
                {manualDirection === "in" ? "Catat uang masuk" : "Catat pengeluaran"}
              </Button>
            </div>
          </section>

          {correcting && <div className={`grid gap-2.5 ${panelClass}`}>
            <h2 className="text-[15px] font-semibold">Koreksi catatan manual</h2>
            <p className="text-xs text-muted-foreground">
              {financeCategoryLabels[correcting.category]} · {formatRupiah(correcting.amount)}.
              Koreksi membuat baris pembalik; catatan lama tidak dihapus.
            </p>
            <Field label="Alasan koreksi">
              <input className={fieldClass} disabled={locked} maxLength={300} value={correctionReason}
                onChange={(event) => setCorrectionReason(event.currentTarget.value)} />
            </Field>
            <div className="flex gap-2">
              <Button type="button" className="h-11 rounded-full px-4"
                disabled={!correctionReason.trim() || locked}
                onClick={() => correct.send({ id: correcting.id, reason: correctionReason.trim() })}>
                Simpan koreksi
              </Button>
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                disabled={locked} onClick={() => setCorrecting(undefined)}>Batal</Button>
            </div>
          </div>}

          <section className="grid gap-1.5">
            <SectionLabel
              action={<span className="text-xs font-normal text-muted-foreground tabular-nums">{entries.length}/{data.total_entries} catatan</span>}
            >
              Riwayat kas
            </SectionLabel>
            {entries.length === 0
              ? <InsetGroup><p className="px-4 py-3.5 text-sm text-muted-foreground">Tidak ada catatan pada filter ini.</p></InsetGroup>
              : <InsetGroup as="ul" ariaLabel="Riwayat kas">
                {entries.map((entry) => <li key={entry.id} className="grid gap-1 px-4 py-3.5 text-sm">
                  <p className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[15px] font-semibold text-foreground">{financeCategoryLabels[entry.category]}</span>
                    <span className={`text-[15.5px] font-semibold tabular-nums ${entry.direction === "in" ? "text-ready" : "text-destructive"}`}>
                      {entry.direction === "in" ? "+" : "-"}{formatRupiah(entry.amount)}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {entry.account_label} · {methodLabel(entry.method)}
                    {" · "}{orderDate.format(entry.occurred_at * 1000)} WIB
                    {entry.is_historical ? " · Waktu estimasi (histori lama)" : ""}
                    {entry.correction_of ? ` · Koreksi catatan #${entry.correction_of}` : ""}
                  </p>
                  {entry.note && <p className="text-xs text-muted-foreground wrap-anywhere">{entry.note}</p>}
                  {entry.source_kind === "manual" && (
                    <Button type="button" variant="secondary" className="mt-1 h-11 justify-self-start rounded-full px-3.5 text-xs"
                      disabled={locked} onClick={() => setCorrecting(entry)}>Koreksi catatan ini</Button>
                  )}
                </li>)}
              </InsetGroup>}
            {summary.hasNextPage && (
              <Button type="button" variant="secondary" className="mt-1 h-11 rounded-full px-4"
                disabled={summary.isFetchingNextPage || locked}
                onClick={() => { void summary.fetchNextPage(); }}>
                {summary.isFetchingNextPage ? "Memuat…" : `Muat lagi (sisa ${data.total_entries - entries.length})`}
              </Button>
            )}
            {summary.isFetchNextPageError && (
              <p role="alert" className="text-sm text-destructive">Halaman berikut gagal dimuat. Tekan Muat lagi untuk mencoba lagi.</p>
            )}
          </section>
        </>}
    </div>
  </AppLayout>;
}
