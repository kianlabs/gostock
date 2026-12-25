import { Minus, Plus } from "lucide-react";
import { QuantityValue } from "@/components/layout/inset-ui";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { CatalogPhoto, type CatalogPhotoSource } from "./catalog-photo";
import { catalogNumber, formatRupiah } from "./catalog-format";

export type MotifStockControl =
  | {
      kind: "stepper";
      size: string;
      physical: number;
      onDecrease?: () => void;
      onIncrease?: () => void;
    }
  | { kind: "adjust"; size: string; onAdjust?: () => void };

export interface CatalogMotif {
  id: number;
  name: string;
  price: number;
  ready: number;
  keep: number;
  photo?: CatalogPhotoSource;
  stockControl?: MotifStockControl;
}

export function MotifCard({ motif, link, eager }: {
  motif: CatalogMotif;
  link?: CatalogLink;
  eager?: boolean;
}) {
  return (
    <article className="min-w-0 rounded-motif p-px">
      <div className="relative rounded-photo">
        <CatalogPhoto photo={motif.photo} placeholder="Foto motif" className="rounded-photo" eager={eager} />
        <div className="space-y-0.5 px-[3px] pt-2.5 text-sm tabular-nums">
          <h2 className="text-base leading-[21px] font-semibold wrap-anywhere">
            {link ? (
              <a {...link} className="app-control outline-none after:absolute after:inset-0 after:rounded-photo hover:underline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring">
                {motif.name}
              </a>
            ) : motif.name}
          </h2>
          <p className="leading-[19px] font-medium text-muted-foreground">{formatRupiah(motif.price)}</p>
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 pt-0.5">
            {motif.ready === 0
              ? <span className="text-[14px] font-semibold text-destructive">Habis</span>
              : <QuantityValue value={catalogNumber.format(motif.ready)} unit="pcs ready" scale="order" tone="ready" />}
            {motif.keep > 0 && (
              <span className="text-[13px] font-medium text-keep">{catalogNumber.format(motif.keep)} keep</span>
            )}
          </div>
        </div>
      </div>

      {motif.stockControl && (
        <StockControls control={motif.stockControl} motifName={motif.name} />
      )}
    </article>
  );
}

function StockControls({ control, motifName }: { control: MotifStockControl; motifName: string }) {
  return (
    <div className="mt-[26px] space-y-2 px-3 pb-2.5 max-[340px]:px-1" role="group" aria-label={`Stok ${motifName}, ukuran ${control.size}`}>
      {control.kind === "stepper" ? (
        <>
          <p className="text-sm leading-4 text-muted-foreground wrap-anywhere">Fisik · {control.size}</p>
          <div className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-0.5">
            <Button
              variant="outline"
              size="icon"
              className="size-11 rounded-(--radius-filter) border-border bg-transparent dark:bg-transparent dark:hover:bg-secondary"
              aria-label={`Kurangi stok fisik ${motifName}, ukuran ${control.size}`}
              onClick={control.onDecrease}
              disabled={!control.onDecrease}
            >
              <Minus aria-hidden="true" />
            </Button>
            <output aria-label="Stok fisik" className="text-center text-[20px] font-semibold tabular-nums wrap-anywhere">
              {catalogNumber.format(control.physical)}
            </output>
            <Button
              size="icon"
              className="size-11 rounded-(--radius-filter)"
              aria-label={`Tambah stok fisik ${motifName}, ukuran ${control.size}`}
              onClick={control.onIncrease}
              disabled={!control.onIncrease}
            >
              <Plus aria-hidden="true" />
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm leading-4 text-muted-foreground wrap-anywhere">Ukuran {control.size}</p>
          <Button variant="secondary" className="h-11 w-full rounded-(--radius-filter) text-xs" onClick={control.onAdjust} disabled={!control.onAdjust} aria-label={`Atur stok ${motifName}`}>
            Atur stok
          </Button>
        </>
      )}
    </div>
  );
}
