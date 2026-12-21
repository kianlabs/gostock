import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { CatalogPhoto, type CatalogPhotoSource } from "./catalog-photo";
import { catalogNumber } from "./catalog-format";

export interface CatalogModel {
  id: number;
  name: string;
  motifCount?: number;
  ready?: number;
  photo?: CatalogPhotoSource;
}

interface ModelCardProps {
  model: CatalogModel;
  link?: CatalogLink;
  eager?: boolean;
  onFirstStock: () => void;
}

export function ModelCard({ model, link, eager, onFirstStock }: ModelCardProps) {
  const poster = <CatalogPhoto photo={model.photo} placeholder="Foto model" className="rounded-motif" eager={eager} />;

  return (
    <article className="relative min-w-0 rounded-motif">
      {poster}
      <div className="space-y-0.5 px-0.5 pt-2 text-sm leading-[19px] tabular-nums">
        <h2 className="text-lg leading-[22px] font-semibold wrap-anywhere">
          {link ? (
            <a {...link} className="app-control outline-none after:absolute after:inset-0 after:rounded-motif hover:underline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring">
              {model.name}
            </a>
          ) : model.name}
        </h2>
        {model.motifCount === 0 ? (
          <Button variant="secondary" className="relative mt-1 min-h-11 w-full rounded-search px-2 text-sm"
            onClick={onFirstStock}>Isi stok awal</Button>
        ) : (
          <>
            {model.motifCount !== undefined && model.motifCount > 1 && <p className="text-muted-foreground">{catalogNumber.format(model.motifCount)} motif</p>}
            {model.ready !== undefined && (
              <p className={model.ready === 0 ? "font-medium text-destructive" : "font-medium text-ready"}>
                {catalogNumber.format(model.ready)} pcs ready
              </p>
            )}
          </>
        )}
      </div>
    </article>
  );
}
