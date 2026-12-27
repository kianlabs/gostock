import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, CalendarOff, Check, ChevronDown, ChevronLeft, ChevronRight, Copy,
  ExternalLink, Lock, Phone, RefreshCw, Send, ShieldAlert,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DAILY_REPORT_CUTOFF_OPTIONS, dailyReportKey, fetchDailyReport, fetchWhatsAppSettings, lockDailyReport,
  reconcileDailyReport, saveWhatsAppPhone, setDailyReportClosedDay, whatsappSettingsKey,
  type DailyReportCash, type DailyReportCutoff, type DailyReportDraft, type DailyReportStoreGroup,
} from "@/api/daily-report";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue, SectionLabel, SegmentedControl, StatusDot } from "@/components/layout/inset-ui";
import { Feedback, fieldClass, RefetchErrorBanner, ScreenHeader } from "@/components/layout/mvp-ui";
import { useWibDay } from "@/components/orders/use-wib-day";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/confirm";
import {
  buildWhatsAppClickToChat, copyReportText, formatPhoneDisplay, formatSignedRupiah,
  formatThousandsExact, formatWibDate, formatWibDateTime, formatWibWindow, normalizeIndonesianMobile,
  shiftWibDate,
} from "@/lib/daily-report";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { cn } from "@/lib/utils";

function statusMeta({ status, closed_day }: DailyReportDraft) {
  if (closed_day) return { tone: "muted" as const, label: "Libur" };
  if (status === "locked") return { tone: "ready" as const, label: "Terkunci" };
  if (status === "incomplete") return { tone: "keep" as const, label: "Belum Lengkap" };
  return { tone: "muted" as const, label: "Draft" };
}

function StoreDisclosureRow({
  group,
  correction,
  open,
  onToggle,
}: {
  group: DailyReportStoreGroup;
  correction?: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="app-control flex min-h-[58px] w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold text-foreground wrap-anywhere">
            {group.name}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
            {group.lines.length} baris
            {group.incomplete > 0 && (
              <span className="ml-1.5 font-medium text-keep">
                · {group.incomplete} belum lengkap
              </span>
            )}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          <QuantityValue
            value={correction && group.pcs > 0 ? `+${group.pcs}` : group.pcs}
            scale="group"
            tone={correction ? (group.pcs < 0 ? "destructive" : "keep") : "foreground"}
          />
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {group.incomplete > 0 && group.total === 0
              ? "Belum lengkap"
              : `${formatSignedRupiah(group.total)}${group.incomplete > 0 ? " +" : ""}`}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
            open ? "" : "-rotate-90",
          )}
        />
      </button>
      <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
        <div className="border-t border-border/60 bg-secondary/35 px-4 py-1.5">
          <ul className="divide-y divide-border/50" aria-label={`Rincian ${group.name}`}>
            {group.lines.map((line, index) => (
              <li
                key={`${line.name}-${line.unit ?? "null"}-${index}`}
                className="flex items-baseline justify-between gap-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 text-foreground wrap-anywhere">
                  {line.name}
                </span>
                {line.incomplete ? (
                  <span className="shrink-0 text-xs font-medium text-keep tabular-nums">
                    {correction && line.qty > 0 ? `+${line.qty}x` : `${line.qty}x`} · belum lengkap
                  </span>
                ) : (
                  <span className="shrink-0 text-right font-medium text-foreground tabular-nums">
                    {!correction && line.qty === 1
                      ? formatThousandsExact(line.unit ?? 0)
                      : `${correction && line.qty > 0 ? `+${line.qty}` : line.qty}×${formatThousandsExact(line.unit ?? 0)} = ${correction && (line.subtotal ?? 0) > 0 ? `+${formatThousandsExact(line.subtotal ?? 0)}` : formatThousandsExact(line.subtotal ?? 0)}`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </li>
  );
}

function CashBreakdown({ cash, title }: { cash: DailyReportCash; title?: string }) {
  return (
    <InsetGroup ariaLabel={title ?? "Rincian kas harian"}>
      {title && (
        <div className="px-4 py-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </div>
      )}
      <div className="px-4 py-3">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Uang masuk</p>
        {cash.in.length === 0 ? (
          <p className="mt-1.5 text-sm text-muted-foreground">Belum ada penerimaan tercatat.</p>
        ) : (
          <ul className="mt-1.5 grid gap-1.5">
            {cash.in.map((line) => (
              <li key={line.label} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 text-foreground wrap-anywhere">{line.label}</span>
                <span className="shrink-0 font-medium text-foreground tabular-nums">
                  {formatSignedRupiah(line.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2.5 flex items-baseline justify-between border-t border-border/60 pt-2 text-sm font-semibold">
          <span>Total masuk</span>
          <span className="text-ready tabular-nums">{formatSignedRupiah(cash.total_in)}</span>
        </div>
      </div>

      <div className="px-4 py-3">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Uang keluar</p>
        {cash.out.length === 0 ? (
          <p className="mt-1.5 text-sm text-muted-foreground">Belum ada pengeluaran tercatat.</p>
        ) : (
          <ul className="mt-1.5 grid gap-1.5">
            {cash.out.map((line) => (
              <li key={line.label} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 text-foreground wrap-anywhere">{line.label}</span>
                <span className="shrink-0 font-medium text-foreground tabular-nums">
                  {formatSignedRupiah(line.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2.5 flex items-baseline justify-between border-t border-border/60 pt-2 text-sm font-semibold">
          <span>Total keluar</span>
          <span className="text-foreground tabular-nums">{formatSignedRupiah(cash.total_out)}</span>
        </div>
      </div>

      <div className="flex items-baseline justify-between gap-3 px-4 py-3.5">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">Selisih kas tercatat</p>
          <p className="text-xs text-muted-foreground">Uang masuk − keluar (bukan laba bersih atau saldo bank)</p>
        </div>
        <span
          className={cn(
            "shrink-0 text-base font-semibold tabular-nums",
            cash.difference < 0 ? "text-destructive" : cash.difference > 0 ? "text-ready" : "text-foreground",
          )}
        >
          {formatSignedRupiah(cash.difference)}
        </span>
      </div>
    </InsetGroup>
  );
}

export function DailyReportScreen({ params }: { params?: URLSearchParams }) {
  const queryClient = useQueryClient();
  const wibToday = useWibDay();
  const initialDate = params?.get("tanggal");
  const validInitial = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : wibToday;

  const [date, setDate] = useState(validInitial);
  const [cutoff, setCutoff] = useState<DailyReportCutoff>("16:00");
  const [includeCash, setIncludeCash] = useState(true);
  const [openStores, setOpenStores] = useState<Record<string, boolean>>({});
  const [showStoresSection, setShowStoresSection] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [showPhoneSection, setShowPhoneSection] = useState(params?.get("atur") === "wa");
  const [showLiveCash, setShowLiveCash] = useState(false);
  const [editingPhone, setEditingPhone] = useState(params?.get("atur") === "wa");
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneError, setPhoneError] = useState<string>();
  const [waNotice, setWaNotice] = useState<string>();
  const [actionError, setActionError] = useState<Error>();
  const [reconcileNotes, setReconcileNotes] = useState<Record<number, string>>({});
  const phoneSectionRef = useRef<HTMLElement>(null);

  const reportQuery = useQuery({
    queryKey: [...dailyReportKey, date, includeCash ? "1" : "0", cutoff],
    queryFn: ({ signal }) => fetchDailyReport(date, includeCash, cutoff, signal),
    staleTime: 0,
    refetchOnMount: "always",
  });

  const phoneQuery = useQuery({
    queryKey: whatsappSettingsKey,
    queryFn: ({ signal }) => fetchWhatsAppSettings(signal),
  });

  const wantPhoneSetup = params?.get("atur") === "wa";
  useEffect(() => {
    if (wantPhoneSetup) {
      phoneSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [wantPhoneSetup]);

  const lockMutation = useMutation({
    mutationFn: lockDailyReport,
    onSuccess: (locked) => {
      setActionError(undefined);
      setWaNotice(undefined);
      setCutoff(locked.cutoff);
      queryClient.setQueryData([...dailyReportKey, locked.date, locked.include_cash ? "1" : "0", locked.cutoff], locked);
      void queryClient.invalidateQueries({ queryKey: dailyReportKey });
      emitToast({
        title: "Rekap harian dikunci",
        detail: "Siap disalin atau dibuka di WhatsApp Mamah.",
      });
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: dailyReportKey });
      setActionError(err instanceof Error ? err : new Error("Rekap gagal dikunci."));
    },
  });

  const closedDayMutation = useMutation({
    mutationFn: (input: { date: string; closed: boolean }) => setDailyReportClosedDay(input.date, input.closed),
    onSuccess: (_draft, input) => {
      setActionError(undefined);
      emitToast(input.closed
        ? { title: "Ditandai toko libur", detail: "Barang dan kas masuk ke rekap hari buka berikutnya." }
        : { title: "Libur dibatalkan", detail: "Tanggal ini dikunci sendiri seperti biasa." });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err : new Error("Status libur gagal disimpan."));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: dailyReportKey }),
  });

  const phoneMutation = useMutation({
    mutationFn: (raw: string) => saveWhatsAppPhone(raw),
    onSuccess: (saved) => {
      setPhoneError(undefined);
      setEditingPhone(false);
      queryClient.setQueryData(whatsappSettingsKey, saved);
      emitToast({
        title: saved.configured ? "Nomor WA Mamah disimpan" : "Nomor WA Mamah dihapus",
        detail: saved.configured ? formatPhoneDisplay(saved.phone) : undefined,
      });
    },
    onError: (err) => {
      setPhoneError(err instanceof Error ? err.message : "Nomor WhatsApp gagal disimpan.");
    },
  });

  const reconcileMutation = useMutation({
    mutationFn: ({ orderId, note }: { orderId: number; note: string }) => reconcileDailyReport(orderId, note),
    onSuccess: (_res, vars) => {
      setActionError(undefined);
      setReconcileNotes((prev) => {
        const next = { ...prev };
        delete next[vars.orderId];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: dailyReportKey });
      emitToast({
        title: `Pesanan #${vars.orderId} direkonsiliasi`,
        detail: "Dicatat pada waktu aktual tanpa mengubah histori lama.",
      });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err : new Error("Rekonsiliasi gagal."));
    },
  });

  const data = reportQuery.data;
  const driftList = data?.drift ?? [];
  const blockingList = data?.blocking ?? [];
  const pendingEarlier = data?.pending_earlier ?? [];
  const isLocked = data?.status === "locked";
  const configuredPhone = phoneQuery.data?.phone ?? "";
  const waPlan = useMemo(
    () => (data && configuredPhone ? buildWhatsAppClickToChat(configuredPhone, data.message_text) : undefined),
    [data, configuredPhone],
  );

  // Daftar unik order_id yang mengalami drift untuk rekonsiliasi eksplisit.
  const driftOrders = useMemo(() => {
    if (!data?.drift?.length) return [];
    const seen = new Set<number>();
    const out: { orderId: number; items: string[] }[] = [];
    for (const d of data.drift) {
      if (!seen.has(d.order_id)) {
        seen.add(d.order_id);
        out.push({
          orderId: d.order_id,
          items: data.drift.filter((x) => x.order_id === d.order_id).map((x) => `${x.item_name} (${x.detail})`),
        });
      }
    }
    return out;
  }, [data]);

  function changeDate(next: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return;
    setDate(next);
    setCutoff("16:00");
    setOpenStores({});
    setShowStoresSection(false);
    setShowPreview(false);
    setShowLiveCash(false);
    setWaNotice(undefined);
    setActionError(undefined);
  }

  function toggleStore(key: string) {
    setOpenStores((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function handleLock() {
    if (!data || !data.can_lock || lockMutation.isPending) return;
    const cutoffLabel = data.cutoff.replace(":", ".");
    const summaryLine = data.totals.incomplete_lines > 0
      ? `Rekap ${data.heading} (cutoff ${cutoffLabel} WIB) memiliki ${data.totals.incomplete_lines} baris dengan label nominal belum lengkap. Rekap yang sudah dikunci tidak dapat diubah lagi.`
      : `Rekap ${data.heading} (cutoff ${cutoffLabel} WIB) akan dikunci permanen sesuai isi saat ini. Koreksi setelah ini akan masuk periode berikutnya.`;
    const ok = await confirmAction(summaryLine, {
      title: "Kunci Rekap Harian?",
      confirmLabel: "Ya, Kunci Rekap",
      cancelLabel: "Batal",
    });
    if (!ok) return;
    lockMutation.mutate(data);
  }

  async function handleClosedDay(closed: boolean) {
    if (!data || closedDayMutation.isPending || lockMutation.isPending) return;
    const target = data.date;
    const label = formatWibDate(target);
    const ok = await confirmAction(
      closed
        ? `${label} tidak dikunci sendiri. Barang dan kasnya masuk ke rekap hari buka berikutnya. Tanggal di Buku Kas tidak berubah.`
        : `${label} kembali punya rekap sendiri dan perlu dikunci terpisah.`,
      closed
        ? { title: "Tandai toko libur?", confirmLabel: "Ya, toko libur", cancelLabel: "Batal" }
        : { title: "Batalkan libur?", confirmLabel: "Ya, batalkan libur", cancelLabel: "Kembali" },
    );
    if (ok) closedDayMutation.mutate({ date: target, closed });
  }

  async function handleCopy() {
    if (!data || !isLocked) return;
    setActionError(undefined);
    const copied = await copyReportText(data.message_text);
    if (copied) {
      setWaNotice("Teks rekap disalin ke clipboard. Tempel di WhatsApp lalu tekan Send.");
      emitToast({ title: "Rekap disalin" });
    } else {
      setActionError(new Error("Gagal menyalin otomatis. Tekan lama pratinjau pesan lalu pilih Salin."));
    }
  }

  async function handleOpenWhatsApp() {
    if (!data || !isLocked) return;
    setActionError(undefined);
    if (!configuredPhone || !waPlan) {
      setShowPhoneSection(true);
      setEditingPhone(true);
      setPhoneInput("");
      setPhoneError("Atur nomor WhatsApp Mamah terlebih dahulu sebelum mengirim rekap.");
      window.setTimeout(() => phoneSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
      return;
    }
    if (waPlan.tooLongForUrl) {
      const copied = await copyReportText(data.message_text);
      window.open(waPlan.chatOnlyUrl, "_blank", "noopener,noreferrer");
      setWaNotice(
        copied
          ? "Pesan terlalu panjang untuk tautan langsung. Teks rekap sudah disalin otomatis — tempel di chat WhatsApp Mamah lalu tekan Send."
          : "Pesan terlalu panjang untuk tautan langsung. Gunakan tombol Salin Rekap lalu tempel di chat WhatsApp Mamah.",
      );
      return;
    }
    window.open(waPlan.url, "_blank", "noopener,noreferrer");
    setWaNotice("WhatsApp dibuka dengan pesan rekap terisi. Aplikasi tidak dapat memastikan pengiriman — pastikan Anda menekan Send di WhatsApp.");
  }

  function handleSavePhone(event: React.FormEvent) {
    event.preventDefault();
    const raw = phoneInput.trim();
    if (raw !== "" && !normalizeIndonesianMobile(raw)) {
      setPhoneError("Nomor WhatsApp tidak valid. Gunakan nomor seluler Indonesia, contoh 0812xxxxxxxx.");
      return;
    }
    setPhoneError(undefined);
    phoneMutation.mutate(raw);
  }

  async function handleReconcile(orderId: number) {
    const note = (reconcileNotes[orderId] ?? "").trim();
    if (!note) {
      setActionError(new Error(`Isi alasan rekonsiliasi untuk Pesanan #${orderId}.`));
      return;
    }
    const ok = await confirmAction(
      `Rekonsiliasi Pesanan #${orderId} akan mencatat keadaan terkini pada waktu aktual sekarang (tanpa mengubah histori periode lama).`,
      { title: "Konfirmasi Rekonsiliasi", confirmLabel: "Rekonsiliasi", cancelLabel: "Batal" },
    );
    if (!ok) return;
    reconcileMutation.mutate({ orderId, note });
  }

  const badge = data ? statusMeta(data) : undefined;
  const effectiveIncludeCash = isLocked ? data.include_cash : includeCash;
  const effectiveCutoff: DailyReportCutoff = isLocked ? data.cutoff : cutoff;

  return (
    <AppLayout navigation={{ activeTab: "menu" }} mainClassName="md:max-w-3xl xl:max-w-3xl">
      <ScreenHeader
        title="Rekap Harian"
        back={getSectionReturnHash("rekap", "#/menu")}
        subtitle="Totalan penjualan & kas harian"
        action={badge && <StatusDot tone={badge.tone} className="shrink-0">{badge.label}</StatusDot>}
      />

      {reportQuery.isError && data && (
        <RefetchErrorBanner
          message={reportQuery.error instanceof Error ? reportQuery.error.message : "Gagal memuat pembaruan rekap."}
          onRetry={() => { void reportQuery.refetch(); }}
        />
      )}

      {/* Pemilih tanggal (WIB) */}
      <section aria-label="Pilih tanggal rekap" className="mb-5">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Tanggal sebelumnya"
            className="size-11 shrink-0 rounded-full border border-border/80 bg-card dark:border-border/50"
            onClick={() => changeDate(shiftWibDate(date, -1))}
          >
            <ChevronLeft aria-hidden="true" className="size-4.5" />
          </Button>
          <input
            type="date"
            aria-label="Tanggal laporan (WIB)"
            value={date}
            onChange={(event) => changeDate(event.currentTarget.value)}
            className={cn(fieldClass, "flex-1 text-center font-medium tabular-nums")}
          />
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Tanggal berikutnya"
            className="size-11 shrink-0 rounded-full border border-border/80 bg-card dark:border-border/50"
            onClick={() => changeDate(shiftWibDate(date, 1))}
          >
            <ChevronRight aria-hidden="true" className="size-4.5" />
          </Button>
        </div>
        <div className="mt-3">
          <SegmentedControl
            label="Jam cutoff rekap (WIB)"
            value={effectiveCutoff}
            disabled={isLocked || lockMutation.isPending}
            options={DAILY_REPORT_CUTOFF_OPTIONS}
            onChange={(next) => {
              setCutoff(next);
              setActionError(undefined);
            }}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="text-xs text-muted-foreground tabular-nums">
            {data ? formatWibWindow(data.window_start, data.window_end) : `Periode sampai sebelum ${effectiveCutoff.replace(":", ".")} WIB`}
          </p>
          {date !== wibToday && (
            <button
              type="button"
              onClick={() => changeDate(wibToday)}
              className="app-control min-h-[32px] px-1 text-xs font-semibold text-info"
            >
              Ke hari ini
            </button>
          )}
        </div>
        {data && !isLocked && data.date === date && (data.closed_day || data.can_change_closed) && (
          <div className="mt-3 rounded-search bg-secondary/60 p-3">
            {data.closed_day && (
              <p role="status" className="mb-2 text-sm text-foreground">
                <span className="font-semibold">Toko libur.</span> Barang dan kas tanggal ini masuk ke rekap hari buka berikutnya.
              </p>
            )}
            <Button
              type="button"
              variant="secondary"
              className="h-11 w-full rounded-full bg-card text-sm font-semibold"
              disabled={!data.can_change_closed || closedDayMutation.isPending || lockMutation.isPending}
              onClick={() => { void handleClosedDay(!data.closed_day); }}
            >
              <CalendarOff aria-hidden="true" className="size-4" />
              {data.closed_day ? "Batalkan libur" : "Toko libur, gabung ke rekap berikutnya"}
            </Button>
          </div>
        )}
        {data && (data.merged_dates?.length ?? 0) > 0 && (
          <p role="status" className="mt-3 px-1 text-sm font-medium text-info">
            Termasuk hari libur: {data.merged_dates!.map(formatWibDate).join(", ")}
          </p>
        )}
      </section>

      {reportQuery.isPending && !data ? (
        <CatalogState status={{ kind: "loading" }} />
      ) : reportQuery.isError && !data ? (
        <CatalogState
          status={{
            kind: "error",
            message: reportQuery.error instanceof Error ? reportQuery.error.message : "Rekap harian gagal dimuat.",
            onRetry: () => { void reportQuery.refetch(); },
          }}
        />
      ) : data && (
        <div className="grid gap-6">
          {/* Peringatan & status penting */}
          {driftList.length > 0 && (
            <section role="alert" aria-label="Ketidaksesuaian data rekap" className="rounded-motif border border-destructive/40 bg-destructive/10 p-4">
              <div className="flex items-start gap-2.5">
                <ShieldAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-destructive">
                    Penguncian diblokir: ditemukan {driftList.length} ketidaksesuaian data
                  </p>
                  <p className="mt-1 text-xs text-foreground/85">
                    Kondisi tabel berbeda dari log rekap. Lakukan rekonsiliasi eksplisit per pesanan sebelum mengunci. Histori periode lama tidak diubah.
                  </p>
                  <div className="mt-3 grid gap-3">
                    {driftOrders.map(({ orderId, items }) => (
                      <div key={orderId} className="rounded-search border border-border/70 bg-card p-3">
                        <p className="text-sm font-semibold text-foreground">Pesanan #{orderId}</p>
                        <ul className="mt-1 grid gap-0.5 text-xs text-muted-foreground">
                          {items.map((text, idx) => <li key={idx}>• {text}</li>)}
                        </ul>
                        <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                          <input
                            type="text"
                            maxLength={300}
                            placeholder="Alasan rekonsiliasi wajib diisi…"
                            value={reconcileNotes[orderId] ?? ""}
                            onChange={(event) => setReconcileNotes((prev) => ({ ...prev, [orderId]: event.currentTarget.value }))}
                            className={cn(fieldClass, "text-sm")}
                          />
                          <Button
                            type="button"
                            variant="secondary"
                            className="h-11 shrink-0 rounded-full px-4 text-sm font-semibold"
                            disabled={reconcileMutation.isPending}
                            onClick={() => { void handleReconcile(orderId); }}
                          >
                            Rekonsiliasi
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}

          {blockingList.length > 0 && (
            <section role="status" aria-label="Potongan Sinergi belum lengkap" className="rounded-motif border border-keep/40 bg-keep/10 p-4">
              <div className="flex items-start gap-2.5">
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-keep" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-keep">
                    Belum lengkap: {blockingList.length} barang Sinergi belum ada potongan
                  </p>
                  <p className="mt-1 text-xs text-foreground/85">
                    Lengkapi potongan aktual per pcs terlebih dahulu agar rekap bisa dikunci.
                  </p>
                  <ul className="mt-2 grid gap-1 text-xs text-foreground">
                    {blockingList.map((item, idx) => (
                      <li key={`${item.order_id}-${idx}`} className="flex items-baseline justify-between gap-2">
                        <span className="wrap-anywhere">{item.store_name} · {item.item_name} ({item.qty} pcs)</span>
                        <a href={`#/pesanan/${item.order_id}`} className="shrink-0 font-semibold text-info">
                          Pesanan #{item.order_id}
                        </a>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3">
                    <a
                      href="#/sinergi"
                      className="app-control inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border/80 bg-card px-4 text-sm font-semibold text-foreground"
                    >
                      Buka Sinergi Toko
                      <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                    </a>
                  </div>
                </div>
              </div>
            </section>
          )}

          {data.locked?.cash_changed && (
            <section role="status" aria-label="Kas aktual berubah" className="rounded-motif border border-keep/40 bg-keep/10 p-4">
              <div className="flex items-start gap-2.5">
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-keep" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-keep">
                    Kas aktual tanggal ini telah berubah setelah rekap dikunci
                  </p>
                  <p className="mt-1 text-xs text-foreground/85">
                    Snapshot dan teks WhatsApp yang dikunci tetap tidak berubah demi integritas laporan.
                  </p>
                  {data.locked.live_cash && (
                    <button
                      type="button"
                      onClick={() => setShowLiveCash((v) => !v)}
                      className="app-control mt-2 inline-flex min-h-9 items-center gap-1 text-xs font-semibold text-info"
                    >
                      {showLiveCash ? "Sembunyikan kas aktual terbaru" : "Lihat perbandingan kas aktual terbaru"}
                      <ChevronDown aria-hidden="true" className={cn("size-3.5 transition-transform", showLiveCash ? "" : "-rotate-90")} />
                    </button>
                  )}
                </div>
              </div>
              {showLiveCash && data.locked.live_cash && (
                <div className="mt-3">
                  <CashBreakdown cash={data.locked.live_cash} title="Kas aktual terbaru (live)" />
                </div>
              )}
            </section>
          )}

          {data.totals.incomplete_lines > 0 && blockingList.length === 0 && (
            <p role="status" className="rounded-search border border-border/80 bg-card px-3.5 py-2.5 text-xs text-muted-foreground">
              Terdapat {data.totals.incomplete_lines} baris dengan nominal historis tidak dapat dipulihkan (barang batal/retur atau konteks harga berubah). Nilai ditampilkan eksplisit sebagai <strong className="text-foreground">nominal belum lengkap</strong> (bukan Rp0).
            </p>
          )}

          {!isLocked && pendingEarlier.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-search border border-keep/40 bg-keep/10 px-3.5 py-2.5 text-xs text-foreground">
              <span className="font-medium text-keep">Kunci periode sebelumnya terlebih dahulu:</span>
              {pendingEarlier.slice(0, 5).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => changeDate(d)}
                  className="app-control min-h-[32px] rounded-full border border-border/80 bg-card px-2.5 font-medium text-foreground tabular-nums"
                >
                  {d}
                </button>
              ))}
            </div>
          )}

          {/* Ringkasan Utama */}
          <section aria-label="Ringkasan total rekap">
            <SectionLabel
              action={
                <span className="text-xs font-medium text-muted-foreground">
                  {data.heading}
                </span>
              }
            >
              Ringkasan Rekap
            </SectionLabel>
            <InsetGroup>
              <div className="flex items-baseline justify-between gap-4 px-4 py-4">
                <div>
                  <p className="text-xs font-medium text-muted-foreground">Total barang masuk rekap</p>
                  <div className="mt-1">
                    <QuantityValue value={data.totals.total_pcs} scale="hero" />
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5 text-right">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs text-muted-foreground">Stok sendiri</span>
                    <QuantityValue value={data.totals.own_pcs} scale="order" />
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs text-muted-foreground">Sinergi</span>
                    <QuantityValue value={data.totals.synergy_pcs} scale="order" />
                  </div>
                </div>
              </div>
              {data.own_correction_pcs !== 0 && (
                <div className="flex items-baseline justify-between gap-2 px-4 py-2.5 text-xs">
                  <span className="text-muted-foreground">Koreksi stok sendiri periode sebelumnya</span>
                  <span className="font-semibold text-keep tabular-nums">
                    {data.own_correction_pcs > 0 ? `+${data.own_correction_pcs}` : data.own_correction_pcs} pcs
                  </span>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground">Kewajiban setoran Sinergi</p>
                  <p className="text-xs text-muted-foreground">
                    Berdasarkan barang masuk rekap · bukan settlement aktual
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-lg font-semibold text-foreground tabular-nums">
                    {formatSignedRupiah(data.totals.obligation)}
                  </p>
                  {data.totals.incomplete_lines > 0 && (
                    <p className="text-xs font-medium text-keep">
                      +{data.totals.incomplete_lines} baris belum lengkap
                    </p>
                  )}
                </div>
              </div>
              {data.locked && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 font-medium text-ready">
                    <Lock aria-hidden="true" className="size-3.5" />
                    Cutoff {data.cutoff.replace(":", ".")} WIB · Dikunci {formatWibDateTime(data.locked.finalized_at)} WIB
                  </span>
                  <span>Snapshot permanen</span>
                </div>
              )}
            </InsetGroup>
          </section>

          {/* Section KAS HARIAN */}
          <section aria-label="Rekap kas harian">
            <SectionLabel
              action={
                <label className={cn(
                  "inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-foreground select-none",
                  isLocked && "cursor-not-allowed opacity-60",
                )}>
                  <input
                    type="checkbox"
                    checked={effectiveIncludeCash}
                    disabled={isLocked}
                    onChange={(event) => setIncludeCash(event.currentTarget.checked)}
                    className="size-4 accent-primary"
                  />
                  <span>Sertakan Rekap Kas</span>
                </label>
              }
            >
              Rekap Kas Harian
            </SectionLabel>
            {data.cash ? (
              <div className="grid gap-1.5">
                {!effectiveIncludeCash && (
                  <div className="px-1">
                    <StatusDot tone="muted">Tidak disertakan dalam teks WhatsApp</StatusDot>
                  </div>
                )}
                <CashBreakdown cash={data.cash} />
              </div>
            ) : (
              <InsetGroup>
                <p className="px-4 py-4 text-sm text-muted-foreground">Data kas tidak tersedia.</p>
              </InsetGroup>
            )}
          </section>

          {/* Aksi Utama: Kunci Rekap -> Kirim ke WA Mamah + Salin Rekap */}
          <section aria-label="Aksi rekap harian" className="grid gap-3">
            {!isLocked ? (
              <>
                <Button
                  type="button"
                  className="h-[52px] w-full gap-2 rounded-motif text-base font-semibold"
                  disabled={!data.can_lock || lockMutation.isPending}
                  onClick={() => { void handleLock(); }}
                >
                  <Lock aria-hidden="true" className="size-4.5" />
                  {lockMutation.isPending ? "Mengunci rekap…" : "Kunci Rekap"}
                </Button>
                {data.lock_blocked_reason ? (
                  <p role="status" className="px-1 text-xs text-muted-foreground">
                    {data.lock_blocked_reason}
                  </p>
                ) : (
                  <p className="px-1 text-xs text-muted-foreground">
                    Kunci rekap terlebih dahulu agar isi laporan permanen sebelum disalin atau dibuka di WhatsApp Mamah.
                  </p>
                )}
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button type="button" variant="secondary" disabled className="h-[48px] gap-2 rounded-motif text-sm font-medium">
                    <Send aria-hidden="true" className="size-4" />
                    Kirim ke WA Mamah
                  </Button>
                  <Button type="button" variant="secondary" disabled className="h-[48px] gap-2 rounded-motif text-sm font-medium">
                    <Copy aria-hidden="true" className="size-4" />
                    Salin Rekap
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    className="h-[52px] gap-2 rounded-motif text-base font-semibold"
                    onClick={() => { void handleOpenWhatsApp(); }}
                  >
                    {waPlan?.tooLongForUrl ? (
                      <ExternalLink aria-hidden="true" className="size-4.5" />
                    ) : (
                      <Send aria-hidden="true" className="size-4.5" />
                    )}
                    {configuredPhone ? "Kirim ke WA Mamah" : "Atur Nomor & Kirim ke WA"}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-[52px] gap-2 rounded-motif border border-border/80 bg-card text-base font-medium dark:border-border/50"
                    onClick={() => { void handleCopy(); }}
                  >
                    <Copy aria-hidden="true" className="size-4.5" />
                    Salin Rekap
                  </Button>
                </div>
                <p className="px-1 text-xs text-muted-foreground">
                  WhatsApp terbuka dengan teks identik pratinjau. Admin tetap menekan Send secara manual.
                </p>
              </>
            )}

            <Feedback
              error={actionError}
              pending={lockMutation.isPending || reconcileMutation.isPending}
              pendingLabel={lockMutation.isPending ? "Mengunci rekap…" : "Menyimpan rekonsiliasi…"}
            />
            {waNotice && (
              <p role="status" className="rounded-search border border-border/80 bg-card px-3.5 py-2.5 text-xs text-foreground">
                {waNotice}
              </p>
            )}
          </section>

          {/* Detail Toko Sinergi & Koreksi (buka-tutup) */}
          <section aria-label="Detail toko Sinergi">
            <InsetGroup>
              <button
                type="button"
                aria-expanded={showStoresSection}
                onClick={() => setShowStoresSection((v) => !v)}
                className="app-control flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold text-foreground">Detail Toko Sinergi</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                    {data.stores.length} toko
                    {data.corrections.length > 0 ? ` · ${data.corrections.length} toko koreksi` : ""}
                  </span>
                </span>
                <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform", showStoresSection ? "" : "-rotate-90")} />
              </button>
              <div className="app-collapse" data-open={showStoresSection ? "true" : "false"} aria-hidden={!showStoresSection} inert={!showStoresSection}>
                <div className="border-t border-border/60">
                  {data.stores.length === 0 && data.corrections.length === 0 ? (
                    <p className="px-4 py-3.5 text-sm text-muted-foreground">
                      Tidak ada barang Sinergi pada periode ini.
                    </p>
                  ) : (
                    <>
                      {data.stores.length > 0 && (
                        <ul className="divide-y divide-border/60" aria-label="Daftar toko Sinergi">
                          {data.stores.map((group) => {
                            const key = `store-${group.store_id}-${group.name}`;
                            return (
                              <StoreDisclosureRow
                                key={key}
                                group={group}
                                open={!!openStores[key]}
                                onToggle={() => toggleStore(key)}
                              />
                            );
                          })}
                        </ul>
                      )}
                      {data.corrections.length > 0 && (
                        <div className="border-t border-border/60">
                          <p className="px-4 pt-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                            Koreksi Periode Sebelumnya
                          </p>
                          <ul className="divide-y divide-border/60" aria-label="Daftar koreksi">
                            {data.corrections.map((group) => {
                              const key = `corr-${group.store_id}-${group.name}`;
                              return (
                                <StoreDisclosureRow
                                  key={key}
                                  group={group}
                                  correction
                                  open={!!openStores[key]}
                                  onToggle={() => toggleStore(key)}
                                />
                              );
                            })}
                          </ul>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </InsetGroup>
          </section>

          {/* Pratinjau Pesan WhatsApp (buka-tutup) */}
          <section aria-label="Pratinjau pesan WhatsApp">
            <InsetGroup>
              <button
                type="button"
                aria-expanded={showPreview}
                onClick={() => setShowPreview((v) => !v)}
                className="app-control flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold text-foreground">Pratinjau Pesan WhatsApp</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                    {data.message_text.length} karakter
                  </span>
                </span>
                <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform", showPreview ? "" : "-rotate-90")} />
              </button>
              <div className="app-collapse" data-open={showPreview ? "true" : "false"} aria-hidden={!showPreview} inert={!showPreview}>
                <div className="border-t border-border/60">
                  <pre className="max-h-[420px] overflow-y-auto px-4 py-3.5 font-sans text-[13.5px] leading-relaxed whitespace-pre-wrap break-words text-foreground tabular-nums">
                    {data.message_text}
                  </pre>
                </div>
              </div>
            </InsetGroup>
            {waPlan?.tooLongForUrl && (
              <p className="mt-2 px-1 text-xs text-keep">
                Pesan cukup panjang untuk tautan langsung wa.me. Gunakan <strong>Salin Rekap</strong> lalu tempel manual di WhatsApp agar teks tidak terpotong.
              </p>
            )}
          </section>

          {/* Pengaturan Nomor WA Mamah (buka-tutup) */}
          <section ref={phoneSectionRef} aria-label="Pengaturan nomor WhatsApp Mamah">
            <InsetGroup>
              <button
                type="button"
                aria-expanded={showPhoneSection}
                onClick={() => setShowPhoneSection((v) => !v)}
                className="app-control flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Phone aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-foreground">Pengaturan Nomor WA Mamah</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                      {configuredPhone ? formatPhoneDisplay(configuredPhone) : "Belum diatur"}
                    </span>
                  </span>
                </span>
                <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform", showPhoneSection ? "" : "-rotate-90")} />
              </button>
              <div className="app-collapse" data-open={showPhoneSection ? "true" : "false"} aria-hidden={!showPhoneSection} inert={!showPhoneSection}>
                <div className="border-t border-border/60">
                  {!editingPhone && configuredPhone ? (
                    <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-[15px] font-medium text-foreground tabular-nums">
                          {formatPhoneDisplay(configuredPhone)}
                        </p>
                        <p className="text-xs text-muted-foreground">Tujuan tombol Kirim ke WA Mamah</p>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        className="h-11 shrink-0 rounded-full px-4 text-xs font-semibold"
                        onClick={() => {
                          setPhoneInput(configuredPhone);
                          setPhoneError(undefined);
                          setEditingPhone(true);
                        }}
                      >
                        Ubah nomor
                      </Button>
                    </div>
                  ) : (
                    <form onSubmit={handleSavePhone} className="grid gap-3 p-4">
                      <div className="grid gap-1.5">
                        <label htmlFor="wa-mamah-phone" className="text-sm font-medium text-foreground">
                          Nomor seluler Indonesia
                        </label>
                        <input
                          id="wa-mamah-phone"
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel"
                          placeholder="Contoh: 0812xxxxxxxx"
                          value={phoneInput}
                          disabled={phoneMutation.isPending}
                          onChange={(event) => {
                            setPhoneInput(event.currentTarget.value);
                            if (phoneError) setPhoneError(undefined);
                          }}
                          className={fieldClass}
                        />
                        <p className="text-xs text-muted-foreground">
                          Otomatis dinormalisasi ke 628xxx untuk WhatsApp Click to Chat. Kosongkan lalu simpan untuk menghapus.
                        </p>
                      </div>
                      {phoneError && (
                        <p role="alert" className="rounded-search bg-destructive/10 px-3 py-2 text-xs text-destructive">
                          {phoneError}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="submit"
                          className="h-11 rounded-full px-5 text-sm font-semibold"
                          disabled={phoneMutation.isPending}
                        >
                          <Check aria-hidden="true" className="mr-1.5 size-4" />
                          {phoneMutation.isPending ? "Menyimpan…" : "Simpan nomor"}
                        </Button>
                        {configuredPhone && (
                          <Button
                            type="button"
                            variant="secondary"
                            className="h-11 rounded-full px-4 text-sm"
                            disabled={phoneMutation.isPending}
                            onClick={() => {
                              setEditingPhone(false);
                              setPhoneError(undefined);
                            }}
                          >
                            Batal
                          </Button>
                        )}
                      </div>
                    </form>
                  )}
                </div>
              </div>
            </InsetGroup>
          </section>

          <div className="flex justify-end pb-2">
            <Button
              type="button"
              variant="ghost"
              className="h-11 gap-1.5 rounded-full px-3 text-xs text-muted-foreground"
              disabled={reportQuery.isFetching}
              onClick={() => { void reportQuery.refetch(); }}
            >
              <RefreshCw aria-hidden="true" className={cn("size-3.5", reportQuery.isFetching && "animate-spin")} />
              Muat ulang
            </Button>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
