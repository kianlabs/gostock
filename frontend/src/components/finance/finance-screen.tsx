import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, ChevronDown, SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";
import { dailyReportKey } from "@/api/daily-report";
import {
  correctFinanceEntry, createManualFinance, currentWibTime, fetchFinance, financeCategoryLabels,
  financeKey, resolveManualOccurredAt, todayWibDate, type FinanceCategory, type FinanceEntry,
} from "@/api/finance";
import { orderDate } from "@/api/orders";
import { fetchPaymentAccounts, paymentAccountsKey } from "@/api/payments";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, SectionLabel, SegmentedControl } from "@/components/layout/inset-ui";
import { Field, fieldClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { parseRupiahAmount } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { UNCERTAIN_MESSAGE, useUncertainMutation } from "@/lib/use-uncertain-mutation";
import { cn } from "@/lib/utils";
import { selectOnFocus } from "@/lib/select-on-focus";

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

export function FinanceScreen() {
  const [period, setPeriod] = useState("month");
  const [date, setDate] = useState(() => todayWibDate());
  const [accountId, setAccountId] = useState(0);
  const [direction, setDirection] = useState("");
  const [category, setCategory] = useState("");
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [showFilters, setShowFilters] = useState(false);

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

  const [manualOpen, setManualOpen] = useState<"in" | "out" | null>(null);
  const [manualCategory, setManualCategory] = useState("mama_order_payment");
  const [manualAmount, setManualAmount] = useState("");
  const [manualAccount, setManualAccount] = useState(1);
  const [useCurrentTime, setUseCurrentTime] = useState(true);
  const [manualDate, setManualDate] = useState(() => todayWibDate());
  const [manualTime, setManualTime] = useState(() => currentWibTime());
  const [manualNote, setManualNote] = useState("");

  function openManual(kind: "in" | "out") {
    setManualOpen(kind);
    setManualCategory(kind === "in" ? "mama_order_payment" : "salary");
    setUseCurrentTime(true);
    setManualDate(todayWibDate());
    setManualTime(currentWibTime());
  }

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
      setUseCurrentTime(true);
      setManualOpen(null);
      emitToast({
        title: payload.category === "mama_order_payment" ? "Uang masuk tercatat" : "Pengeluaran manual tercatat",
      });
    },
    onRecoveredCommit: () => {
      setManualAmount("");
      setManualNote("");
      setUseCurrentTime(true);
      setManualOpen(null);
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
  useDraftGuard(
    locked || manualAmount.trim() !== "" || manualNote.trim() !== "" || correctionReason.trim() !== "",
    locked ? UNCERTAIN_MESSAGE : undefined,
  );

  const data = summary.data?.pages[0];
  const entries = useMemo(() => summary.data?.pages.flatMap((page) => page.entries) ?? [], [summary.data]);
  const methodLabel = (method: string) =>
    method === "cash" ? "Tunai" : method === "transfer" ? "Transfer" : "Tidak diketahui";

  const activeFilterCount = (accountId ? 1 : 0) + (direction ? 1 : 0) + (category ? 1 : 0)
    + (period !== "all" && date !== todayWibDate() ? 1 : 0);
  const activeManualCategories = manualOpen === "in" ? manualIncomeCategories : manualExpenseCategories;
  const parsedAmount = parseRupiahAmount(manualAmount);
  const canSubmitManual = parsedAmount !== undefined
    && manualAccount > 0
    && (useCurrentTime || resolveManualOccurredAt(manualDate, manualTime, false) !== undefined)
    && !locked;

  function submitManual() {
    if (!canSubmitManual || parsedAmount === undefined) return;
    const occurredAt = resolveManualOccurredAt(manualDate, manualTime, useCurrentTime, new Date());
    if (occurredAt === undefined) return;
    addManual.send({
      category: manualCategory,
      amount: parsedAmount,
      account_id: manualAccount,
      occurred_at: occurredAt,
      note: manualNote.trim(),
    });
  }

  return <AppLayout navigation={{ activeTab: "menu" }}>
    <ScreenHeader title="Buku Kas" back={getSectionReturnHash("kas", "#/beranda")} />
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

      <UncertainFeedback error={addManual.error} busy={addManual.busy}
        retryOnly={addManual.retryOnly} onRetry={addManual.retry} />
      <UncertainFeedback error={correct.error} busy={correct.busy}
        retryOnly={correct.retryOnly} onRetry={correct.retry} />

      {summary.isPending ? <CatalogState status={{ kind: "loading" }} />
        : summary.isError && !data ? <CatalogState status={{ kind: "error", message: "Buku kas gagal dimuat.", onRetry: () => { void summary.refetch(); } }} />
        : data && <>
          {/* Ringkasan kas utama di atas */}
          <InsetGroup ariaLabel="Ringkasan buku kas">
            <div className="px-4 py-3.5 tabular-nums">
              <p className="text-xs font-medium text-muted-foreground">Selisih kas tercatat</p>
              <p className="mt-1 text-[28px] leading-[1.12] font-semibold tracking-[-0.03em] text-foreground">
                {formatRupiah(data.difference)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Arus kas tercatat · bukan laba atau saldo rekening
              </p>
            </div>
            <dl className="grid grid-cols-2 divide-x divide-border/70 tabular-nums">
              <div className="px-4 py-3">
                <dt className="text-xs text-muted-foreground">Uang masuk</dt>
                <dd className="mt-0.5 text-[17px] leading-tight font-semibold text-ready wrap-anywhere">+{formatRupiah(data.total_in)}</dd>
              </div>
              <div className="px-4 py-3">
                <dt className="text-xs text-muted-foreground">Uang keluar</dt>
                <dd className="mt-0.5 text-[17px] leading-tight font-semibold text-destructive wrap-anywhere">-{formatRupiah(data.total_out)}</dd>
              </div>
            </dl>
            <button
              type="button"
              aria-expanded={showBreakdown}
              onClick={() => setShowBreakdown((v) => !v)}
              className="app-control flex min-h-11 w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs font-medium text-muted-foreground"
            >
              <span>Rincian rekening &amp; ketentuan ({data.by_account.length} rekening)</span>
              <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 transition-transform", showBreakdown ? "" : "-rotate-90")} />
            </button>
            <div className="app-collapse" data-open={showBreakdown ? "true" : "false"} aria-hidden={!showBreakdown} inert={!showBreakdown}>
              <div className="grid gap-1.5 border-t border-border/60 px-4 py-3 text-[13px] tabular-nums">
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
                <p className="pt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Kredit toko tidak masuk kas; catatan manual yang dikoreksi tetap tampil di riwayat tanpa dihitung sebagai arus kas. Filter periode tidak memasukkan histori lama berwaktu estimasi (pilih Semua untuk total keseluruhan).
                </p>
              </div>
            </div>
          </InsetGroup>

          {/* Aksi cepat Catat Uang Masuk / Uang Keluar tepat di bawah ringkasan */}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={manualOpen === "in" ? "default" : "secondary"}
              disabled={locked}
              className="h-12 gap-1.5 rounded-motif border border-border/80 text-sm font-semibold dark:border-border/50"
              onClick={() => (manualOpen === "in" ? setManualOpen(null) : openManual("in"))}
            >
              <ArrowDownLeft aria-hidden="true" className="size-4" />
              Catat Uang Masuk
            </Button>
            <Button
              type="button"
              variant={manualOpen === "out" ? "default" : "secondary"}
              disabled={locked}
              className="h-12 gap-1.5 rounded-motif border border-border/80 text-sm font-semibold dark:border-border/50"
              onClick={() => (manualOpen === "out" ? setManualOpen(null) : openManual("out"))}
            >
              <ArrowUpRight aria-hidden="true" className="size-4" />
              Catat Uang Keluar
            </Button>
          </div>

          {manualOpen && (
            <section aria-label="Form catat kas manual" className={`grid gap-3 ${panelClass}`}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-foreground">
                  {manualOpen === "in" ? "Catat Uang Masuk" : "Catat Uang Keluar"}
                </h2>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => setManualOpen(null)}
                  className="app-control min-h-9 px-2 text-xs font-medium text-muted-foreground"
                >
                  Tutup
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Kategori">
                  <select className={fieldClass} disabled={locked} value={manualCategory}
                    onChange={(event) => setManualCategory(event.currentTarget.value)}>
                    {activeManualCategories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </Field>
                <Field label="Nominal (Rp)">
                  <input className={fieldClass} disabled={locked} inputMode="numeric" value={manualAmount}
                    {...selectOnFocus}
                    onChange={(event) => setManualAmount(event.currentTarget.value)} />
                </Field>
                <Field label={manualOpen === "in" ? "Rekening / tunai" : "Sumber dana"}>
                  <select className={fieldClass} disabled={locked} value={manualAccount}
                    onChange={(event) => setManualAccount(Number(event.currentTarget.value))}>
                    {(accounts.data?.accounts ?? []).filter((account) => account.active).map((account) => (
                      <option key={account.id} value={account.id}>{account.label}</option>
                    ))}
                  </select>
                </Field>
                <div className="grid content-end">
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      if (useCurrentTime) {
                        setManualDate(todayWibDate());
                        setManualTime(currentWibTime());
                        setUseCurrentTime(false);
                      } else {
                        setUseCurrentTime(true);
                      }
                    }}
                    className="app-control flex min-h-11 items-center justify-between rounded-search border border-border/80 bg-secondary/50 px-3 text-left text-xs font-medium text-foreground dark:border-border/50"
                  >
                    <span className="truncate">{useCurrentTime ? "Waktu: Sekarang (WIB)" : "Pakai waktu sekarang"}</span>
                    <span className="shrink-0 font-semibold text-info">{useCurrentTime ? "Ubah" : "Reset"}</span>
                  </button>
                </div>
              </div>
              {!useCurrentTime && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Tanggal (WIB)">
                    <input type="date" className={fieldClass} disabled={locked} value={manualDate}
                      onChange={(event) => setManualDate(event.currentTarget.value)} />
                  </Field>
                  <Field label="Jam (WIB)">
                    <input type="time" className={fieldClass} disabled={locked} value={manualTime}
                      onChange={(event) => setManualTime(event.currentTarget.value)} />
                  </Field>
                </div>
              )}
              <Field label="Catatan">
                <input className={fieldClass} disabled={locked} maxLength={300} value={manualNote}
                  placeholder={manualOpen === "in" ? "Contoh: Pembayaran WA Mamah" : "Opsional"}
                  onChange={(event) => setManualNote(event.currentTarget.value)} />
              </Field>
              {manualOpen === "in" && (
                <p className="text-xs text-muted-foreground">
                  Masuk ke total kas &amp; Rekap Harian sesuai tanggal WIB tanpa mengubah stok, pesanan, atau settlement.
                </p>
              )}
              <Button type="button" className="h-11 rounded-full px-4 font-semibold"
                disabled={!canSubmitManual}
                onClick={submitManual}>
                {manualOpen === "in" ? "Simpan uang masuk" : "Simpan pengeluaran"}
              </Button>
            </section>
          )}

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

          {/* Riwayat kas + filter opsional yang dapat dibuka-tutup */}
          <section className="grid gap-2">
            <SectionLabel
              action={
                <div className="flex items-center gap-2">
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">{entries.length}/{data.total_entries}</span>
                  <button
                    type="button"
                    aria-expanded={showFilters}
                    onClick={() => setShowFilters((v) => !v)}
                    className={cn(
                      "app-control inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-xs font-medium",
                      activeFilterCount > 0
                        ? "border-primary/40 bg-primary/10 text-foreground"
                        : "border-border/80 bg-card text-muted-foreground dark:border-border/50",
                    )}
                  >
                    <SlidersHorizontal aria-hidden="true" className="size-3.5" />
                    Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                  </button>
                </div>
              }
            >
              Riwayat kas
            </SectionLabel>

            {showFilters && (
              <div className={`grid gap-2.5 ${panelClass}`}>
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
                      <option value="">Masuk &amp; keluar</option>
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
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      setDate(todayWibDate());
                      setAccountId(0);
                      setDirection("");
                      setCategory("");
                    }}
                    className="app-control justify-self-start min-h-9 px-1 text-xs font-semibold text-info"
                  >
                    Reset filter
                  </button>
                )}
              </div>
            )}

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
