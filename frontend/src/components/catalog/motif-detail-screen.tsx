import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue } from "@/components/layout/inset-ui";
import type { StockAdjustMode } from "@/components/inventory/stock-adjust-sheet";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { cn } from "@/lib/utils";
import { catalogNumber, formatRupiah } from "./catalog-format";
import { CatalogPhoto, type CatalogPhotoSource } from "./catalog-photo";
import { CatalogBackButton, CatalogState, type CatalogStatus } from "./catalog-ui";
import { MotifPhotoViewer } from "./motif-photo-viewer";

export interface MotifDetail {
  modelName: string;
  motifName: string;
  price: number;
  ready: number;
  photo?: CatalogPhotoSource;
  previewPhoto?: CatalogPhotoSource;
  sizes: readonly MotifSizeRow[];
}

export interface MotifSizeRow {
  id: number;
  size: string;
  price: number;
  physical: number;
  keep: number;
  ready: number;
}

export interface MotifDetailScreenProps {
  detail?: MotifDetail;
  status?: CatalogStatus;
  enterFrom?: "right" | "left";
  backLink?: CatalogLink;
  backLabel?: string;
  onStockHistory?: () => void;
  onAdjustStock?: (mode: StockAdjustMode) => void;
  onRestock?: () => void;
  onManageMotif?: () => void;
  onDeleteMistake?: () => void;
  onManageSizes?: () => void;
  notice?: string;
  orderHref?: string;
}

export function MotifDetailScreen({
  detail, status, enterFrom, backLink, backLabel = "Kembali ke galeri motif", onStockHistory, onAdjustStock, onRestock, onManageMotif, onDeleteMistake, notice, orderHref, onManageSizes,
}: MotifDetailScreenProps) {
  const canAct = !status && !!detail;
  const actions = (
    <div className="app-bottom" role="group" aria-label="Aksi motif">
      <div className="grid min-h-[72px] grid-cols-[140fr_218fr] items-center gap-2.5 rounded-action-bar border border-border bg-card p-[9px]">
        <Button variant="secondary" className="h-[52px] rounded-(--radius-action) px-2 text-[clamp(12px,3.9vw,16px)] font-semibold" onClick={() => onAdjustStock?.("correct")} disabled={!canAct || !onAdjustStock}>
          Koreksi stok
        </Button>
        <Button className="h-[52px] rounded-(--radius-action) px-2 text-[clamp(12px,3.9vw,16px)] font-semibold" nativeButton={!orderHref} render={orderHref ? <a href={orderHref} /> : undefined} disabled={!canAct || !orderHref}>
          Catat pesanan
        </Button>
      </div>
    </div>
  );

  return (
    <AppLayout footer={actions} enterFrom={enterFrom} mainClassName="px-5 pt-[max(16px,env(safe-area-inset-top,0px))] pb-[calc(108px+env(safe-area-inset-bottom,0px))]">
      <header className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3.5">
        <CatalogBackButton label={backLabel} link={backLink} />
        <h1 className="text-[clamp(1.125rem,5.8vw,1.5rem)] leading-tight font-semibold tracking-[-0.025em]">Detail motif</h1>
        <Button variant="ghost" className="h-11 px-0 font-normal text-info" onClick={onStockHistory} disabled={!canAct || !onStockHistory}>
          Riwayat stok
        </Button>
      </header>

      {notice && <p role="status" className="mt-2 rounded-search bg-card p-3 text-sm text-ready">{notice}</p>}
      <div className="mt-3.5">
        {status ? <CatalogState status={status} /> : detail ? (
          <>
            {detail.photo?.src.trim() ? (
              <MotifPhotoViewer key={detail.photo.src} photo={detail.photo} previewPhoto={detail.previewPhoto} title={`${detail.modelName} · ${detail.motifName}`} />
            ) : (
              <CatalogPhoto photo={detail.photo} placeholder="Foto motif" className="mx-auto max-w-[268px] rounded-photo bg-card" eager />
            )}
            <div className="mt-3.5 tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <p className="leading-5 text-muted-foreground wrap-anywhere">{detail.modelName}</p>
                <Button className="h-11 rounded-full text-info" variant="ghost" onClick={onManageMotif}>Kelola motif</Button>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <h2 className="min-w-0 text-2xl leading-[30px] font-semibold tracking-[-0.02em] wrap-anywhere">{detail.motifName}</h2>
                <p className="text-xl leading-[26px] font-semibold tracking-[-0.02em]">{formatRupiah(detail.price)}</p>
              </div>
              <div className="mt-2">
                {detail.ready === 0
                  ? <span className="text-base font-semibold text-destructive">Habis (0 pcs ready)</span>
                  : <QuantityValue value={catalogNumber.format(detail.ready)} unit="pcs ready" scale="item" tone="ready" />}
              </div>
            </div>
            <div className="mt-[13px]">
              {detail.sizes.length > 0 ? <MotifSizeTable sizes={detail.sizes} /> : <CatalogState status={{ kind: "empty", message: "Belum ada ukuran.", action: onManageSizes ? { label: "Kelola ukuran", onClick: onManageSizes } : undefined }} />}
            </div>
            {(onRestock || onAdjustStock || onDeleteMistake) && <div className="mt-4 flex flex-wrap gap-2">
              {onRestock && <Button variant="secondary" className="h-11 rounded-full" onClick={onRestock}>Restock</Button>}
              {onAdjustStock && <Button variant="secondary" className="h-11 rounded-full" onClick={() => onAdjustStock("add")}>Tambah stok</Button>}
              {onAdjustStock && <Button variant="outline" className="h-11 rounded-full" onClick={() => onAdjustStock("reduce")}>Kurangi stok</Button>}
              {onDeleteMistake && <Button variant="ghost" className="h-11 rounded-full text-destructive" onClick={onDeleteMistake}>Hapus salah input</Button>}
            </div>}
          </>
        ) : <CatalogState status={{ kind: "empty", message: "Detail motif tidak tersedia." }} />}
      </div>
    </AppLayout>
  );
}

function MotifSizeTable({ sizes }: { sizes: readonly MotifSizeRow[] }) {
  return (
    <InsetGroup>
      <table className="w-full border-separate border-spacing-0 text-right text-sm tabular-nums [&_td]:px-2 [&_th]:px-2 [&_tr>:first-child]:pl-3.5 [&_tr>:last-child]:pr-3.5">
        <caption className="sr-only">Stok per ukuran. Harga dalam rupiah.</caption>
        <colgroup>
          <col className="w-[18%]" />
          <col className="w-[22%]" />
          <col className="w-[18%]" />
          <col className="w-[18%]" />
          <col className="w-[24%]" />
        </colgroup>
        <thead className="bg-secondary/70 text-xs text-muted-foreground">
          <tr className="h-[36px] [&_th]:font-medium">
            <th scope="col" className="text-left">Ukuran</th>
            <th scope="col">Harga</th>
            <th scope="col">Fisik</th>
            <th scope="col">Keep</th>
            <th scope="col">Ready</th>
          </tr>
        </thead>
        <tbody>
          {sizes.map((row) => (
            <tr key={row.id} className="h-[52px] [&>*]:border-t [&>*]:border-border/70 [&>*]:py-2 [&>*]:wrap-anywhere">
              <th scope="row" className="text-left text-[15px] font-semibold">{row.size}</th>
              <td className="text-[13.5px] text-muted-foreground">{catalogNumber.format(row.price)}</td>
              <td className="text-[20px] leading-none font-semibold text-foreground">{catalogNumber.format(row.physical)}</td>
              <td className={cn("text-[20px] leading-none font-semibold", row.keep === 0 ? "text-muted-foreground" : "text-keep")}>{catalogNumber.format(row.keep)}</td>
              <td className={cn("text-[20px] leading-none font-semibold", row.ready === 0 ? "text-destructive" : "text-ready")}>{catalogNumber.format(row.ready)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </InsetGroup>
  );
}
