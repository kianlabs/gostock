// Routing hash katalog stok; layar pesanan/pelanggan ada di workspace-app.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { AddModelScreen } from "@/components/catalog/add-model-screen";
import { CatalogScreen, type ModelFilter } from "@/components/catalog/catalog-screen";
import type { CatalogStatus } from "@/components/catalog/catalog-ui";
import { MotifDetailScreen } from "@/components/catalog/motif-detail-screen";
import { MotifGalleryScreen } from "@/components/catalog/motif-gallery-screen";
import { InventoryManagementSheet } from "@/components/inventory/archive-sheet";
import { MotifEditor } from "@/components/inventory/motif-editor";
import { RestockScreen } from "@/components/inventory/restock-screen";
import { StockAdjustSheet, type StockAdjustMode } from "@/components/inventory/stock-adjust-sheet";
import { StockHistoryScreen } from "@/components/inventory/stock-history-screen";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { Button } from "@/components/ui/button";
import { catalogHref, useCatalogNavigation, type CatalogLink, type CatalogRoute } from "@/lib/catalog-navigation";
import { toCatalogModel, toMotifDetail, toMotifGallery } from "@/lib/catalog-view-data";
import { getCatalogEntryReturnHash } from "@/lib/navigation";
import { confirmDiscardDraft, hasUnsavedDraft } from "@/lib/use-draft-guard";

type InventoryDialog =
  | { kind: "select-model" | "add-motif" | "manage-model" | "manage"; route: string }
  | { kind: "adjust"; route: string; motifId: number; delta: number; mode?: StockAdjustMode };

function App() {
  const { route, enterFrom, linkTo, navigate, replaceRoute } = useCatalogNavigation();
  const [feedback, setFeedback] = useState<{ route: string; message: string }>();
  const [dialog, setDialog] = useState<InventoryDialog>();
  const [modelFilter, setModelFilter] = useState<ModelFilter>("all");
  const href = route && catalogHref(route);
  const activeDialog = dialog?.route === href ? dialog : undefined;
  const notice = feedback?.route === href ? feedback?.message : undefined;
  const closeDialog = () => setDialog(undefined);

  function notify(message: string, destination: CatalogRoute) {
    closeDialog();
    setFeedback({ route: catalogHref(destination), message });
  }
  const catalog = useQuery({
    queryKey: productsQueryKey,
    queryFn: ({ signal }) => fetchProducts(signal),
    staleTime: 30_000,
  });

  const modelRoute = { kind: "models", modelSearch: route?.modelSearch ?? "" } as const;
  const navigation = { hrefs: { stok: catalogHref(modelRoute) } };

  if (!route) {
    return <CatalogScreen navigation={navigation} status={{
      kind: "empty",
      message: "Halaman katalog tidak ditemukan.",
      action: { label: "Ke Stok barang", onClick: () => replaceRoute(modelRoute) },
    }} />;
  }

  const externalReturn = getCatalogEntryReturnHash();
  function entryBackLink(): CatalogLink {
    if (!externalReturn) return linkTo(modelRoute, true);
    const target = externalReturn;
    return {
      href: target,
      onClick(event) {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void (async () => {
          if (hasUnsavedDraft() && !await confirmDiscardDraft()) return;
          window.location.hash = target.slice(1);
        })();
      },
    };
  }

  if (route.kind === "create") {
    return <AddModelScreen
      backLink={entryBackLink()}
      enterFrom={enterFrom}
      onCheckCatalog={() => {
        setFeedback(undefined);
        void catalog.refetch();
        replaceRoute({ kind: "models", modelSearch: "" });
      }}
      onSaved={(product) => {
        const destination = { kind: "gallery", productId: product.id, modelSearch: "", motifSearch: "", filter: "all" } as const;
        notify(`${product.name} berhasil disimpan.`, destination);
        replaceRoute(destination);
      }}
    />;
  }

  const refetchNotice = catalog.isError && catalog.data ? "Daftar stok gagal diperbarui. Menampilkan data terakhir." : undefined;
  let status: CatalogStatus | undefined;
  if (catalog.isPending || (catalog.isError && !catalog.data && catalog.isFetching)) {
    status = { kind: "loading" };
  } else if (catalog.isError && !catalog.data) {
    status = {
      kind: "error",
      message: "Daftar stok gagal dimuat.",
      onRetry: () => { void catalog.refetch(); },
    };
  }

  const products = catalog.data ?? [];
  function openDialog(kind: "select-model" | "add-motif" | "manage" | "manage-model") {
    if (href) setDialog({ kind, route: href });
  }

  function openStock(motifId: number, delta = 0, mode?: StockAdjustMode) {
    if (href) setDialog({ kind: "adjust", route: href, motifId, delta, mode });
  }

  function complete(message: string, destination: CatalogRoute) {
    notify(message, destination);
    navigate(destination, true);
  }

  function addFirstStock(productId: number) {
    navigate({ kind: "gallery", productId, modelSearch: "", motifSearch: "", filter: "all", view: "single" });
  }

  const newModel = () => navigate({ kind: "create", modelSearch: "" });
  if (route.kind === "models") {
    if (catalog.data && route.view === "restock") {
      return <RestockScreen onCreate={newModel} onFirstStock={addFirstStock} products={products} backLink={entryBackLink()} onSaved={(message) => complete(message, modelRoute)} />;
    }
    const query = searchTerm(route.modelSearch);
    const setSearch = (modelSearch: string) => {
      setFeedback(undefined);
      replaceRoute({ ...route, modelSearch });
    };
    const allModels = products.map(toCatalogModel);
    const summary = {
      models: allModels.length,
      ready: allModels.reduce((sum, item) => sum + (item.ready ?? 0), 0),
      keep: allModels.reduce((sum, item) => sum + (item.keep ?? 0), 0),
    };
    const models = allModels.filter((model) => matches(model.name, query) && matchesModelFilter(model, modelFilter));

    if (!status && !products.length) {
      status = { kind: "empty", message: "Mulai dengan menambahkan nama model dan harga dasar.",
        action: { label: "Tambah model pertama", onClick: newModel } };
    }
    if (!status && products.length > 0 && models.length === 0) {
      status = {
        kind: "empty",
        message: modelFilter === "all" ? "Model tidak ditemukan." : "Belum ada model pada filter ini.",
        action: { label: modelFilter === "all" ? "Hapus pencarian" : "Reset filter", onClick: () => { setSearch(""); setModelFilter("all"); } },
      };
    }

    return <>
      <CatalogScreen
        enterFrom={enterFrom}
        models={models}
        summary={products.length > 0 ? summary : undefined}
        filter={modelFilter}
        onFilterChange={setModelFilter}
        modelLink={(productId) => linkTo({
          kind: "gallery", productId, modelSearch: route.modelSearch, motifSearch: "", filter: "all",
        })}
        navigation={navigation}
        search={{ value: route.modelSearch, onChange: setSearch }}
        status={status}
        addModelLink={linkTo({ kind: "create", modelSearch: route.modelSearch })}
        notice={notice ?? refetchNotice}
        onAddMany={!status && products.length ? () => openDialog("select-model") : undefined}
        onRestockMany={!status && products.some(({ motifs }) => motifs.length > 0) ? () => navigate({ ...route, view: "restock" }) : undefined}
      />
      {(activeDialog?.kind === "select-model" || (!status && route.view === "pilih-model")) && <InventorySheet title="Pilih model" onClose={() => {
        closeDialog();
        if (route.view === "pilih-model") replaceRoute(modelRoute);
      }}>
        {!products.length && <p className="my-3 text-sm text-muted-foreground">Tambahkan model sebelum menambah motif.</p>}
        <ul className="mt-3 grid gap-2">
          {products.map((product) => <li key={product.id}>
            <Button className="h-11 w-full justify-start rounded-full" variant="secondary" onClick={() => {
              closeDialog();
              navigate({ kind: "gallery", productId: product.id, modelSearch: route.modelSearch, motifSearch: "", filter: "all", view: route.view === "pilih-model" ? "single" : "bulk" });
            }}>{product.name}</Button>
          </li>)}
        </ul>
      </InventorySheet>}
    </>;
  }

  const product = catalog.data?.find(({ id }) => id === route.productId);
  if (!status && !product) status = { kind: "empty", message: "Model tidak ditemukan." };

  if (route.kind === "gallery") {
    const galleryRoute = { ...route, view: undefined };
    const gallery = product && toMotifGallery(product);
    if (product && route.view === "edit-model") {
      return <AddModelScreen
        key={product.id}
        product={product}
        backLink={linkTo(galleryRoute, true)}
        enterFrom={enterFrom}
        onCheckCatalog={() => {
          void catalog.refetch();
          navigate(galleryRoute, true);
        }}
        onSaved={(saved) => complete(`${saved.name} berhasil diperbarui.`, galleryRoute)}
      />;
    }
    if (product && route.view === "restock") {
      return <RestockScreen onCreate={newModel} onFirstStock={addFirstStock} products={products} initialProductId={product.id} backLink={linkTo(galleryRoute, true)}
        onSaved={(message, productId) => complete(message, { ...galleryRoute, productId, filter: "all", motifSearch: "" })} />;
    }
    if (product && (route.view === "single" || route.view === "bulk")) {
      return <MotifEditor key={`${product.id}/${route.view}`} product={product} mode={route.view}
        onClose={() => navigate(galleryRoute, true)} onSaved={(message) => complete(message, { ...galleryRoute, filter: "all", motifSearch: "" })} />;
    }
    const query = searchTerm(route.motifSearch);
    const motifs = gallery?.motifs
      .filter((motif) => matches(motif.name, query) && matchesStock(motif.ready, route.filter))
      .map((motif) => {
        const control = motif.stockControl;
        if (control?.kind === "stepper") {
          return { ...motif, stockControl: {
            ...control, onDecrease: control.physical > motif.keep ? () => openStock(motif.id, -1, "reduce") : undefined,
            onIncrease: () => openStock(motif.id, 1, "add"),
          } };
        }
        return control ? { ...motif, stockControl: { ...control, onAdjust: () => openStock(motif.id) } } : motif;
      });

    if (!status && gallery?.motifs.length && motifs?.length === 0) {
      status = {
        kind: "empty",
        message: route.filter === "all" ? "Motif tidak ditemukan." : "Belum ada motif pada filter ini.",
        action: {
          label: route.filter === "all" ? "Hapus pencarian" : "Reset filter",
          onClick: () => replaceRoute({ ...route, motifSearch: "", filter: "all" }),
        },
      };
    }

    const adjusting = activeDialog?.kind === "adjust" && product?.motifs.find(({ id }) => id === activeDialog.motifId);
    return <>
      <MotifGalleryScreen
        key={route.productId}
        modelName={product?.name ?? "Galeri motif"}
        modelPrice={product?.price}
        motifCount={product?.motifs.length}
        summary={gallery?.summary}
        motifs={motifs}
        status={status}
        search={{ value: route.motifSearch, onChange: (motifSearch) => replaceRoute({ ...route, motifSearch }) }}
        filter={route.filter}
        onFilterChange={(filter) => replaceRoute({ ...route, filter })}
        backLink={linkTo(modelRoute, true)}
        motifLink={(motifId) => linkTo({ ...route, kind: "detail", view: undefined, motifId })}
        navigation={navigation}
        enterFrom={enterFrom}
        notice={notice ?? refetchNotice}
        onManageModel={product ? () => openDialog("manage") : undefined}
        onFirstStock={() => addFirstStock(route.productId)}
        onAddMotif={product ? () => openDialog("add-motif") : undefined}
        onAddMany={product ? () => navigate({ ...route, view: "bulk" }) : undefined}
        onRestockMany={product?.motifs.length ? () => navigate({ ...route, view: "restock" }) : undefined}
      />
      {product && activeDialog?.kind === "add-motif" && <InventorySheet title="Tambah motif" onClose={closeDialog}>
        <div className="mt-4 grid gap-2">
          <Button className="h-11 rounded-full" onClick={() => { closeDialog(); navigate({ ...route, view: "single" }); }}>Tambah satu motif</Button>
          <Button variant="secondary" className="h-11 rounded-full" onClick={() => { closeDialog(); navigate({ ...route, view: "bulk" }); }}>Tambah banyak motif</Button>
        </div>
      </InventorySheet>}
      {product && activeDialog?.kind === "manage" && <InventoryManagementSheet kind="produk" name={product.name} variants={product.motifs.flatMap(({ variants }) => variants)} path={`/api/products/${product.id}`}
        onClose={closeDialog} onEdit={() => { closeDialog(); navigate({ ...route, view: "edit-model" }); }}
        onArchived={() => complete("Produk berhasil diarsipkan.", modelRoute)}
        onDeleted={() => complete("Produk berhasil dihapus.", modelRoute)} />}
      {product && adjusting && activeDialog?.kind === "adjust" && <StockAdjustSheet key={adjusting.id} product={product} motif={adjusting}
        initialDelta={activeDialog.delta} mode={activeDialog.mode} onClose={closeDialog} onSaved={(message) => notify(message, galleryRoute)} />}
    </>;
  }

  const motifId = route.motifId;
  const motif = product?.motifs.find(({ id }) => id === motifId);
  const detail = product && motif ? toMotifDetail(product, motif) : undefined;
  const parent = { ...route, kind: "gallery", view: undefined } as const;
  const detailRoute = { ...route, kind: "detail", motifId, view: undefined } as const;
  const galleryRoute = { ...route, kind: "gallery", view: undefined } as const;
  const currentRoute = detailRoute;
  const backFromSubView = detailRoute;
  if (product && motif && route.view === "edit-motif") {
    return <MotifEditor key={motif.id} product={product} motif={motif} mode="edit"
      onClose={() => navigate(backFromSubView, true)} onSaved={(message) => complete(message, backFromSubView)} />;
  }
  if (product && motif && route.view === "history") {
    return <StockHistoryScreen product={product} motif={motif} backLink={linkTo(backFromSubView, true)} />;
  }
  return <>
    <MotifDetailScreen
      key={`${route.productId}/${motifId}`}
      detail={detail}
      status={status ?? (detail ? undefined : { kind: "empty", message: "Motif tidak ditemukan." })}
      enterFrom={enterFrom}
      backLink={linkTo(parent, true)}
      notice={notice ?? refetchNotice}
      onStockHistory={motif ? () => navigate({ ...detailRoute, view: "history" }) : undefined}
      onAdjustStock={motif?.variants.length ? (mode) => openStock(motif.id, 0, mode) : undefined}
      onRestock={motif?.variants.length ? () => navigate({ ...galleryRoute, view: "restock" }) : undefined}
      onManageMotif={motif ? () => openDialog("manage") : undefined}
      onManageSizes={motif ? () => navigate({ ...detailRoute, view: "edit-motif" }) : undefined}
      orderHref={motif && detail && detail.ready > 0 ? `#/pesanan/catat?model=${route.productId}&motif=${motifId}` : undefined}
    />
    {product && motif && activeDialog?.kind === "adjust" && <StockAdjustSheet product={product} motif={motif}
      mode={activeDialog.mode} onClose={closeDialog} onSaved={(message) => notify(message, currentRoute)} />}
    {product && motif && activeDialog?.kind === "manage" && <InventoryManagementSheet kind="motif" name={motif.name} variants={motif.variants}
      label={`${product.name} · ${motif.name}`}
      path={`/api/products/${product.id}/motifs/${motif.id}`} onClose={closeDialog}
      onEdit={() => { closeDialog(); navigate({ ...detailRoute, view: "edit-motif" }); }}
      onArchived={() => complete("Motif berhasil diarsipkan.", parent)}
      onDeleted={() => complete("Motif berhasil dihapus.", galleryRoute)} />}
  </>;
}

function matchesModelFilter(model: { motifCount?: number; ready?: number }, filter: ModelFilter) {
  if (filter === "ready") return (model.ready ?? 0) > 0;
  if (filter === "out") return (model.motifCount ?? 0) > 0 && (model.ready ?? 0) === 0;
  if (filter === "empty") return (model.motifCount ?? 0) === 0;
  return true;
}

function searchTerm(text: string) {
  return text.trim().toLocaleLowerCase("id-ID");
}

function matches(name: string, query: string) {
  return name.toLocaleLowerCase("id-ID").includes(query);
}

function matchesStock(ready: number, filter: Extract<CatalogRoute, { kind: "gallery" }>["filter"]) {
  if (filter === "ready") return ready > 0;
  if (filter === "out-of-stock") return ready === 0;
  return true;
}

export default App;
