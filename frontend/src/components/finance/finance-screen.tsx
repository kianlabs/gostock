import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Minus, Plus, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { dailyReportKey } from "@/api/daily-report";
import {
  correctFinanceEntry, createManualFinance, fetchFinance, financeCategoryLabels,
  financeKey, todayWibDate, type FinanceCategory, type FinanceEntry,
} from "@/api/finance";
import { fetchPaymentAccounts, paymentAccountsKey } from "@/api/payments";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, SectionLabel, SegmentedControl } from "@/components/layout/inset-ui";
import { Field, fieldClass, panelClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { useWibDay } from "@/components/orders/use-wib-day";
import { FinanceDayList } from "./finance-day-list";
import { financePeriodLabel, isCurrentPeriod, shiftFinancePeriod, signedRupiah, type FinancePeriod } from "./finance-days";
import { ManualCashSheet, type ManualCashKind, type ManualCashPayload } from "./manual-cash-sheet";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { UNCERTAIN_MESSAGE, useUncertainMutation } from "@/lib/use-uncertain-mutation";
import { cn } from "@/lib/utils";

export function FinanceScreen() {
  const [period, setPeriod] = useState<FinancePeriod>("month");
  const today = useWibDay();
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
    getNextPageParam: (last, pages) => last.revision === pages[0].revision ? last.next_cursor || undefined : undefined,
  });
  const accounts = useQuery({
    queryKey: paymentAccountsKey,
    queryFn: ({ signal }) => fetchPaymentAccounts(false, signal),
  });

  const [manualOpen, setManualOpen] = useState<ManualCashKind | null>(null);
  const addManual = useUncertainMutation({
    mutationFn: ({ payload, key }: { payload: ManualCashPayload; key: string }) => createManualFinance(payload, key),
    persist: ({ payload }) => ({
      scope: "finance:manual",
      kindLabel: payload.category === "mama_order_payment" ? "Catatan uang masuk kas" : "Catatan pengeluaran kas",
    }),
    invalidate: [financeKey, dailyReportKey],
    onSuccess: (_data, payload) => {
      setManualOpen(null);
      emitToast({
        title: payload.category === "mama_order_payment" ? "Uang masuk tercatat" : "Pengeluaran manual tercatat",
      });
    },
    onRecoveredCommit: () => setManualOpen(null),
  });

  function openManual(kind: ManualCashKind) {
    addManual.reset();
    setManualOpen(kind);
  }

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
    locked || correctionReason.trim() !== "",
    locked ? UNCERTAIN_MESSAGE : undefined,
  );

  // Koreksi perangkat lain bisa mengubah baris halaman pertama saat halaman berikut dimuat.
  const pages = summary.data?.pages;
  const changed = pages && pages[0].revision !== pages.at(-1)?.revision;
  // Setiap respons memuat ringkasan lengkap. Hanya riwayat yang perlu digabung.
  const data = pages?.at(-1);
  const { fetchNextPage, refetch } = summary;
  useEffect(() => {
    // Coba otomatis sekali. Bila revisi terus berganti, beri pilihan muat ulang.
    if (changed) void refetch({ cancelRefetch: false });
  }, [changed, refetch]);
  const loadMore = useCallback(() => { void fetchNextPage({ cancelRefetch: false }); }, [fetchNextPage]);
  const entries = useMemo(() => changed ? [] : pages?.flatMap((page) => page.entries) ?? [], [changed, pages]);
  const alreadyCorrected = correcting && entries.some((entry) => entry.id === correcting.id && entry.is_corrected);
  const methodLabel = (method: string) =>
    method === "cash" ? "Tunai" : method === "transfer" ? "Transfer" : "Tidak diketahui";

  const activeFilterCount = (accountId ? 1 : 0) + (direction ? 1 : 0) + (category ? 1 : 0);
  const atCurrentPeriod = period === "all" || isCurrentPeriod(period, date, today);
  return <AppLayout navigation={{ activeTab: "menu" }}>
    <ScreenHeader title="Buku Kas" back={getSectionReturnHash("kas", "#/beranda")} />
    <div className="grid gap-4">
      <SegmentedControl
        label="Periode buku kas"
        value={period}
        disabled={locked}
        options={[
          { id: "day", label: "Hari" },
          { id: "week", label: "Minggu" },
          { id: "month", label: "Bulan" },
          { id: "all", label: "Semua" },
        ]}
        onChange={(next) => setPeriod(next)}
      />
      {period !== "all" && <PeriodNav period={period} date={date} today={today} disabled={locked} onChange={setDate} />}

      {!manualOpen && <UncertainFeedback error={addManual.error} busy={addManual.busy}
        retryOnly={addManual.retryOnly} onRetry={addManual.retry} />}
      <UncertainFeedback error={correct.error} busy={correct.busy}
        retryOnly={correct.retryOnly} onRetry={correct.retry} />

      {summary.isPending ? <CatalogState status={{ kind: "loading" }} />
        : !data ? <CatalogState status={{ kind: "error",
          message: "Buku kas gagal dimuat.",
          onRetry: () => { void refetch(); },
        }} />
        : <>
          {/* Ringkasan kas utama di atas */}
          <InsetGroup ariaLabel="Ringkasan buku kas">
            <div className="tabular-nums">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 pt-3">
                <p className="text-xs font-medium text-muted-foreground">Selisih kas</p>
                <p className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-foreground">
                  {data.difference < 0 ? signedRupiah(data.difference) : formatRupiah(data.difference)}
                </p>
              </div>
              <button
                type="button"
                aria-expanded={showBreakdown}
                onClick={() => setShowBreakdown((v) => !v)}
                className="app-control flex min-h-11 w-full items-center justify-between gap-2 px-4 py-1.5 text-left text-xs font-medium focus-visible:-outline-offset-2"
              >
                <span className="flex flex-wrap gap-x-2">
                  <span className="text-ready">Masuk {formatRupiah(data.total_in)}</span>
                  <span className="text-destructive">Keluar {formatRupiah(data.total_out)}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
                  Rincian
                  <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform motion-reduce:transition-none", showBreakdown ? "" : "-rotate-90")} />
                </span>
              </button>
            </div>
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
                  Arus kas tercatat, bukan laba atau saldo rekening. Total harian memakai pukul 00.00–24.00 WIB, jadi bisa berbeda dari Rekap Harian yang memakai cutoff. Kredit toko tidak masuk kas; catatan manual yang dikoreksi tetap tampil di riwayat tanpa dihitung sebagai arus kas. Filter periode tidak memasukkan histori lama berwaktu estimasi (pilih Semua untuk total keseluruhan).
                </p>
              </div>
            </div>
          </InsetGroup>

          {/* Aksi cepat Catat Uang Masuk / Uang Keluar tepat di bawah ringkasan */}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              aria-label="Catat Uang Masuk"
              variant="secondary"
              disabled={locked}
              className="h-11 gap-1.5 rounded-motif border border-border/80 text-sm font-semibold dark:border-border/50"
              aria-haspopup="dialog"
              onClick={() => openManual("in")}
            >
              <Plus aria-hidden="true" className="size-4" />
              Masuk
            </Button>
            <Button
              type="button"
              aria-label="Catat Uang Keluar"
              variant="secondary"
              disabled={locked}
              className="h-11 gap-1.5 rounded-motif border border-border/80 text-sm font-semibold dark:border-border/50"
              aria-haspopup="dialog"
              onClick={() => openManual("out")}
            >
              <Minus aria-hidden="true" className="size-4" />
              Keluar
            </Button>
          </div>

          {correcting && <div key={correcting.id} className={`grid gap-2.5 ${panelClass}`}>
            <h2 className="text-[15px] font-semibold">Koreksi catatan manual</h2>
            <p className="text-xs text-muted-foreground">
              {financeCategoryLabels[correcting.category]} · {formatRupiah(correcting.amount)}.
              Koreksi membuat baris pembalik; catatan lama tidak dihapus.
            </p>
            {alreadyCorrected && <p role="alert" className="text-sm text-destructive">Catatan ini sudah dikoreksi.</p>}
            <Field label="Alasan koreksi">
              <input className={fieldClass} disabled={locked} maxLength={300} value={correctionReason} autoFocus
                onChange={(event) => setCorrectionReason(event.currentTarget.value)} />
            </Field>
            <div className="flex gap-2">
              <Button type="button" className="h-11 rounded-full px-4"
                disabled={!correctionReason.trim() || locked || changed || alreadyCorrected}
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
                <button
                  type="button"
                  aria-expanded={showFilters}
                  onClick={() => setShowFilters((v) => !v)}
                  className={cn(
                    "app-control inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-xs font-medium",
                    activeFilterCount > 0
                      ? "border-primary/40 bg-primary/10 text-foreground"
                      : "border-border/80 bg-card text-muted-foreground dark:border-border/50",
                  )}
                >
                  <SlidersHorizontal aria-hidden="true" className="size-3.5" />
                  Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                </button>
              }
            >
              Riwayat kas
            </SectionLabel>

            {showFilters && (
              <div className={`grid gap-2.5 ${panelClass}`}>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Tanggal acuan (WIB)">
                    <input type="date" className={fieldClass} value={date} disabled={locked || period === "all"}
                      onChange={(event) => setDate(event.currentTarget.value || todayWibDate())} />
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
                {(activeFilterCount > 0 || !atCurrentPeriod) && (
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

            {changed && (summary.isFetching
              ? <p role="status" className="text-sm text-muted-foreground">Memperbarui riwayat kas…</p>
              : <div role="alert" className="flex items-center justify-between gap-3 rounded-search bg-secondary px-3 py-2 text-sm">
                <span>Catatan kas berubah. Muat ulang untuk melihat riwayat terbaru.</span>
                <Button type="button" variant="outline" className="h-11 shrink-0 rounded-full px-4"
                  onClick={() => { void refetch(); }}>Coba lagi</Button>
              </div>)}
            {!changed && <FinanceDayList
              days={data.days}
              entries={entries}
              locked={locked}
              hasMore={summary.hasNextPage}
              loadingMore={summary.isFetching}
              loadFailed={summary.isFetchNextPageError}
              onLoadMore={loadMore}
              onCorrect={setCorrecting}
            />}
          </section>
        </>}
    </div>
    {manualOpen && <ManualCashSheet kind={manualOpen} mutation={addManual} onClose={() => setManualOpen(null)} />}
  </AppLayout>;
}

const periodNames = { day: "Hari", week: "Minggu", month: "Bulan" } as const;

function PeriodNav({ period, date, today, disabled, onChange }: {
  period: Exclude<FinancePeriod, "all">;
  date: string;
  today: string;
  disabled: boolean;
  onChange: (date: string) => void;
}) {
  const arrowClass = "size-11 shrink-0 rounded-full border border-border/80 bg-card dark:border-border/50";
  return <div role="group" aria-label="Pindah periode" className="-my-1 flex items-center justify-between gap-2">
    <Button type="button" variant="secondary" size="icon" className={arrowClass} disabled={disabled}
      aria-label={`${periodNames[period]} sebelumnya`}
      onClick={() => onChange(shiftFinancePeriod(period, date, -1, today))}>
      <ChevronLeft aria-hidden="true" className="size-4.5" />
    </Button>
    <p aria-live="polite" className="text-center text-[15px] font-semibold tabular-nums">{financePeriodLabel(period, date, today)}</p>
    <Button type="button" variant="secondary" size="icon" className={arrowClass}
      disabled={disabled || isCurrentPeriod(period, date, today)}
      aria-label={`${periodNames[period]} berikutnya`}
      onClick={() => onChange(shiftFinancePeriod(period, date, 1, today))}>
      <ChevronRight aria-hidden="true" className="size-4.5" />
    </Button>
  </div>;
}
