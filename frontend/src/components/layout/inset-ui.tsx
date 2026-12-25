import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SectionLabel({
  children,
  action,
  className,
}: {
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-2 flex items-center justify-between gap-2 px-1", className)}>
      <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">{children}</h2>
      {action}
    </div>
  );
}

// Wadah datar iOS Inset Grouped List: satu permukaan dengan separator tipis,
// tanpa nested card maupun shadow dekoratif.
export function InsetGroup({
  children,
  className,
  as = "div",
  ariaLabel,
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "ul" | "section";
  ariaLabel?: string;
}) {
  const classes = cn(
    "overflow-hidden rounded-motif border border-border/80 bg-card divide-y divide-border/70 dark:border-border/50",
    className,
  );
  if (as === "ul") return <ul aria-label={ariaLabel} className={classes}>{children}</ul>;
  if (as === "section") return <section aria-label={ariaLabel} className={classes}>{children}</section>;
  return <div aria-label={ariaLabel} className={classes}>{children}</div>;
}

export type SemanticTone = "ready" | "keep" | "info" | "destructive" | "muted";

const toneDot: Record<SemanticTone, string> = {
  ready: "bg-ready",
  keep: "bg-keep",
  info: "bg-info",
  destructive: "bg-destructive",
  muted: "bg-muted-foreground/60",
};

const toneText: Record<SemanticTone, string> = {
  ready: "text-ready",
  keep: "text-keep",
  info: "text-info",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

// Indikator status Business Minimal: dot + teks berwarna tanpa pill dekoratif.
export function StatusDot({
  tone,
  children,
  className,
}: {
  tone: SemanticTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", toneText[tone], className)}>
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", toneDot[tone])} />
      <span>{children}</span>
    </span>
  );
}

export type QuantityScale = "hero" | "group" | "order" | "item" | "prep" | "synergy" | "size";

const quantityNumberClass: Record<QuantityScale, string> = {
  hero: "text-[32px] leading-[1.08] font-semibold tracking-[-0.03em]",
  group: "text-[19px] leading-none font-semibold tracking-[-0.02em]",
  order: "text-[19px] leading-none font-semibold tracking-[-0.02em]",
  item: "text-[22px] leading-none font-semibold tracking-[-0.02em]",
  prep: "text-[24px] leading-none font-bold tracking-[-0.025em]",
  synergy: "text-[22px] leading-none font-semibold tracking-[-0.02em]",
  size: "text-[20px] leading-none font-semibold tracking-[-0.02em]",
};

const quantityToneClass: Record<"foreground" | SemanticTone, string> = {
  foreground: "text-foreground",
  ready: "text-ready",
  keep: "text-keep",
  info: "text-info",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

// Tipografi angka kuantitas operasional (Global Quantity Visibility Scale):
// tabular-nums, kontras tinggi, satuan pcs 13px font-medium tanpa badge dekoratif.
export function QuantityValue({
  value,
  unit = "pcs",
  scale = "order",
  tone = "foreground",
  className,
}: {
  value: ReactNode;
  unit?: string;
  scale?: QuantityScale;
  tone?: "foreground" | SemanticTone;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-baseline gap-1 whitespace-nowrap tabular-nums", className)}>
      <strong className={cn(quantityNumberClass[scale], quantityToneClass[tone])}>{value}</strong>
      {unit && <span className="text-[13px] leading-none font-medium text-muted-foreground">{unit}</span>}
    </span>
  );
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn("grid rounded-search border border-border/70 bg-secondary/75 p-1", className)}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={disabled}
            onClick={() => onChange(option.id)}
            className={cn(
              "app-control min-h-11 rounded-[9px] px-2.5 text-sm font-medium transition-colors",
              active
                ? "bg-card font-semibold text-foreground"
                : "text-muted-foreground hover:text-foreground",
              disabled && "opacity-50",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
