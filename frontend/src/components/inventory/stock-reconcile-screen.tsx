import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, ImagePlus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { dashboardKey } from "@/api/dashboard";
import { apiRequest, generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { CatalogPhoto } from "@/components/catalog/catalog-photo";
import { CatalogBackButton, CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue } from "@/components/layout/inset-ui";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { sortProductsAZ } from "@/lib/catalog-view-data";
import { confirmAction } from "@/lib/confirm";
import {
  appendReconcileItems,
  beginPhotoImport,
  buildReconcileStockRequest,
  checkedSizes,
  clearReconcileSession,
  confirmPhotosComplete,
  createReconcileItems,
  isMatchEvidence,
  loadReconcileSession,
  newFailedPhoto,
  nextPendingItemId,
  removeReconcileItem,
  subscribeReconcileSession,
  updateReconcileItem,
  withCheckedSize,
  type ReconcileItemGuard,
  summarizeReconcileProgress,
  type ReconcileItem,
  type ReconcilePendingRequest,
  type ReconcileSession,
} from "@/lib/reconcile-store";
import { useOverlayBack } from "@/lib/use-overlay-back";
import { cn } from "@/lib/utils";
import { fetchDbInstanceId, getCurrentDbInstanceId, reconcileOperation, retireForeignRequest, setCurrentDbInstanceId } from "@/lib/uncertain-storage";
import type { Motif, Product, Variant } from "@/types/product";
import { inventoryInteger } from "./motif-draft";
import { maxStock, type StockResult } from "./stock-api";
import { StockQuantity } from "./stock-controls";
import { ReconcileMissingPanel } from "./reconcile-missing-panel";

type QueueFilter = "all" | "pending" | "done";

export interface StockReconcileScreenProps {
  products: readonly Product[];
  backLink: CatalogLink;
  onFinished: (message: string) => void;
}

function useBlobUrl(blob: Blob | undefined): string | undefined {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : undefined), [blob]);
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

export function StockReconcileScreen({ products, backLink, onFinished }: StockReconcileScreenProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const retryInputRef = useRef<HTMLInputElement>(null);
  const retryPhotoId = useRef<string>(undefined);
  const sortedProducts = useMemo(() => sortProductsAZ(products), [products]);

  const [session, setSession] = useState<ReconcileSession>();
  const [loadingSession, setLoadingSession] = useState(true);
  const [storageError, setStorageError] = useState<string>();
  const [importing, setImporting] = useState<{ current: number; total: number }>();
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [activeItemId, setActiveItemId] = useState<string>();
  const [detailBusy, setDetailBusy] = useState(false);

  // Reuse Blob identity so an unrelated status update does not recreate every
  // thumbnail object URL. Ignore asynchronous snapshots older than our last read.
  const sessionRead = useRef(0);
  function publishSession(next: ReconcileSession | undefined) {
    setSession((previous) => {
      if (!next || previous?.id !== next.id) return next;
      if (previous.revision > next.revision) return previous;
      const old = new Map(previous.items.map((item) => [item.id, item]));
      return { ...next, items: next.items.map((item) => {
        const before = old.get(item.id);
        return before ? { ...item, photoBlob: before.photoBlob } : item;
      }) };
    });
  }

  useEffect(() => {
    let active = true;
    const reload = () => {
      const serial = ++sessionRead.current;
      void loadReconcileSession()
        .then((loaded) => {
          if (!active || serial !== sessionRead.current) return;
          publishSession(loaded);
          setLoadingSession(false);
        })
        .catch((error: unknown) => {
          if (!active || serial !== sessionRead.current) return;
          setStorageError(error instanceof Error ? error.message : "Gagal memuat draft foto.");
          setLoadingSession(false);
        });
    };
    reload();
    const unsubscribe = subscribeReconcileSession(reload);
    return () => { active = false; unsubscribe(); };
  }, []);

  async function applySavedSession(operation: Promise<ReconcileSession | undefined>) {
    try {
      const next = await operation;
      ++sessionRead.current;
      publishSession(next);
      setStorageError(undefined);
      return next;
    } catch (error) {
      // A rejected stale action also needs the latest queue for recovery.
      const serial = ++sessionRead.current;
      const latest = await loadReconcileSession().catch(() => session);
      if (serial === sessionRead.current) publishSession(latest);
      throw error;
    }
  }

  async function handleFilesSelected(fileList: FileList | null, retryId?: string) {
    if (!fileList || fileList.length === 0 || session?.missingPending) return;
    const files = Array.from(fileList).filter((file) => file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name));
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (retryInputRef.current) retryInputRef.current.value = "";
    if (!files.length) {
      setStorageError("Pilih berkas foto (JPG, PNG, WebP, atau HEIC).");
      return;
    }
    setStorageError(undefined);
    setImporting({ current: 0, total: files.length });
    try {
      const selected = retryId ? [] : files.map(newFailedPhoto);
      const current = retryId ? session : await applySavedSession(beginPhotoImport(session?.id, selected));
      const attempted = retryId ? [retryId] : selected.map((photo) => photo.id);
      const { items: added, failed } = await createReconcileItems(files, (done, total) => setImporting({ current: done, total }));
      await applySavedSession(appendReconcileItems(current?.id, added, attempted, failed));
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Gagal menyiapkan foto antrean.");
    } finally {
      setImporting(undefined);
    }
  }

  async function confirmComplete() {
    if (!session?.failedPhotos?.length) return;
    const photos = session.failedPhotos;
    const ok = await confirmAction(
      `${photos.length} foto gagal tidak akan dicocokkan. Lanjutkan hanya jika semua motif di foto itu sudah ada di foto lain; motif yang tidak muncul dapat ditandai habis.`,
      { title: "Daftar foto sudah lengkap?", confirmLabel: "Ya, sudah lengkap", cancelLabel: "Kembali" },
    );
    if (!ok) return;
    try {
      await applySavedSession(confirmPhotosComplete(session.id, photos.map((photo) => photo.id)));
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Konfirmasi belum tersimpan.");
    }
  }

  async function updateItem(itemId: string, updater: (item: ReconcileItem) => ReconcileItem, guard: ReconcileItemGuard) {
    if (!session) throw new Error("Sesi foto sudah ditutup.");
    return applySavedSession(updateReconcileItem(session.id, itemId, guard, updater));
  }

  async function removeItem(itemId: string) {
    if (!session || session.missingPending) return;
    const item = session.items.find((entry) => entry.id === itemId);
    if (!item || item.pendingRequest || isMatchEvidence(item)) return;
    const ok = await confirmAction(
      "Foto ini hanya dihapus dari antrean lokal, tidak mengubah stok atau katalog.",
      { title: "Hapus foto dari antrean?", confirmLabel: "Hapus", cancelLabel: "Batal" },
    );
    if (!ok) return;
    try {
      await applySavedSession(removeReconcileItem(session.id, itemId, item.revision));
      if (activeItemId === itemId) setActiveItemId(undefined);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Foto belum bisa dihapus.");
    }
  }

  async function finishSession() {
    if (!session) return;
    if (session.missingPending) { setStorageError("Selesaikan koreksi model belum terkonfirmasi dulu."); return; }
    const progress = summarizeReconcileProgress(session.items);
    if (progress.uncertain > 0) {
      setStorageError("Masih ada koreksi stok yang hasilnya belum pasti. Selesaikan atau coba lagi dulu sebelum menutup sesi.");
      return;
    }
    const message = progress.pending > 0
      ? `Masih ada ${progress.pending} foto yang belum dicek. Akhiri sesi dan hapus semua draft foto dari perangkat?`
      : `Hapus ${progress.total} draft foto dari perangkat dan akhiri sesi cocokkan stok?`;
    const ok = await confirmAction(message, {
      title: progress.pending > 0 ? "Akhiri sesi lebih awal?" : "Selesaikan sesi cocokkan stok?",
      confirmLabel: "Selesai & hapus foto",
      cancelLabel: "Kembali",
    });
    if (!ok) return;
    try {
      await applySavedSession(clearReconcileSession(session.id, session.revision));
      setActiveItemId(undefined);
      onFinished(`Cocokkan stok selesai: ${progress.adjusted} dikoreksi, ${progress.checked} sudah dicek.`);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Draft foto belum bisa dihapus.");
    }
  }

  async function refreshCatalog(): Promise<Product[]> {
    await queryClient.cancelQueries({ queryKey: productsQueryKey, exact: true });
    const latest = await fetchProducts();
    if (!Array.isArray(latest)) throw new Error("Katalog terbaru tidak valid.");
    queryClient.setQueryData(productsQueryKey, latest);
    void queryClient.invalidateQueries({ queryKey: dashboardKey });
    void queryClient.invalidateQueries({ queryKey: ["stock-history"] });
    return latest;
  }

  const filePicker = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/*"
      multiple
      className="sr-only"
      aria-label="Pilih foto WhatsApp untuk dicocokkan"
      onChange={(event) => { void handleFilesSelected(event.currentTarget.files); }}
    />
  );

  const failedPhotos = importing ? [] : session?.failedPhotos ?? [];
  const failedPanel = failedPhotos.length > 0 && (
    <section role="alert" aria-label="Foto gagal diimpor" className="mt-3 rounded-[14px] border border-destructive/40 bg-card p-4 text-sm">
      <input
        ref={retryInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label="Pilih ulang foto gagal"
        onChange={(event) => { void handleFilesSelected(event.currentTarget.files, retryPhotoId.current); }}
      />
      <h2 className="font-semibold text-destructive">{failedPhotos.length} foto gagal diimpor</h2>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        Motif habis belum dapat dikoreksi. Simpan ulang foto sebagai JPG atau PNG (maks 20 MB), lalu pilih ulang.
      </p>
      <ul className="mt-2 grid max-h-60 gap-1 overflow-y-auto">
        {failedPhotos.map((photo) => (
          <li key={photo.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate">{photo.fileName}</span>
            <Button type="button" variant="outline" className="h-11 shrink-0 rounded-full text-xs"
              aria-label={`Pilih ulang ${photo.fileName}`} disabled={Boolean(session?.missingPending)}
              onClick={() => { retryPhotoId.current = photo.id; retryInputRef.current?.click(); }}>Pilih ulang</Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="secondary" className="mt-3 h-11 w-full rounded-full text-xs"
        disabled={Boolean(session?.missingPending)} onClick={() => { void confirmComplete(); }}>Daftar foto sudah lengkap tanpa foto ini</Button>
    </section>
  );
  const items = session?.items ?? [];
  const progress = summarizeReconcileProgress(items);
  const activeItem = activeItemId ? items.find((item) => item.id === activeItemId) : undefined;

  const detailOpen = Boolean(activeItem && !session?.missingPending);
  // Satu entri riwayat untuk seluruh detail foto: Back kembali ke antrean, juga
  // setelah otomatis pindah ke foto berikutnya.
  useOverlayBack(async () => {
    if (detailBusy) return false;
    setActiveItemId(undefined);
    return true;
  }, detailOpen);

  if (activeItem && detailOpen) {
    const activeIndex = items.findIndex((item) => item.id === activeItem.id);
    return (
      <ReconcileItemView
        key={activeItem.id}
        item={activeItem}
        index={activeIndex}
        total={items.length}
        products={sortedProducts}
        busy={detailBusy}
        setBusy={setDetailBusy}
        onBack={() => setActiveItemId(undefined)}
        onSaveItem={async (updater, guard) => {
          return updateItem(activeItem.id, updater, guard);
        }}
        onDoneAndNext={(nextSession) => {
          const nextId = nextPendingItemId(nextSession.items, activeItem.id);
          setActiveItemId(nextId);
        }}
        onSkipSizes={() => setActiveItemId(nextPendingItemId(items, activeItem.id))}
        onRefreshCatalog={refreshCatalog}
      />
    );
  }

  const visibleItems = items.filter((item) => {
    if (queueFilter === "pending") return item.status === "pending";
    if (queueFilter === "done") return item.status !== "pending";
    return true;
  });

  return (
    <AppLayout mainClassName="pt-[max(16px,env(safe-area-inset-top,0px))]" footer={null}>
      {filePicker}
      <header className="flex items-start gap-3">
        <CatalogBackButton label="Kembali ke stok" link={backLink} />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl leading-[31px] font-semibold tracking-[-0.025em]">Cocokkan Stok</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Pasangkan foto WhatsApp dengan katalog secara manual lalu cek atau koreksi stok.
          </p>
        </div>
      </header>

      {storageError && (
        <p role="alert" className="mt-3 rounded-[14px] border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive">
          {storageError}
        </p>
      )}

      {failedPanel}

      {loadingSession ? (
        <div className="mt-4"><CatalogState status={{ kind: "loading" }} /></div>
      ) : items.length === 0 ? (
        <section className="mt-4 rounded-motif border border-border/80 bg-card p-5 dark:border-border/50">
          <h2 className="text-base font-semibold text-foreground">Mulai sesi dari foto WhatsApp</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            Pilih foto yang sudah disimpan dari WhatsApp (mis. 20 foto). Foto hanya disimpan sementara di perangkat ini sebagai thumbnail ringan dan akan dihapus saat sesi selesai.
          </p>
          <p className="mt-2 rounded-search bg-secondary px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            Motif yang tidak muncul dapat ditandai habis setelah konfirmasi daftar lengkap per model.
          </p>
          <Button
            type="button"
            className="mt-4 h-12 w-full rounded-full text-sm font-semibold"
            disabled={Boolean(importing) || Boolean(session?.missingPending)}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus aria-hidden="true" className="size-4" />
            {importing ? `Menyiapkan foto ${importing.current}/${importing.total}…` : "Pilih foto dari WhatsApp"}
          </Button>
        </section>
      ) : (
        <>
          <InsetGroup className="mt-4 p-4">
            <div className="flex items-baseline justify-between gap-2 tabular-nums">
              <p className="text-sm font-semibold text-foreground">
                Progres: <span className="text-ready">{catalogNumber.format(progress.done)}</span> / {catalogNumber.format(progress.total)} selesai
              </p>
              <span className="text-xs text-muted-foreground">
                {progress.adjusted} dikoreksi · {progress.checked} dicek
              </span>
            </div>
            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-secondary" aria-hidden="true">
              <div
                className="h-full rounded-full bg-ready transition-[width] duration-200"
                style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
              />
            </div>
            {progress.uncertain > 0 && (
              <p role="alert" className="mt-2.5 flex items-center gap-1.5 text-xs font-medium text-keep">
                <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                {progress.uncertain} foto memiliki koreksi yang belum terkonfirmasi. Buka untuk coba lagi.
              </p>
            )}
          </InsetGroup>

          <p className="mt-2.5 px-1 text-xs leading-relaxed text-muted-foreground">
            Draft foto tersimpan lokal di perangkat ini. Motif yang tidak muncul baru ditandai habis setelah kamu konfirmasi daftar lengkap per model.
            Foto yang sudah dicocokkan disimpan sebagai bukti sampai sesi selesai.
          </p>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label="Filter antrean foto" className="flex gap-1.5 overflow-x-auto pb-1">
              {([
                { id: "all", label: `Semua (${progress.total})` },
                { id: "pending", label: `Belum (${progress.pending})` },
                { id: "done", label: `Selesai (${progress.done})` },
              ] as const).map(({ id, label }) => (
                <Button
                  key={id}
                  type="button"
                  variant="secondary"
                  aria-pressed={queueFilter === id}
                  className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-3.5 text-xs font-medium text-foreground dark:border-border/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  onClick={() => setQueueFilter(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              className="h-11 flex-1 rounded-full border border-border/80 bg-card text-xs font-semibold dark:border-border/50"
              disabled={Boolean(importing) || Boolean(session?.missingPending)}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus aria-hidden="true" className="size-4" />
              {importing ? `Menyiapkan ${importing.current}/${importing.total}…` : "Tambah foto"}
            </Button>
            <Button
              type="button"
              variant={progress.pending === 0 ? "default" : "outline"}
              className="h-11 flex-1 rounded-full text-xs font-semibold"
              disabled={Boolean(importing) || Boolean(session?.missingPending)}
              onClick={() => { void finishSession(); }}
            >
              <Trash2 aria-hidden="true" className="size-4" />
              Selesai &amp; hapus foto
            </Button>
          </div>

          {session && ((progress.pending === 0 && !session.failedPhotos?.length) || session.missingPending) && (
            <ReconcileMissingPanel session={session} products={sortedProducts} refresh={refreshCatalog} apply={applySavedSession} />
          )}
          {visibleItems.length === 0 ? (
            <div className="mt-4">
              <CatalogState status={{ kind: "empty", message: "Tidak ada foto pada filter ini." }} />
            </div>
          ) : (
            <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Antrean foto WhatsApp">
              {visibleItems.map((item) => {
                const index = items.findIndex((entry) => entry.id === item.id);
                return (
                  <li key={item.id} className="min-w-0">
                    <ReconcileThumbTile
                      item={item}
                      index={index}
                      onOpen={() => { if (!session?.missingPending) setActiveItemId(item.id); }}
                      onRemove={() => { void removeItem(item.id); }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </AppLayout>
  );
}

function uncheckedVariants(motif: Motif, item: ReconcileItem): Variant[] {
  const done = checkedSizes(item);
  return motif.variants.filter((variant) => !done.includes(variant.id));
}

function ReconcileThumbTile({
  item,
  index,
  onOpen,
  onRemove,
}: {
  item: ReconcileItem;
  index: number;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const url = useBlobUrl(item.photoBlob);
  const statusText = item.pendingRequest
    ? "Perlu retry"
    : item.status === "adjusted"
      ? "Dikoreksi"
      : item.status === "checked"
        ? "Dicek"
        : "Belum";
  const statusClass = item.pendingRequest
    ? "bg-keep text-white"
    : item.status === "adjusted"
      ? "bg-ready text-white"
      : item.status === "checked"
        ? "bg-primary text-primary-foreground"
        : "bg-black/65 text-white";

  return (
    <div className="relative overflow-hidden rounded-photo border border-border/80 bg-card dark:border-border/50">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Buka foto ${index + 1}: ${item.fileName} (${statusText})`}
        className="app-control block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        <div className="relative aspect-square w-full overflow-hidden bg-secondary">
          {url && (
            <img src={url} alt={`Foto antrean ${index + 1}`} className="size-full object-cover" loading="lazy" decoding="async" />
          )}
          <span className={cn("absolute top-1 left-1 rounded-full px-2 py-0.5 text-[10px] font-semibold", statusClass)}>
            {statusText}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[11px]">
          <span className="truncate font-medium text-foreground">#{index + 1}</span>
          {item.status !== "pending" && <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0 text-ready" />}
        </div>
      </button>
      {!item.pendingRequest && !isMatchEvidence(item) && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Hapus foto ${index + 1}`}
          className="absolute right-0.5 bottom-0.5 grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-destructive"
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function ReconcileItemView({
  item,
  index,
  total,
  products,
  busy,
  setBusy,
  onBack,
  onSaveItem,
  onDoneAndNext,
  onSkipSizes,
  onRefreshCatalog,
}: {
  item: ReconcileItem;
  index: number;
  total: number;
  products: readonly Product[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onBack: () => void;
  onSaveItem: (updater: (item: ReconcileItem) => ReconcileItem, guard: ReconcileItemGuard) => Promise<ReconcileSession | undefined>;
  onDoneAndNext: (nextSession: ReconcileSession) => void;
  onSkipSizes: () => void;
  onRefreshCatalog: () => Promise<Product[]>;
}) {
  const url = useBlobUrl(item.photoBlob);
  const [zoomed, setZoomed] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [motifSearch, setMotifSearch] = useState("");
  const [productId, setProductId] = useState<number | undefined>(item.pendingRequest?.productId ?? item.matchedProductId);
  const [motifId, setMotifId] = useState<number | undefined>(item.matchedMotifId);
  const [variantId, setVariantId] = useState<number | undefined>(
    item.pendingRequest?.variantId ?? (item.status === "pending" ? item.matchedVariantId : undefined));
  const [physicalText, setPhysicalText] = useState<string>(
    item.pendingRequest
      ? String(item.pendingRequest.nextPhysical)
      : item.notedPhysical !== undefined
        ? String(item.notedPhysical)
        : "",
  );
  const sending = useRef(false);
  const [baseline, setBaseline] = useState<Pick<Variant, "id" | "stock" | "size" | "reserved">>();
  const [draftRevision, setDraftRevision] = useState(item.revision);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string>();

  const pending = item.pendingRequest;
  const locked = busy || Boolean(pending);

  const filteredProducts = useMemo(() => {
    const q = modelSearch.trim().toLocaleLowerCase("id-ID");
    return q ? products.filter((product) => product.name.toLocaleLowerCase("id-ID").includes(q)) : products;
  }, [products, modelSearch]);

  const selectedProduct = products.find((product) => product.id === productId);
  const filteredMotifs = useMemo(() => {
    if (!selectedProduct) return [];
    const q = motifSearch.trim().toLocaleLowerCase("id-ID");
    return q
      ? selectedProduct.motifs.filter((motif) => motif.name.toLocaleLowerCase("id-ID").includes(q))
      : selectedProduct.motifs;
  }, [selectedProduct, motifSearch]);

  const selectedMotif = selectedProduct?.motifs.find((motif) => motif.id === motifId);
  const selectedVariant = selectedMotif?.variants.find((variant) => variant.id === variantId);
  const baselineChanged = Boolean(variantId && (!selectedVariant || !baseline ||
    baseline.id !== selectedVariant.id || baseline.stock !== selectedVariant.stock ||
    baseline.size !== selectedVariant.size || baseline.reserved !== selectedVariant.reserved));

  const parsedPhysical = inventoryInteger(physicalText);
  const validPhysical = selectedVariant !== undefined
    && parsedPhysical !== undefined
    && parsedPhysical >= selectedVariant.reserved
    && parsedPhysical <= maxStock;
  const hasChange = Boolean(baseline && parsedPhysical !== undefined && parsedPhysical !== baseline.stock);
  const itemChanged = Boolean(variantId && draftRevision !== item.revision);
  const needsReview = conflict || baselineChanged || itemChanged;

  const doneSizes = selectedMotif && item.matchedMotifId === selectedMotif.id ? checkedSizes(item) : [];
  const remainingSizes = selectedMotif && doneSizes.length ? uncheckedVariants(selectedMotif, item).length : 0;

  function selectProduct(nextId: number) {
    setProductId(nextId);
    setMotifId(undefined);
    setVariantId(undefined);
    setBaseline(undefined);
    setPhysicalText("");
    setMotifSearch("");
    setConflict(false);
    setError(undefined);
  }

  function selectMotif(nextMotifId: number) {
    const motif = selectedProduct?.motifs.find((entry) => entry.id === nextMotifId);
    setMotifId(nextMotifId);
    setConflict(false);
    setError(undefined);
    if (motif?.variants.length === 1) {
      setVariantId(motif.variants[0].id);
      setBaseline(motif.variants[0]);
      setDraftRevision(item.revision);
      setPhysicalText(String(motif.variants[0].stock));
    } else {
      setVariantId(undefined);
      setBaseline(undefined);
      setPhysicalText("");
    }
  }

  function selectVariant(nextVariantId: number) {
    const variant = selectedMotif?.variants.find((entry) => entry.id === nextVariantId);
    setVariantId(nextVariantId);
    setBaseline(variant);
    setDraftRevision(item.revision);
    setPhysicalText(variant ? String(variant.stock) : "");
    setConflict(false);
    setError(undefined);
  }

  // Ukuran lain dari motif yang sama dicek di layar ini juga sebelum pindah foto.
  function continueAfter(saved: ReconcileSession, latest: readonly Product[]) {
    const current = saved.items.find((entry) => entry.id === item.id);
    const motif = latest.find((entry) => entry.id === current?.matchedProductId)
      ?.motifs.find((entry) => entry.id === current?.matchedMotifId);
    const next = current && motif && uncheckedVariants(motif, current)[0];
    if (!next) { onDoneAndNext(saved); return; }
    setVariantId(next.id);
    setBaseline(next);
    setDraftRevision(current.revision);
    setPhysicalText(String(next.stock));
    setConflict(false);
  }

  async function executeRequest(req: ReconcilePendingRequest, retry: boolean) {
    setError(undefined);
    setConflict(false);
    let movementId: number | undefined;
    if (retry) {
      // Never replay into another DB instance. For drafts from old releases
      // without identity, resolve by key/fence instead of re-sending a write.
      const { db_instance_id } = await fetchDbInstanceId();
      if (!db_instance_id) throw new Error("Identitas database belum tersedia. Coba lagi.");
      if (req.dbInstanceId && req.dbInstanceId !== db_instance_id) {
        const ok = await confirmAction("Database sudah diganti, jadi koreksi ini tidak dapat dilanjutkan. Lepas koreksi lama lalu cek ulang dengan stok sekarang?", { title: "Lepas koreksi lama?", confirmLabel: "Lepas & cek ulang", cancelLabel: "Kembali" });
        if (!ok) return;
        await retireForeignRequest(`stock:${req.productId}`, req.key, db_instance_id);
        await onSaveItem((current) => ({ ...current, pendingRequest: undefined }), { pendingKey: req.key });
        setConflict(true);
        throw new Error("Koreksi lama dilepas. Muat ulang stok dan periksa jumlah fisik lagi.");
      }
      if (!req.dbInstanceId) {
        const ok = await confirmAction("Koreksi dari versi lama akan diperiksa. Jika belum tercatat, permintaan lama dibatalkan agar tidak terlambat masuk.", { title: "Periksa koreksi lama?", confirmLabel: "Periksa", cancelLabel: "Kembali" });
        if (!ok) return;
        const result = await reconcileOperation(`stock:${req.productId}`, req.key, db_instance_id);
        if (result.status === "aborted") {
          await onSaveItem((current) => ({ ...current, pendingRequest: undefined }), { pendingKey: req.key });
          setConflict(true);
          setError("Permintaan lama dibatalkan. Muat ulang dan periksa stok.");
          return;
        }
        if (result.status !== "committed") throw new Error("Koreksi lama belum dapat dipastikan.");
      }
    }
    if (!retry || req.dbInstanceId) {
      try {
        const result = await apiRequest<StockResult>(`/api/products/${req.productId}/stock`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": req.key },
          body: req.body,
        });
        movementId = result.receipts?.[0]?.movement_id;
      } catch (caught) {
        if (isUncertainMutationError(caught)) {
          throw new Error("Hasil koreksi stok belum terkonfirmasi. Ketuk Coba lagi untuk memeriksa permintaan yang sama.", { cause: caught });
        }
        // A retry may have committed before a later 404/409; keep the
        // idempotency key until the server returns a terminal outcome.
        if (retry) {
          const outcome = await reconcileOperation(`stock:${req.productId}`, req.key, req.dbInstanceId);
          if (outcome.status === "committed") {
            // Continue to mark the item adjusted without another write.
          } else if (outcome.status === "aborted") {
            await onSaveItem((current) => ({ ...current, pendingRequest: undefined }), { pendingKey: req.key });
            setConflict(true);
            throw new Error("Koreksi belum tercatat dan permintaan lama dibatalkan. Muat ulang stok.", { cause: caught });
          } else throw new Error("Koreksi belum dapat dipastikan. Pertahankan antrean.", { cause: caught });
        } else {
          await onSaveItem((current) => ({ ...current, pendingRequest: undefined }), { pendingKey: req.key });
          if (isInventoryConflict(caught)) setConflict(true);
          throw caught;
        }
      }
    }
    // Storage failure after HTTP success MUST not erase the pending request or
    // be confused with a failed business mutation. Retrying uses the same key.
    const saved = await onSaveItem((current) => ({
      ...current, status: "adjusted", matchedProductId: req.productId,
      matchedMotifId: current.matchedMotifId, matchedVariantId: req.variantId,
      checkedVariantIds: withCheckedSize(current, current.matchedMotifId, req.variantId),
      notedPhysical: req.nextPhysical, serverMovementId: movementId,
      pendingRequest: undefined, updatedAt: Date.now(),
    }), { pendingKey: req.key });
    try {
      const latest = await onRefreshCatalog();
      if (saved) continueAfter(saved, latest);
    } catch {
      setConflict(true);
      throw new Error("Koreksi sudah tersimpan, tetapi stok terbaru gagal dimuat. Muat ulang sebelum lanjut.");
    }
  }

  async function handleConfirmAdjustment() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (pending) {
        await executeRequest(pending, true);
        return;
      }
      if (!selectedProduct || !selectedMotif || !selectedVariant || !baseline || needsReview ||
          !validPhysical || !hasChange || parsedPhysical === undefined) return;
      // Reuse the instance identity already loaded by the recovery banner.
      const db_instance_id = getCurrentDbInstanceId() || (await fetchDbInstanceId()).db_instance_id;
      if (!db_instance_id) throw new Error("Identitas database belum tersedia. Coba lagi.");
      setCurrentDbInstanceId(db_instance_id);
      const payload = buildReconcileStockRequest(baseline, parsedPhysical);
      const req: ReconcilePendingRequest = {
        productId: selectedProduct.id, variantId: baseline.id,
        expectedPhysical: baseline.stock, expectedSize: baseline.size,
        nextPhysical: parsedPhysical, body: JSON.stringify(payload),
        key: generateRequestKey(), dbInstanceId: db_instance_id,
      };
      await onSaveItem((current) => ({
        ...current, status: "pending", matchedProductId: selectedProduct.id,
        matchedMotifId: selectedMotif.id, matchedVariantId: baseline.id,
        checkedVariantIds: current.matchedMotifId === selectedMotif.id ? checkedSizes(current) : [],
        notedPhysical: parsedPhysical, pendingRequest: req, updatedAt: Date.now(),
      }), { revision: draftRevision });
      await executeRequest(req, false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Koreksi stok gagal diproses.");
    } finally { sending.current = false; setBusy(false); }
  }

  async function handleConfirmChecked() {
    if (sending.current || !selectedProduct || !selectedMotif || !selectedVariant || !baseline ||
        pending || needsReview || !validPhysical || hasChange) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await onSaveItem((current) => ({
        ...current, status: "checked", matchedProductId: selectedProduct.id,
        matchedMotifId: selectedMotif.id, matchedVariantId: selectedVariant.id,
        checkedVariantIds: withCheckedSize(current, selectedMotif.id, selectedVariant.id),
        notedPhysical: selectedVariant.stock, pendingRequest: undefined, updatedAt: Date.now(),
      }), { revision: draftRevision });
      if (saved) continueAfter(saved, products);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Status sudah dicek gagal disimpan.");
    } finally { sending.current = false; setBusy(false); }
  }

  async function handleReloadStock() {
    setBusy(true);
    setError(undefined);
    try {
      const freshProducts = await onRefreshCatalog();
      const latestVariant = freshProducts
        .find((p) => p.id === productId)
        ?.motifs.find((m) => m.id === motifId)
        ?.variants.find((v) => v.id === variantId);
      if (!latestVariant) {
        setVariantId(undefined); setBaseline(undefined); setPhysicalText("");
        throw new Error("Ukuran sudah tidak tersedia. Pilih ulang motif.");
      }
      setBaseline(latestVariant);
      setDraftRevision(item.revision);
      setPhysicalText(String(latestVariant.stock));
      setConflict(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Stok terbaru gagal dimuat. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppLayout mainClassName="pt-[max(16px,env(safe-area-inset-top,0px))]" footer={null}>
      <header className="flex items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label="Kembali ke antrean foto"
          disabled={busy}
          className="size-11 shrink-0 rounded-full border border-border/80 bg-card dark:border-border/50"
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" className="size-4.5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold tracking-[-0.02em]">Foto #{index + 1} dari {total}</h1>
          <p className="truncate text-xs text-muted-foreground">{item.fileName}</p>
        </div>
      </header>

      <div className="mt-3 overflow-hidden rounded-motif border border-border/80 bg-card dark:border-border/50">
        <button
          type="button"
          onClick={() => setZoomed((z) => !z)}
          className="block w-full bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={zoomed ? "Perkecil foto WhatsApp" : "Perbesar foto WhatsApp"}
        >
          {url && (
            <img
              src={url}
              alt={`Foto WhatsApp ${index + 1}`}
              className={cn("mx-auto w-full object-contain", zoomed ? "max-h-[75dvh]" : "max-h-[260px]")}
            />
          )}
        </button>
        <p className="px-3 py-1.5 text-center text-[11px] text-muted-foreground">
          Ketuk foto untuk {zoomed ? "memperkecil" : "memperbesar"}
        </p>
      </div>

      {pending && (
        <div role="alert" className="mt-3 rounded-[14px] border border-keep/50 bg-card px-4 py-3 text-sm text-keep">
          <p className="font-semibold">Koreksi belum terkonfirmasi</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Permintaan ukuran {pending.expectedSize} ({pending.expectedPhysical} → {pending.nextPhysical} pcs) menunggu kepastian server. Ketuk <strong>Coba lagi</strong> di bawah untuk memeriksa dengan kunci yang sama.
          </p>
        </div>
      )}

      <section className="mt-4 space-y-3" aria-label="Pilih pasangan katalog">
        <div>
          <label htmlFor="reconcile-model-select" className="text-sm font-semibold text-foreground">1. Pilih model</label>
          <CatalogSearch
            label="Cari model"
            search={{ value: modelSearch, onChange: setModelSearch, disabled: locked }}
            className="mt-1.5"
          />
          <select
            id="reconcile-model-select"
            className="mt-2 h-11 w-full rounded-search border border-border/70 bg-secondary px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            value={productId ?? ""}
            disabled={locked}
            onChange={(event) => {
              const value = Number(event.currentTarget.value);
              if (value > 0) selectProduct(value);
            }}
          >
            <option value="">Pilih model (A–Z)…</option>
            {filteredProducts.map((product) => (
              <option key={product.id} value={product.id}>{product.name}</option>
            ))}
          </select>
        </div>

        {selectedProduct && (
          <div>
            <p className="text-sm font-semibold text-foreground">2. Pilih motif</p>
            {selectedProduct.motifs.length > 6 && (
              <CatalogSearch
                label="Cari motif"
                search={{ value: motifSearch, onChange: setMotifSearch, disabled: locked }}
                className="mt-1.5"
              />
            )}
            <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Pilihan motif katalog">
              {filteredMotifs.map((motif) => {
                const motifReady = motif.variants.reduce((sum, v) => sum + v.available, 0);
                const active = motif.id === motifId;
                const photoSrc = (motif.thumbnail_url || motif.image_url || "").trim();
                return (
                  <li key={motif.id} className="min-w-0">
                    <button
                      type="button"
                      disabled={locked}
                      aria-pressed={active}
                      onClick={() => selectMotif(motif.id)}
                      className={cn(
                        "app-control block w-full overflow-hidden rounded-photo border bg-card p-1 text-left focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50",
                        active ? "border-primary ring-2 ring-primary/30" : "border-border/80 dark:border-border/50",
                      )}
                    >
                      <CatalogPhoto
                        photo={photoSrc ? { src: photoSrc, alt: motif.name } : undefined}
                        placeholder="Foto"
                        className="aspect-square rounded-[7px]"
                      />
                      <p className="mt-1 truncate text-[11px] font-medium text-foreground">{motif.name}</p>
                      <p className={cn("text-[11px] font-semibold tabular-nums", motifReady === 0 ? "text-destructive" : "text-ready")}>
                        {catalogNumber.format(motifReady)} ready
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {selectedMotif && (
          <div className="rounded-motif border border-border/80 bg-card p-3.5 dark:border-border/50">
            <p className="text-sm font-semibold text-foreground">3. Pilih ukuran &amp; periksa stok saat ini</p>
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Pilih ukuran">
              {selectedMotif.variants.map((variant) => {
                const active = selectedVariant?.id === variant.id;
                const done = doneSizes.includes(variant.id);
                return (
                  <Button
                    key={variant.id}
                    type="button"
                    variant={active ? "default" : "secondary"}
                    aria-pressed={active}
                    disabled={locked}
                    className="h-11 rounded-full px-3.5 text-xs font-semibold"
                    onClick={() => selectVariant(variant.id)}
                  >
                    {variant.size} · {variant.available} ready
                    {done && <CheckCircle2 aria-label="sudah dicek" className="size-3.5" />}
                  </Button>
                );
              })}
            </div>
            {remainingSizes > 0 && (
              <p role="status" className="mt-2 text-xs text-muted-foreground">
                {doneSizes.length} ukuran sudah dicek, {remainingSizes} belum.
              </p>
            )}

            {selectedVariant && (
              <div className="mt-3 border-t border-border/70 pt-3">
                <dl className="grid grid-cols-3 divide-x divide-border/70 text-center tabular-nums">
                  <div className="px-1">
                    <dt className="text-[11px] text-muted-foreground">Fisik</dt>
                    <dd className="mt-0.5"><QuantityValue value={catalogNumber.format(selectedVariant.stock)} scale="size" tone="foreground" unit="" /></dd>
                  </div>
                  <div className="px-1">
                    <dt className="text-[11px] text-muted-foreground">Keep</dt>
                    <dd className="mt-0.5"><QuantityValue value={catalogNumber.format(selectedVariant.reserved)} scale="size" tone={selectedVariant.reserved > 0 ? "keep" : "foreground"} unit="" /></dd>
                  </div>
                  <div className="px-1">
                    <dt className="text-[11px] text-muted-foreground">Ready</dt>
                    <dd className="mt-0.5"><QuantityValue value={catalogNumber.format(selectedVariant.available)} scale="size" tone={selectedVariant.available > 0 ? "ready" : "destructive"} unit="" /></dd>
                  </div>
                </dl>

                <div className="mt-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground">Jumlah fisik yang benar</p>
                    {selectedVariant.reserved > 0 && (
                      <p className="text-xs text-keep">Minimal {selectedVariant.reserved} pcs (sedang di-Keep).</p>
                    )}
                  </div>
                  <StockQuantity
                    label={`jumlah fisik ${selectedVariant.size}`}
                    min={selectedVariant.reserved}
                    max={maxStock}
                    value={physicalText}
                    disabled={locked || needsReview}
                    onChange={(value) => {
                      setPhysicalText(value);
                      setError(undefined);
                      setConflict(false);
                    }}
                  />
                </div>

                {!validPhysical && (
                  <p role="alert" className="mt-2 text-xs text-destructive">
                    {parsedPhysical !== undefined && parsedPhysical < selectedVariant.reserved
                      ? `Jumlah fisik minimal sebesar Keep (${selectedVariant.reserved} pcs).`
                      : "Masukkan bilangan bulat nonnegatif yang valid."}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {(baselineChanged || itemChanged) && !pending && <p role="alert" className="mt-3 text-sm text-keep">Stok, Keep, atau status foto berubah. Muat ulang dan periksa jumlah fisik lagi sebelum menyimpan.</p>}
      {error && (
        <p role="alert" className="mt-3 rounded-[14px] border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="mt-4 grid gap-2 pb-4">
        {pending ? (
          <Button
            type="button"
            className="h-12 w-full rounded-full text-sm font-semibold"
            disabled={busy}
            onClick={() => { void handleConfirmAdjustment(); }}
          >
            {busy ? "Memeriksa…" : "Coba lagi"}
          </Button>
        ) : needsReview ? (
          <Button
            type="button"
            className="h-12 w-full rounded-full text-sm font-semibold"
            disabled={busy}
            onClick={() => { void handleReloadStock(); }}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            Muat ulang stok
          </Button>
        ) : selectedVariant && hasChange ? (
          <Button
            type="button"
            className="h-12 w-full rounded-full text-sm font-semibold"
            disabled={busy || !validPhysical}
            onClick={() => { void handleConfirmAdjustment(); }}
          >
            {busy
              ? "Menyimpan koreksi…"
              : `Konfirmasi koreksi (${baseline?.stock} → ${parsedPhysical} pcs)`}
          </Button>
        ) : selectedVariant ? (
          <Button
            type="button"
            className="h-12 w-full rounded-full text-sm font-semibold"
            disabled={busy || !validPhysical}
            onClick={() => { void handleConfirmChecked(); }}
          >
            <Check aria-hidden="true" className="size-4" />
            Konfirmasi sudah dicek (tanpa perubahan)
          </Button>
        ) : null}

        {!pending && item.status !== "pending" && remainingSizes > 0 && (
          <Button
            type="button"
            variant="secondary"
            className="h-11 w-full rounded-full text-sm font-medium"
            disabled={busy}
            onClick={onSkipSizes}
          >
            Lewati ukuran lain
          </Button>
        )}

        <Button
          type="button"
          variant="secondary"
          className="h-11 w-full rounded-full text-sm font-medium"
          disabled={busy}
          onClick={onBack}
        >
          Kembali ke antrean
        </Button>
      </div>
    </AppLayout>
  );
}
