import { ChevronRight } from "lucide-react";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { CatalogPhoto, type CatalogPhotoSource } from "./catalog-photo";
import { catalogNumber, formatRupiah } from "./catalog-format";

export interface CatalogModel {
  id: number;
  name: string;
  price?: number;
  motifCount?: number;
  ready?: number;
  keep?: number;
  photo?: CatalogPhotoSource;
}

interface ModelCardProps {
  model: CatalogModel;
  link?: CatalogLink;
  eager?: boolean;
}

export function ModelCard({ model, link, eager }: ModelCardProps) {
  const readyCount = model.ready;
  const readyLabel = readyCount === undefined ? undefined
    : readyCount === 0 ? "Habis"
    : readyCount <= 5 ? `Menipis ${catalogNumber.format(readyCount)}`
    : `Ready ${catalogNumber.format(readyCount)}`;
  const readyClass = readyCount === 0 ? "font-medium text-destructive"
    : readyCount !== undefined && readyCount <= 5 ? "font-medium text-keep"
    : "font-medium text-ready";
  const content = (
    <>
      <div className="w-[56px] shrink-0">
        <CatalogPhoto photo={model.photo} placeholder="Kosong" className="rounded-photo bg-secondary text-[10px]" eager={eager} />
      </div>
      <div className="min-w-0 flex-1 space-y-1 tabular-nums">
        <h2 className="truncate text-[15px] leading-5 font-semibold text-foreground">{model.name}</h2>
        <p className="text-[13px] leading-4 text-muted-foreground">
          {model.motifCount !== undefined ? `${catalogNumber.format(model.motifCount)} motif` : ""}
          {model.motifCount !== undefined && model.price !== undefined ? " · " : ""}
          {model.price !== undefined ? formatRupiah(model.price) : ""}
        </p>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs leading-4">
          {model.motifCount === 0 ? (
            <span className="text-muted-foreground">Belum ada motif</span>
          ) : (
            <>
              {readyLabel && <span className={readyClass}>{readyLabel}</span>}
              {model.keep !== undefined && model.keep > 0 && (
                <span className="font-medium text-keep">
                  {catalogNumber.format(model.keep)} keep
                </span>
              )}
            </>
          )}
        </div>
      </div>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
    </>
  );

  if (link) {
    return (
      <a
        {...link}
        className="app-control flex min-h-[78px] items-center gap-3.5 px-4 py-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        {content}
      </a>
    );
  }

  return (
    <article className="flex min-h-[78px] items-center gap-3.5 px-4 py-3">
      {content}
    </article>
  );
}
