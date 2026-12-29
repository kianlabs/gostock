import { ChevronDown } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { financeCategoryLabels, type FinanceDay, type FinanceEntry } from "@/api/finance";
import { orderDate } from "@/api/orders";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { InsetGroup } from "@/components/layout/inset-ui";
import { useWibDay } from "@/components/orders/use-wib-day";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { entriesByDay, financeDayLabel, financeTime, signedRupiah } from "./finance-days";

function amountTone(amount: number) {
  return amount > 0 ? "text-ready" : amount < 0 ? "text-destructive" : "text-foreground";
}

export function FinanceDayList({ days, entries, locked, hasMore, loadingMore, loadFailed, onLoadMore, onCorrect }: {
  days: FinanceDay[];
  entries: FinanceEntry[];
  locked: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadFailed: boolean;
  onLoadMore: () => void;
  onCorrect: (entry: FinanceEntry) => void;
}) {
  const today = useWibDay();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const byDay = useMemo(() => entriesByDay(entries), [entries]);
  // Hari terbaru terbuka sampai pengguna menutupnya sendiri.
  const isOpen = (key: string, index: number) => toggled[key] ?? index === 0;

  // Total hari berasal dari server; daftar catatannya dimuat sampai hari yang dibuka lengkap.
  const needsMore = hasMore && !loadingMore && !loadFailed
    && days.some((day, index) => isOpen(day.key, index) && (byDay.get(day.key)?.length ?? 0) < day.count);
  useEffect(() => {
    if (needsMore) onLoadMore();
  }, [needsMore, onLoadMore]);

  if (days.length === 0) {
    return <InsetGroup><p className="px-4 py-3.5 text-sm text-muted-foreground">Tidak ada catatan pada filter ini.</p></InsetGroup>;
  }
  return <ul aria-label="Riwayat kas" className="grid gap-2">
    {days.map((day, index) => {
      const open = isOpen(day.key, index);
      const label = financeDayLabel(day.key, today);
      const items = byDay.get(day.key) ?? [];
      const difference = day.in - day.out;
      return <li key={day.key} className="overflow-hidden rounded-motif border border-border/80 bg-card dark:border-border/50">
        <button type="button" aria-expanded={open}
          className="app-control flex min-h-12 w-full items-center gap-2 px-4 py-2 text-left focus-visible:-outline-offset-2"
          onClick={() => setToggled((current) => ({ ...current, [day.key]: !open }))}>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
            <span className="text-[15px] font-semibold text-foreground">{label.title}</span>
            {label.detail && <span className="text-xs text-muted-foreground">{label.detail}</span>}
          </span>
          <span className={cn("text-[15px] font-semibold tabular-nums", amountTone(difference))}>{signedRupiah(difference)}</span>
          <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
        </button>
        <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
          <div className="divide-y divide-border/70 border-t border-border/70">
            <p className="bg-secondary/40 px-4 py-1.5 text-xs text-muted-foreground tabular-nums">
              Masuk {formatRupiah(day.in)} · Keluar {formatRupiah(day.out)}
            </p>
            {items.length > 0 && <ul className="divide-y divide-border/70">
              {items.map((entry) => <FinanceEntryRow key={entry.id} entry={entry} locked={locked} onCorrect={onCorrect} />)}
            </ul>}
            {items.length < day.count && hasMore && (loadFailed
              ? <div className="grid justify-items-start gap-2 px-4 py-3">
                <p role="alert" className="text-sm text-destructive">Sebagian catatan gagal dimuat.</p>
                <Button type="button" variant="secondary" className="h-11 rounded-full px-4" onClick={onLoadMore}>Coba lagi</Button>
              </div>
              : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Memuat catatan…</p>)}
          </div>
        </div>
      </li>;
    })}
  </ul>;
}

function FinanceEntryRow({ entry, locked, onCorrect }: {
  entry: FinanceEntry;
  locked: boolean;
  onCorrect: (entry: FinanceEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const correctable = entry.source_kind === "manual" && !entry.is_corrected;
  const excluded = entry.is_corrected || entry.category === "correction";
  const meta = [
    entry.is_historical ? orderDate.format(entry.occurred_at * 1000) : financeTime(entry.occurred_at),
    entry.account_label,
    entry.is_corrected ? "Sudah dikoreksi, tidak dihitung" : "",
    entry.correction_of ? `Koreksi catatan #${entry.correction_of}, tidak dihitung` : "",
    open ? "" : entry.note,
  ].filter(Boolean).join(" · ");
  const content =
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-foreground">{financeCategoryLabels[entry.category]}</span>
        <span className={cn("shrink-0 text-[15px] font-medium tabular-nums",
          excluded ? "text-muted-foreground line-through" : entry.direction === "in" ? "text-ready" : "text-destructive")}>
          {signedRupiah(entry.direction === "in" ? entry.amount : -entry.amount)}
        </span>
      </span>
      <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">{meta}</span>
    </span>;
  if (!correctable && !entry.note) return <li className="flex px-4 py-2.5">{content}</li>;
  return <li>
    <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}
      className="app-control flex min-h-11 w-full items-center gap-2 px-4 py-2.5 text-left focus-visible:-outline-offset-2">
      {content}
      <ChevronDown aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
    </button>
    {open && <div className="grid justify-items-start gap-2 px-4 pb-3">
      {entry.note && <p className="text-xs text-muted-foreground wrap-anywhere">{entry.note}</p>}
      {correctable && <Button type="button" variant="secondary" className="h-11 rounded-full px-3.5 text-xs"
        disabled={locked} onClick={() => onCorrect(entry)}>Koreksi catatan ini</Button>}
    </div>}
  </li>;
}
