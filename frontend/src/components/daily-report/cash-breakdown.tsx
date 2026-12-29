import type { DailyReportCash } from "@/api/daily-report";
import { InsetGroup } from "@/components/layout/inset-ui";
import { formatSignedRupiah } from "@/lib/daily-report";
import { cn } from "@/lib/utils";

function CashSection({ cash, direction }: { cash: DailyReportCash; direction: "in" | "out" }) {
  const incoming = direction === "in";
  const lines = cash[direction];
  const total = incoming ? cash.total_in : cash.total_out;

  return (
    <div className="px-4 py-3">
      <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {incoming ? "Uang masuk" : "Uang keluar"}
      </p>
      {lines.length === 0 ? (
        <p className="mt-1.5 text-sm text-muted-foreground">
          {incoming ? "Belum ada penerimaan tercatat." : "Belum ada pengeluaran tercatat."}
        </p>
      ) : (
        <ul className="mt-1.5 grid gap-1.5">
          {lines.map((line) => (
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
        <span>{incoming ? "Total masuk" : "Total keluar"}</span>
        <span className={incoming ? "text-ready tabular-nums" : "text-foreground tabular-nums"}>
          {formatSignedRupiah(total)}
        </span>
      </div>
    </div>
  );
}

export function CashBreakdown({ cash, title }: { cash: DailyReportCash; title?: string }) {
  return (
    <InsetGroup ariaLabel={title ?? "Rincian kas harian"}>
      {title && (
        <div className="px-4 py-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </div>
      )}
      <CashSection cash={cash} direction="in" />
      <CashSection cash={cash} direction="out" />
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
