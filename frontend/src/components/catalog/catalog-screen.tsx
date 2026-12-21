import { useMovingList } from "@/lib/motion";
import { Check } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import type { BottomNavProps } from "@/components/layout/bottom-nav";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { catalogNumber } from "./catalog-format";
import { CatalogAddButton, CatalogBatchActions, CatalogSearch, CatalogState, type CatalogSearchProps, type CatalogStatus } from "./catalog-ui";
import { ModelCard, type CatalogModel } from "./model-card";

export interface CatalogScreenProps {
  models?: readonly CatalogModel[];
  search?: CatalogSearchProps;
  status?: CatalogStatus;
  navigation?: BottomNavProps;
  enterFrom?: "right" | "left";
  modelLink?: (productId: number) => CatalogLink;
  addModelLink?: CatalogLink;
  notice?: string;
  onFirstStock: (productId: number) => void;
  onAddMany?: () => void;
  onRestockMany?: () => void;
}

export function CatalogScreen({ models = [], search, status, navigation, enterFrom, modelLink, addModelLink, notice, onFirstStock, onAddMany, onRestockMany }: CatalogScreenProps) {
  const contentStatus = status ?? (models.length === 0 ? { kind: "empty", message: "Belum ada model." } as const : undefined);

  const list = useMovingList();
  return (
    <AppLayout navigation={navigation} enterFrom={enterFrom} mainClassName="px-5 pt-[max(54px,env(safe-area-inset-top,0px))]">
      <header className="grid grid-cols-[1fr_auto] items-center gap-2">
        <h1 className="text-[clamp(1.5rem,7.8vw,2rem)] leading-tight font-semibold tracking-[-0.025em]">Stok barang</h1>
        <CatalogAddButton label="Produk" link={addModelLink} className="w-[106px] max-[340px]:w-auto" />
      </header>
      <CatalogSearch label="Cari nama model" search={search} className="mt-[15px] min-h-[50px]" />
      <div className="mt-2.5">
        <CatalogBatchActions onAddMany={onAddMany} onRestockMany={onRestockMany} />
      </div>

      {notice && <p role="status" className="mt-2 flex items-center gap-2 rounded-search bg-card p-3 text-sm text-ready wrap-anywhere">
        <Check aria-hidden="true" className="size-4 shrink-0" />{notice}
      </p>}

      {contentStatus ? (
        <div className="mt-2"><CatalogState status={contentStatus} /></div>
      ) : (
        <>
          <p className="mt-2 text-sm leading-5 text-muted-foreground tabular-nums" role="status">
            {catalogNumber.format(models.length)} model
          </p>
          <ul ref={list} className="app-list-enter mt-3 grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-label="Daftar model">
            {models.map((model, index) => (
              <li key={model.id} className="min-w-0"><ModelCard model={model} onFirstStock={() => onFirstStock(model.id)} link={modelLink?.(model.id)} eager={index < 2} /></li>
            ))}
          </ul>
        </>
      )}
    </AppLayout>
  );
}
