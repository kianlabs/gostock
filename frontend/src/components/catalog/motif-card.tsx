import { QuantityValue } from "@/components/layout/inset-ui";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { cn } from "@/lib/utils";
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

export interface MotifSizeQuick {
  id: number;
  size: string;
  physical: number;
  keep: number;
  ready: number;
}

export interface CatalogMotif {
  id: number;
  name: string;
  price: number;
  physical?: number;
  ready: number;
  keep: number;
  sizes?: readonly MotifSizeQuick[];
  photo?: CatalogPhotoSource;
  stockControl?: MotifStockControl;
  keepHref?: string;
  onRestock?: () => void;
}

export function MotifCard({ motif, link, eager }: {
  motif: CatalogMotif;
  link?: CatalogLink;
  eager?: boolean;
}) {
  const hasQuickActions = Boolean(motif.keepHref || motif.onRestock);
  return (
    <article className="flex h-full min-w-0 flex-col overflow-hidden rounded-motif border border-border/80 bg-card p-1.5 dark:border-border/50">
      <div className="relative flex-1 rounded-photo">
        <CatalogPhoto photo={motif.photo} placeholder="Foto motif" className="rounded-photo" eager={eager} />
        <div className="space-y-1 px-1 pt-2 tabular-nums">
          <div className="flex items-baseline justify-between gap-1.5">
            <h2 className="min-w-0 truncate text-xs leading-4 font-medium text-muted-foreground">
              {link ? (
                <a {...link} className="app-control outline-none after:absolute after:inset-0 after:rounded-photo hover:underline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring">
                  {motif.name}
                </a>
              ) : motif.name}
            </h2>
            <p className="shrink-0 text-xs leading-4 font-medium text-foreground">{formatRupiah(motif.price)}</p>
          </div>
          {motif.sizes && motif.sizes.length > 0 ? (
            <ul className="space-y-0.5 pt-0.5" aria-label={`Stok ukuran ${motif.name}`}>
              {motif.sizes.map((row) => (
                <li key={row.id} className="flex items-baseline justify-between gap-1 text-[13px] leading-[18px]">
                  <span className="truncate font-medium text-foreground">{row.size}</span>
                  <span className="shrink-0 whitespace-nowrap">
                    <span className={cn("font-semibold", row.ready === 0 ? "text-destructive" : "text-ready")}>
                      {catalogNumber.format(row.ready)} ready
                    </span>
                    {row.keep > 0 && (
                      <span className="ml-1 text-[11px] font-medium text-keep">· {catalogNumber.format(row.keep)} keep</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-0.5">
              {motif.ready === 0
                ? <span className="text-[14px] font-semibold text-destructive">Habis</span>
                : <QuantityValue value={catalogNumber.format(motif.ready)} unit="pcs ready" scale="order" tone="ready" />}
              {motif.keep > 0 && (
                <span className="text-[12px] font-medium text-keep">{catalogNumber.format(motif.keep)} keep</span>
              )}
            </div>
          )}
        </div>
      </div>

      {hasQuickActions && (
        <div className="mt-2 grid grid-cols-2 gap-1.5 pt-1" role="group" aria-label={`Aksi cepat ${motif.name}`}>
          {motif.keepHref && motif.ready > 0 ? (
            <a
              href={motif.keepHref}
              aria-label={`Keep ${motif.name}`}
              className={cn(buttonVariants({ size: "sm" }), "h-11 rounded-full px-2 text-xs font-semibold")}
            >
              Keep
            </a>
          ) : (
            <Button
              type="button"
              size="sm"
              className="h-11 rounded-full px-2 text-xs font-semibold"
              disabled
              aria-label={`Keep ${motif.name}`}
            >
              Keep
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-11 rounded-full border border-border/80 px-2 text-xs font-semibold dark:border-border/50"
            onClick={motif.onRestock}
            disabled={!motif.onRestock}
            aria-label={`Restock ${motif.name}`}
          >
            Restock
          </Button>
        </div>
      )}
    </article>
  );
}
