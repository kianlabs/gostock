import { SlidersHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { cn } from "@/lib/utils";
import type { MotifDraft, VariantDraft } from "./motif-draft";
import { motifInputClass, MotifPoster, PhysicalInput } from "./motif-fields";

type RowProps = {
  row: MotifDraft;
  error?: string;
  price: number;
  onChange: (next: MotifDraft) => void;
} & ({ mode: "single" } | {
  mode: "summary" | "detail";
  index: number;
  physical: number;
  onSizes: () => void;
  onRemove: () => void;
});

export function MotifCreateRow(props: RowProps) {
  const { row, error, price, mode, onChange } = props;
  const label = `Motif ${mode === "single" ? 1 : props.index + 1}`;
  const updateVariant = (variant: VariantDraft, change: Partial<VariantDraft>) => {
    onChange({ ...row, variants: row.variants.map((current) => current === variant ? { ...current, ...change } : current) });
  };
  if (mode === "summary") {
    const { index, physical, onSizes } = props;
    return <article className="border-b px-3 py-3.5 last:border-b-0" aria-label={label}>
      <div className="flex items-center gap-2">
        <MotifPoster file={row.photo} className="h-[60px] w-10" />
        <div className="min-w-16 flex-1 text-xs">
          <h3 className="break-words font-medium">{row.name.trim() || `Foto ${index + 1}`}</h3>
          <p className={error ? "text-keep" : "text-ready"}>{error ? "Belum lengkap" : "Lengkap"}</p>
        </div>
        <div className="flex max-w-[55%] flex-wrap justify-end gap-1">
          {row.variants.map((variant) => <label key={variant.size} className="w-12 text-center text-xs text-muted-foreground">
            <span className="block truncate">{variant.size}</span>
            <PhysicalInput label={`Stok fisik ${label} ${variant.size}`} value={variant.stock}
              onChange={(stock) => updateVariant(variant, { stock })} compact />
          </label>)}
          {!row.variants.length && <Button type="button" variant="outline" className="h-11" onClick={onSizes}>Atur ukuran</Button>}
        </div>
        <span className="w-7 text-right text-sm font-semibold tabular-nums" aria-label={`Total ${physical} pcs`}>{physical}</span>
      </div>
      {error && <p className="mt-2 text-xs text-keep">{error}</p>}
    </article>;
  }

  const detail = mode === "detail";
  return <article className={detail ? "pb-3" : "overflow-hidden rounded-motif bg-card"} aria-label={label}>
    {detail && <>
      <header className="flex items-center gap-2 px-3 pb-2">
        <MotifPoster file={row.photo} className="h-[72px] w-12" />
        <div className="min-w-0 flex-1">
          <input aria-label={`Nama ${label} (opsional)`} value={row.name} maxLength={120} placeholder={`Foto ${props.index + 1}`}
            className="h-11 w-full rounded-search text-base font-semibold placeholder:text-foreground focus-visible:bg-secondary focus-visible:px-2 focus-visible:outline-2 focus-visible:outline-ring"
            onChange={(event) => onChange({ ...row, name: event.target.value })} />
          <p className={cn("text-sm", error ? "text-keep" : "text-ready")}>{props.physical} pcs stok fisik</p>
          {row.variants.length > 0 && <p className={cn("wrap-anywhere text-xs", row.customSizes ? "text-info" : "text-muted-foreground")}>
            {row.customSizes ? "Ukuran khusus" : "Ukuran bawaan"} · {row.variants.map(({ size }) => size).join(", ")}
          </p>}
        </div>
        <Button type="button" variant="outline" onClick={props.onSizes} className="h-11"
          aria-label={`Ukuran ${label}`}><SlidersHorizontal aria-hidden="true" />Ukuran</Button>
        <Button type="button" variant="outline" size="icon" onClick={props.onRemove} className="size-11 rounded-full"
          aria-label={`Hapus ${label} dari batch`}><Trash2 aria-hidden="true" /></Button>
      </header>
    </>}
    {mode === "single" && !!row.variants.length && (
      <div className="grid grid-cols-[minmax(45px,.45fr)_1fr_1fr] gap-2 px-3 py-2 text-xs text-muted-foreground">
        <span>Ukuran</span><span>Stok (pcs)</span><span>Harga (Rp)</span>
      </div>
    )}
    {row.variants.map((variant) => <div key={variant.size}
      className={cn("grid items-center gap-2 px-3 py-3 text-sm border-t", detail
        ? "grid-cols-[minmax(35px,1fr)_minmax(134px,1.4fr)_minmax(66px,1fr)] max-[359px]:grid-cols-[minmax(34px,1fr)_minmax(134px,2fr)_minmax(56px,1fr)]"
        : "grid-cols-[minmax(45px,.45fr)_minmax(0,1fr)_minmax(0,1fr)]")}>
      <span className="wrap-anywhere font-semibold">{variant.size}</span>
      <PhysicalInput label={`Stok fisik ${label} ${variant.size}`} value={variant.stock} stepper={detail}
        onChange={(stock) => updateVariant(variant, { stock })} />
      <input aria-label={`Harga ${label} ${variant.size}`} inputMode="numeric" value={variant.price}
        className={cn(motifInputClass, detail && "border-border bg-background px-2 text-right tabular-nums")}
        placeholder={formatRupiah(price).replace(/^Rp\s*/, "")} onChange={(event) => updateVariant(variant, { price: event.target.value })} />
    </div>)}
    {error && <p role="alert" className="px-3 py-2 text-sm text-keep">{error}</p>}
  </article>;
}
