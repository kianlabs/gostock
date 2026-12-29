// Routing hash katalog stok; layar pesanan/pelanggan ada di workspace-app.
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { CatalogScreen, type ModelFilter } from "@/components/catalog/catalog-screen";
import { CatalogState, type CatalogStatus } from "@/components/catalog/catalog-ui";
import { MotifDetailScreen } from "@/components/catalog/motif-detail-screen";
import { MotifGalleryScreen } from "@/components/catalog/motif-gallery-screen";
import { InventoryManagementSheet } from "@/components/inventory/archive-sheet";
import { DeleteCatalogSheet } from "@/components/inventory/delete-catalog-sheet";
import { StockAdjustSheet, type StockAdjustMode } from "@/components/inventory/stock-adjust-sheet";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { Button } from "@/components/ui/button";
import { catalogHref, useCatalogNavigation, type CatalogLink, type CatalogRoute } from "@/lib/catalog-navigation";
import { toCatalogModel, toMotifDetail, toMotifGallery, isLowOrOutReady, sortProductsAZ } from "@/lib/catalog-view-data";
import { getCatalogEntryReturnHash } from "@/lib/navigation";
import { confirmDiscardDraft, hasUnsavedDraft } from "@/lib/use-draft-guard";

// Layar tulis & riwayat katalog dimuat terpisah agar bundle awal tetap ringan di iPhone Safari.
const AddModelScreen = lazy(() => import("@/components/catalog/add-model-screen").then((m) => ({ default: m.AddModelScreen })));
const MotifEditor = lazy(() => import("@/components/inventory/motif-editor").then((m) => ({ default: m.MotifEditor })));
const RestockScreen = lazy(() => import("@/components/inventory/restock-screen").then((m) => ({ default: m.RestockScreen })));
const StockReconcileScreen = lazy(() => import("@/components/inventory/stock-reconcile-screen").then((m) => ({ default: m.StockReconcileScreen })));
const StockHistoryScreen = lazy(() => import("@/components/inventory/stock-history-screen").then((m) => ({ default: m.StockHistoryScreen })));

const subscreenFallback = (
  <div className="mx-auto max-w-md px-4 pt-8">
    <CatalogState status={{ kind: "loading" }} />
  </div>
);

type InventoryDialog =
  | { kind: "select-model" | "manage" | "delete-mistake"; route: string }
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
    return <Suspense fallback={subscreenFallback}><AddModelScreen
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
    /></Suspense>;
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

  const products = sortProductsAZ(catalog.data ?? []);
  function openDialog(kind: "select-model" | "manage" | "delete-mistake") {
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
      return <Suspense fallback={subscreenFallback}><RestockScreen onCreate={newModel} onFirstStock={addFirstStock} products={products} backLink={entryBackLink()} onSaved={(message) => complete(message, modelRoute)} /></Suspense>;
    }
    if (catalog.data && route.view === "cocokkan") {
      return <Suspense fallback={subscreenFallback}><StockReconcileScreen products={products} backLink={linkTo(modelRoute, true)} onFinished={(message) => complete(message, modelRoute)} /></Suspense>;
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
        onReconcile={!status && products.some(({ motifs }) => motifs.length > 0) ? () => navigate({ ...route, view: "cocokkan" }) : undefined}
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
      return <Suspense fallback={subscreenFallback}><AddModelScreen
        key={product.id}
        product={product}
        backLink={linkTo(galleryRoute, true)}
        enterFrom={enterFrom}
        onCheckCatalog={() => {
          void catalog.refetch();
          navigate(galleryRoute, true);
        }}
        onSaved={(saved) => complete(`${saved.name} berhasil diperbarui.`, galleryRoute)}
      /></Suspense>;
    }
    if (product && route.view === "restock") {
      return <Suspense fallback={subscreenFallback}><RestockScreen onCreate={newModel} onFirstStock={addFirstStock} products={products} initialProductId={product.id} backLink={linkTo(galleryRoute, true)}
        onSaved={(message, productId) => complete(message, { ...galleryRoute, productId, filter: "all", motifSearch: "" })} /></Suspense>;
    }
    if (product && (route.view === "single" || route.view === "bulk")) {
      return <Suspense fallback={subscreenFallback}><MotifEditor key={`${product.id}/${route.view}`} product={product} mode={route.view}
        onClose={() => navigate(galleryRoute, true)} onSaved={(message) => complete(message, { ...galleryRoute, filter: "all", motifSearch: "" })} /></Suspense>;
    }
    const query = searchTerm(route.motifSearch);
    const motifs = gallery?.motifs
      .filter((motif) => matches(motif.name, query) && matchesStock(motif.ready, route.filter))
      .map((motif) => ({
        ...motif,
        keepHref: `#/pesanan/catat?model=${route.productId}&motif=${motif.id}`,
        onRestock: product?.motifs.find(({ id }) => id === motif.id)?.variants.length
          ? () => openStock(motif.id, 0, "add")
          : undefined,
      }));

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
        onDeleteModelMistake={product && product.motifs.length === 0 ? () => openDialog("delete-mistake") : undefined}
        onFirstStock={() => addFirstStock(route.productId)}
        onAddMotif={product ? () => navigate({ ...route, view: "single" }) : undefined}
        onAddMany={product ? () => navigate({ ...route, view: "bulk" }) : undefined}
        onRestockMany={product?.motifs.length ? () => navigate({ ...route, view: "restock" }) : undefined}
      />
      {product && activeDialog?.kind === "delete-mistake" && <DeleteCatalogSheet kind="produk" name={product.name} label={product.name}
        variants={product.motifs.flatMap(({ variants }) => variants)} path={`/api/products/${product.id}`}
        onClose={closeDialog} onDeleted={() => complete("Produk berhasil dihapus.", modelRoute)} />}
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
    return <Suspense fallback={subscreenFallback}><MotifEditor key={motif.id} product={product} motif={motif} mode="edit"
      onClose={() => navigate(backFromSubView, true)} onSaved={(message) => complete(message, backFromSubView)} /></Suspense>;
  }
  if (product && motif && route.view === "history") {
    return <Suspense fallback={subscreenFallback}><StockHistoryScreen product={product} motif={motif} backLink={linkTo(backFromSubView, true)} /></Suspense>;
  }
  const canDeleteMotifMistake = !!motif && motif.variants.every((variant) => variant.reserved === 0);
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
      onDeleteMistake={canDeleteMotifMistake ? () => openDialog("delete-mistake") : undefined}
      onManageSizes={motif ? () => navigate({ ...detailRoute, view: "edit-motif" }) : undefined}
      orderHref={motif && detail && detail.ready > 0 ? `#/pesanan/catat?model=${route.productId}&motif=${motifId}` : undefined}
    />
    {product && motif && activeDialog?.kind === "adjust" && <StockAdjustSheet product={product} motif={motif}
      mode={activeDialog.mode} onClose={closeDialog} onSaved={(message) => notify(message, currentRoute)} />}
    {product && motif && activeDialog?.kind === "delete-mistake" && <DeleteCatalogSheet kind="motif" name={motif.name}
      label={`${product.name} · ${motif.name}`} variants={motif.variants}
      path={`/api/products/${product.id}/motifs/${motif.id}`} onClose={closeDialog}
      onDeleted={() => complete("Motif berhasil dihapus.", galleryRoute)} />}
    {product && motif && activeDialog?.kind === "manage" && <InventoryManagementSheet kind="motif" name={motif.name} variants={motif.variants}
      label={`${product.name} · ${motif.name}`}
      path={`/api/products/${product.id}/motifs/${motif.id}`} onClose={closeDialog}
      onEdit={() => { closeDialog(); navigate({ ...detailRoute, view: "edit-motif" }); }}
      onArchived={() => complete("Motif berhasil diarsipkan.", parent)}
      onDeleted={() => complete("Motif berhasil dihapus.", galleryRoute)} />}
  </>;
}

function matchesModelFilter(model: { motifCount?: number; ready?: number; attentionCount?: number }, filter: ModelFilter) {
  if (filter === "attention") return (model.attentionCount ?? 0) > 0;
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
  if (filter === "attention") return isLowOrOutReady(ready);
  if (filter === "ready") return ready > 0;
  if (filter === "out-of-stock") return ready === 0;
  return true;
}

export default App;
