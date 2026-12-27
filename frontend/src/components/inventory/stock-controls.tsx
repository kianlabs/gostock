import { useQuantityMotion } from "@/lib/motion";
import { Minus, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { CatalogPhoto } from "@/components/catalog/catalog-photo";
import { PendingNotice } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectOnFocus } from "@/lib/select-on-focus";
import type { Motif } from "@/types/product";
import { inventoryInteger } from "./motif-draft";

export function StockMotifHeader({ motif, modelName, showModelOnly, modelPhoto, description }: {
  motif: Motif;
  modelName?: string;
  showModelOnly?: boolean;
  modelPhoto?: string;
  description: ReactNode;
}) {
  const poster = motif.thumbnail_url || motif.image_url || modelPhoto;
  const name = showModelOnly ? modelName : motif.name;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="w-12 shrink-0">
        <CatalogPhoto photo={poster ? { src: poster, alt: `Foto ${name}` } : undefined} placeholder="" className="rounded-photo" />
      </div>
      <div className="min-w-0 wrap-anywhere">
        {!showModelOnly && modelName && <p className="text-sm text-muted-foreground">{modelName}</p>}
        <p className="font-semibold">{name}</p>
        <div className="text-xs leading-5 tabular-nums text-muted-foreground">{description}</div>
      </div>
    </div>
  );
}

export function StockQuantity({ label, value, onChange, onBlur, min, max, disabled, withBorder }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  min: number;
  max: number;
  disabled?: boolean;
  withBorder?: boolean;
}) {
  const input = useQuantityMotion(value);
  const parsed = inventoryInteger(value);
  const quantity = parsed ?? min;
  const hasRestock = withBorder && quantity > 0 && quantity <= max;
  return (
    <div className="app-stepper flex shrink-0 items-center justify-end gap-1">
      <Button type="button" variant="outline" size="icon" className="size-11 rounded-full border-muted-foreground/40 bg-transparent" aria-label={`Kurangi ${label}`} disabled={disabled || quantity <= min} onClick={() => onChange(String(Math.max(min, quantity - 1)))}>
        <Minus aria-hidden="true" />
      </Button>
      <div className="relative">
        {hasRestock && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-sm font-semibold text-ready">+</span>}
        <input ref={input}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label={label}
          aria-invalid={parsed === undefined || parsed < min || parsed > max}
          disabled={disabled}
          value={value}
          {...selectOnFocus}
          onChange={(event) => onChange(event.currentTarget.value)}
          onBlur={onBlur}
          className={cn("h-11 w-11 min-w-11 rounded-lg bg-transparent text-center text-base font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-invalid:border-destructive aria-invalid:text-destructive disabled:opacity-45", withBorder && "w-14 border border-border", hasRestock && "pl-2 text-ready")}
        />
      </div>
      <Button type="button" size="icon" className="size-11 rounded-full" aria-label={`Tambah ${label}`} disabled={disabled || quantity >= max} onClick={() => onChange(String(Math.min(max, quantity + 1)))}>
        <Plus aria-hidden="true" />
      </Button>
    </div>
  );
}

export function StockMutationError({ error, uncertain, pending, pendingLabel }: {
  error: Error | null;
  uncertain?: boolean;
  pending?: boolean;
  pendingLabel?: string;
}) {
  if (pending) {
    return <PendingNotice pending={pending} label={pendingLabel} className="mt-3" />;
  }
  if (!error) return null;
  return (
    <p role="alert" className="mt-3 rounded-search bg-secondary p-3 text-sm text-destructive">
      {uncertain ? "Hasil penyimpanan belum terkonfirmasi. Coba lagi untuk memeriksa permintaan yang sama." : error.message}
    </p>
  );
}
