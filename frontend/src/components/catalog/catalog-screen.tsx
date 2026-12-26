import { useMovingList } from "@/lib/motion";
import { Check } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import type { BottomNavProps } from "@/components/layout/bottom-nav";
import { InsetGroup, QuantityValue } from "@/components/layout/inset-ui";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { catalogNumber } from "./catalog-format";
import { CatalogAddButton, CatalogBatchActions, CatalogSearch, CatalogState, type CatalogSearchProps, type CatalogStatus } from "./catalog-ui";
import { ModelCard, type CatalogModel } from "./model-card";

const modelFilterOptions = [
  { id: "all", label: "Semua" },
  { id: "attention", label: "Perlu dicek" },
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
  onReconcile?: () => void;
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
  onReconcile,
}: CatalogScreenProps) {
  const contentStatus = status ?? (models.length === 0 ? { kind: "empty", message: "Belum ada model." } as const : undefined);
  const list = useMovingList();

  return (
    <AppLayout navigation={navigation} enterFrom={enterFrom} mainClassName="pt-[max(24px,env(safe-area-inset-top,0px))]">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.025em]">Stok</h1>
        <CatalogAddButton label="Model" link={addModelLink} />
      </header>

      {summary && (
        <InsetGroup className="mt-4">
          <dl className="grid grid-cols-3 divide-x divide-border/70 text-center text-xs tabular-nums">
            <div className="min-w-0 px-2 py-3">
              <dt className="text-muted-foreground">Model</dt>
              <dd className="mt-1 text-[20px] leading-none font-semibold text-foreground">{catalogNumber.format(summary.models)}</dd>
            </div>
            <div className="min-w-0 px-2 py-3">
              <dt className="text-muted-foreground">Ready</dt>
              <dd className="mt-1">
                <QuantityValue value={catalogNumber.format(summary.ready)} scale="group" tone="ready" />
              </dd>
            </div>
            <div className="min-w-0 px-2 py-3">
              <dt className="text-muted-foreground">Keep</dt>
              <dd className="mt-1">
                <QuantityValue value={catalogNumber.format(summary.keep)} scale="group" tone={summary.keep > 0 ? "keep" : "foreground"} />
              </dd>
            </div>
          </dl>
        </InsetGroup>
      )}

      <CatalogSearch label="Cari nama model" search={search} className="mt-3.5 min-h-[46px]" />

      {onFilterChange && (
        <div role="group" aria-label="Filter stok model" className="mt-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {modelFilterOptions.map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              variant="secondary"
              aria-pressed={filter === id}
              className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-4 text-xs font-medium text-foreground dark:border-border/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              onClick={() => onFilterChange(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      )}

      <div className="mt-2">
        <CatalogBatchActions onAddMany={onAddMany} onRestockMany={onRestockMany} onReconcile={onReconcile} />
      </div>

      {notice && (
        <p role="status" className="mt-2.5 flex items-center gap-2 rounded-[14px] border border-border/80 bg-card px-4 py-3 text-sm text-ready dark:border-border/50 wrap-anywhere">
          <Check aria-hidden="true" className="size-4 shrink-0" />{notice}
        </p>
      )}

      {contentStatus ? (
        <div className="mt-3.5"><CatalogState status={contentStatus} /></div>
      ) : (
        <>
          <p className="mt-2.5 px-1 text-xs leading-5 text-muted-foreground tabular-nums" role="status">
            {catalogNumber.format(models.length)} model ditampilkan
          </p>
          <ul
            ref={list}
            className="app-list-enter mt-2 grid divide-y divide-border/70 overflow-hidden rounded-[14px] border border-border/80 bg-card dark:border-border/50"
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
