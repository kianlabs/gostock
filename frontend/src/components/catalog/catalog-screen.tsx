import { useMovingList } from "@/lib/motion";
import { Check } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import type { BottomNavProps } from "@/components/layout/bottom-nav";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { catalogNumber } from "./catalog-format";
import { CatalogAddButton, CatalogBatchActions, CatalogSearch, CatalogState, type CatalogSearchProps, type CatalogStatus } from "./catalog-ui";
import { ModelCard, type CatalogModel } from "./model-card";

const modelFilterOptions = [
  { id: "all", label: "Semua" },
  { id: "ready", label: "Ready" },
  { id: "out", label: "Habis" },
  { id: "empty", label: "Kosong" },
] as const;

export type ModelFilter = (typeof modelFilterOptions)[number]["id"];

export interface CatalogSummary {
  models: number;
  ready: number;
  keep: number;
}

export interface CatalogScreenProps {
  models?: readonly CatalogModel[];
  summary?: CatalogSummary;
  filter?: ModelFilter;
  onFilterChange?: (filter: ModelFilter) => void;
  search?: CatalogSearchProps;
  status?: CatalogStatus;
  navigation?: BottomNavProps;
  enterFrom?: "right" | "left";
  modelLink?: (productId: number) => CatalogLink;
  addModelLink?: CatalogLink;
  notice?: string;
  onAddMany?: () => void;
  onRestockMany?: () => void;
}

export function CatalogScreen({
  models = [],
  summary,
  filter = "all",
  onFilterChange,
  search,
  status,
  navigation,
  enterFrom,
  modelLink,
  addModelLink,
  notice,
  onAddMany,
  onRestockMany,
}: CatalogScreenProps) {
  const contentStatus = status ?? (models.length === 0 ? { kind: "empty", message: "Belum ada model." } as const : undefined);
  const list = useMovingList();

  return (
    <AppLayout navigation={navigation} enterFrom={enterFrom} mainClassName="px-5 pt-[max(54px,env(safe-area-inset-top,0px))]">
      <header className="grid grid-cols-[1fr_auto] items-center gap-2">
        <h1 className="text-[clamp(1.5rem,7.8vw,2rem)] leading-tight font-semibold tracking-[-0.025em]">Stok barang</h1>
        <CatalogAddButton label="Model" link={addModelLink} className="min-w-[100px]" />
      </header>

      {summary && (
        <dl className="mt-3 grid grid-cols-3 divide-x divide-border rounded-search bg-card px-2 py-2.5 text-center text-xs tabular-nums">
          <div className="min-w-0 px-1">
            <dt className="text-muted-foreground">Model</dt>
            <dd className="mt-0.5 text-base font-semibold text-foreground">{catalogNumber.format(summary.models)}</dd>
          </div>
          <div className="min-w-0 px-1">
            <dt className="text-muted-foreground">Ready</dt>
            <dd className="mt-0.5 text-base font-semibold text-ready">{catalogNumber.format(summary.ready)}</dd>
          </div>
          <div className="min-w-0 px-1">
            <dt className="text-muted-foreground">Keep</dt>
            <dd className="mt-0.5 text-base font-semibold text-keep">{catalogNumber.format(summary.keep)}</dd>
          </div>
        </dl>
      )}

      <CatalogSearch label="Cari nama model" search={search} className="mt-3 min-h-[48px]" />

      {onFilterChange && (
        <div role="group" aria-label="Filter stok model" className="mt-2.5 flex flex-wrap gap-1.5">
          {modelFilterOptions.map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              variant="secondary"
              aria-pressed={filter === id}
              className="h-11 rounded-full bg-card px-3.5 text-xs aria-pressed:bg-border aria-pressed:text-foreground"
              onClick={() => onFilterChange(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      )}

      <div className="mt-2">
        <CatalogBatchActions onAddMany={onAddMany} onRestockMany={onRestockMany} />
      </div>

      {notice && (
        <p role="status" className="mt-2 flex items-center gap-2 rounded-search bg-card p-3 text-sm text-ready wrap-anywhere">
          <Check aria-hidden="true" className="size-4 shrink-0" />{notice}
        </p>
      )}

      {contentStatus ? (
        <div className="mt-3"><CatalogState status={contentStatus} /></div>
      ) : (
        <>
          <p className="mt-2 text-xs leading-5 text-muted-foreground tabular-nums" role="status">
            {catalogNumber.format(models.length)} model ditampilkan
          </p>
          <ul
            ref={list}
            className="app-list-enter mt-2 grid divide-y divide-border overflow-hidden rounded-motif bg-card"
            aria-label="Daftar model"
          >
            {models.map((model, index) => (
              <li key={model.id} className="min-w-0">
                <ModelCard model={model} link={modelLink?.(model.id)} eager={index < 5} />
              </li>
            ))}
          </ul>
        </>
      )}
    </AppLayout>
  );
}
