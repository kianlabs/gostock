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
  const content = (
    <>
      <div className="w-14 shrink-0">
        <CatalogPhoto photo={model.photo} placeholder="Kosong" className="rounded-photo bg-secondary text-[10px]" eager={eager} />
      </div>
      <div className="min-w-0 flex-1 space-y-1 tabular-nums">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h2 className="min-w-0 text-base leading-5 font-semibold wrap-anywhere">{model.name}</h2>
          {model.price !== undefined && (
            <span className="shrink-0 text-sm font-semibold text-foreground">{formatRupiah(model.price)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-4">
          {model.motifCount !== undefined && (
            <span className="text-muted-foreground">{catalogNumber.format(model.motifCount)} motif</span>
          )}
          {model.motifCount === 0 ? (
            <span className="text-muted-foreground">Belum ada motif</span>
          ) : (
            <>
              {model.ready !== undefined && (
                <span className={model.ready === 0 ? "font-medium text-destructive" : "font-medium text-ready"}>
                  {catalogNumber.format(model.ready)} ready
                </span>
              )}
              {model.keep !== undefined && (
                <span className={model.keep > 0 ? "font-medium text-keep" : "text-muted-foreground"}>
                  {catalogNumber.format(model.keep)} keep
                </span>
              )}
            </>
          )}
        </div>
      </div>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </>
  );

  if (link) {
    return (
      <a
        {...link}
        className="app-control flex min-h-[76px] items-center gap-3 px-3 py-2.5 outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        {content}
      </a>
    );
  }

  return (
    <article className="flex min-h-[76px] items-center gap-3 px-3 py-2.5">
      {content}
    </article>
  );
}
