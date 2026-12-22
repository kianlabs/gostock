import { useMovingList } from "@/lib/motion";
import { Ellipsis, SlidersHorizontal } from "lucide-react";
import { useId, useState } from "react";
import { AppLayout } from "@/components/layout/app-layout";
import type { BottomNavProps } from "@/components/layout/bottom-nav";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { cn } from "@/lib/utils";
import { catalogNumber, formatRupiah } from "./catalog-format";
import { CatalogAddButton, CatalogBackButton, CatalogBatchActions, CatalogSearch, CatalogState, type CatalogSearchProps, type CatalogStatus } from "./catalog-ui";
import { MotifCard, type CatalogMotif } from "./motif-card";

const filterOptions = [
  { id: "all", label: "Semua" },
  { id: "ready", label: "Ready" },
  { id: "out-of-stock", label: "Habis" },
] as const;

export type MotifFilter = (typeof filterOptions)[number]["id"];

export interface StockSummary {
  physical: number;
  keep: number;
  ready: number;
}

export interface MotifGalleryScreenProps {
  modelName: string;
  modelPrice?: number;
  motifCount?: number;
  summary?: StockSummary;
  motifs?: readonly CatalogMotif[];
  status?: CatalogStatus;
  search?: CatalogSearchProps;
  filter?: MotifFilter;
  navigation?: BottomNavProps;
  enterFrom?: "left" | "right";
  backLink?: CatalogLink;
  motifLink?: (motifId: number) => CatalogLink;
  onFilterChange?: (filter: MotifFilter) => void;
  notice?: string;
  onManageModel?: () => void;
  onAddMotif?: () => void;
  onFirstStock: () => void;
  onAddMany?: () => void;
  onRestockMany?: () => void;
}

export function MotifGalleryScreen({
  modelName, modelPrice, motifCount, summary, motifs = [], status, search, filter = "all", navigation, enterFrom, backLink,
  motifLink, onFilterChange, onAddMotif, onFirstStock, onAddMany, onRestockMany, notice, onManageModel,
}: MotifGalleryScreenProps) {
  const [showStockFilter, setShowStockFilter] = useState(true);
  const filterId = useId();
  const description = [
    motifCount === undefined ? undefined : `${catalogNumber.format(motifCount)} motif`,
    modelPrice === undefined ? undefined : formatRupiah(modelPrice),
  ].filter(Boolean).join(" · ");
  const needsFirstStock = motifCount === 0 && !status;
  const contentStatus = status ?? (motifs.length === 0 ? { kind: "empty", message: "Belum ada motif." } as const : undefined);

  const list = useMovingList();
  return (
    <AppLayout navigation={navigation} enterFrom={enterFrom} mainClassName="pt-[max(16px,env(safe-area-inset-top,0px))]">
      <header className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-start gap-3">
        <CatalogBackButton label="Kembali ke Stok barang" link={backLink} />
        <div className="min-w-0">
          <h1 className="text-2xl leading-[31px] font-semibold tracking-[-0.025em] wrap-anywhere">{modelName}</h1>
          {description && <p className="mt-2 text-xs leading-4 text-muted-foreground tabular-nums">{description}</p>}
        </div>
        <div className="flex items-center gap-1.5">
          {onManageModel && <Button variant="secondary" size="icon" className="size-11 rounded-full"
            aria-label="Kelola produk" onClick={onManageModel}><Ellipsis aria-hidden="true" /></Button>}
          <CatalogAddButton label="Motif" onClick={onAddMotif} />
        </div>
      </header>

      {summary && <GalleryStockSummary summary={summary} />}

      {needsFirstStock ? (
        <section className="mt-6 rounded-motif bg-card p-4">
          <h2 className="text-lg font-semibold">Belum ada motif</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Model ini belum memiliki motif atau stok. Tambahkan motif pertama dengan foto barang, ukuran, dan jumlah fisik.
          </p>
          <Button className="mt-4 h-12 w-full rounded-full" onClick={onFirstStock}>Tambah motif</Button>
          <Button className="mt-2 h-11 w-full rounded-full" variant="secondary" onClick={onAddMany}>Tambah banyak motif</Button>
        </section>
      ) : <>
        <div className={cn("grid grid-cols-[minmax(0,1fr)_44px] gap-2", summary ? "mt-[19px]" : "mt-4")}>
          <CatalogSearch label="Cari motif" search={search} />
          <Button
            aria-label="Filter motif"
            aria-controls={filterId}
            aria-expanded={showStockFilter}
            variant="secondary"
            size="icon"
            className="size-11 rounded-(--radius-filter) border-border bg-card"
            onClick={() => setShowStockFilter((shown) => !shown)}
            disabled={!onFilterChange}
          >
            <SlidersHorizontal aria-hidden="true" />
          </Button>
        </div>
        <div id={filterId} className="app-collapse mt-3" data-open={showStockFilter ? "true" : "false"} aria-hidden={!showStockFilter} inert={!showStockFilter}>
          <div role="group" aria-label="Status stok" className="grid grid-cols-3 gap-1 rounded-search bg-card px-[3px]">
            {filterOptions.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                tabIndex={showStockFilter ? 0 : -1}
                aria-pressed={filter === id}
                onClick={onFilterChange ? () => onFilterChange(id) : undefined}
                disabled={!onFilterChange}
                className="app-control relative h-11 rounded-search text-xs font-medium before:absolute before:inset-x-0 before:inset-y-[3px] before:rounded-[9px] aria-pressed:before:bg-border enabled:hover:before:bg-border disabled:opacity-50"
              >
                <span className="relative">{label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="mt-[9px]">
          <CatalogBatchActions compact onAddMany={onAddMany} onRestockMany={onRestockMany} />
        </div>
      </>}
      {notice && <p role="status" className="mt-2 rounded-search bg-card p-3 text-sm text-ready">{notice}</p>}
      {!needsFirstStock && <div className="mt-[13px]">
        {contentStatus ? <CatalogState status={contentStatus} /> : (
          <ul ref={list} className="app-list-enter grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-label="Daftar motif">
            {motifs.map((motif, index) => (
              <li key={motif.id} className="min-w-0"><MotifCard motif={motif} link={motifLink?.(motif.id)} eager={index < 2} /></li>
            ))}
          </ul>
        )}
      </div>}
    </AppLayout>
  );
}

function GalleryStockSummary({ summary }: { summary: StockSummary }) {
  const metrics = [
    { label: "Fisik", value: summary.physical, color: "text-foreground" },
    { label: "Keep", value: summary.keep, color: "text-keep" },
    { label: "Ready", value: summary.ready, color: "text-ready" },
  ];

  return (
    <dl className="mt-[25px] grid grid-cols-3 divide-x divide-border tabular-nums">
      {metrics.map(({ label, value, color }) => (
        <div key={label} className="min-w-0 px-3.25 nth-2:pl-3.75 nth-3:pl-4.5">
          <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
          <dd className="mt-[5px] flex flex-wrap items-baseline gap-x-2">
            <span className={cn("text-2xl leading-6 font-semibold wrap-anywhere", color)}>{catalogNumber.format(value)}</span>
            <span className="text-xs leading-4 text-muted-foreground">pcs</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
