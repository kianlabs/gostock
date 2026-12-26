import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, ImagePlus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { dashboardKey } from "@/api/dashboard";
import { apiRequest, generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";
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
  buildReconcileStockRequest,
  clearReconcileSession,
  createReconcileItems,
  loadReconcileSession,
  nextPendingItemId,
  saveReconcileSession,
  stampReconcileSession,
  summarizeReconcileProgress,
  type ReconcileItem,
  type ReconcilePendingRequest,
  type ReconcileSession,
} from "@/lib/reconcile-store";
import { cn } from "@/lib/utils";
import type { Product } from "@/types/product";
import { inventoryInteger } from "./motif-draft";
import { maxStock, type StockResult } from "./stock-api";
import { StockQuantity } from "./stock-controls";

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
  const sortedProducts = useMemo(() => sortProductsAZ(products), [products]);

  const [session, setSession] = useState<ReconcileSession>();
  const [loadingSession, setLoadingSession] = useState(true);
  const [storageError, setStorageError] = useState<string>();
  const [importing, setImporting] = useState<{ current: number; total: number }>();
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [activeItemId, setActiveItemId] = useState<string>();

  useEffect(() => {
    let active = true;
    loadReconcileSession()
      .then((loaded) => {
        if (!active) return;
        setSession(loaded);
        setLoadingSession(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setStorageError(error instanceof Error ? error.message : "Gagal memuat draft foto.");
        setLoadingSession(false);
      });
    return () => { active = false; };
  }, []);

  async function persistSession(next: ReconcileSession) {
    await saveReconcileSession(next);
    setSession(next);
    setStorageError(undefined);
  }

  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((file) => file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name));
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (!files.length) {
      setStorageError("Pilih berkas foto (JPG, PNG, WebP, atau HEIC).");
      return;
    }
    setStorageError(undefined);
    setImporting({ current: 0, total: files.length });
    try {
      const added = await createReconcileItems(files, (current, total) => setImporting({ current, total }));
      const now = Date.now();
      const next: ReconcileSession = session
        ? { ...session, updatedAt: now, items: [...session.items, ...added] }
        : { id: `session-${now}`, createdAt: now, updatedAt: now, items: added };
      await persistSession(next);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Gagal menyiapkan foto antrean.");
    } finally {
      setImporting(undefined);
    }
  }

  async function updateItem(itemId: string, updater: (item: ReconcileItem) => ReconcileItem) {
    if (!session) return;
    const next: ReconcileSession = {
      ...session,
      updatedAt: Date.now(),
      items: session.items.map((item) => (item.id === itemId ? updater(item) : item)),
    };
    await persistSession(next);
    return next;
  }

  async function removeItem(itemId: string) {
    if (!session) return;
    const item = session.items.find((entry) => entry.id === itemId);
    if (item?.pendingRequest) return;
    const ok = await confirmAction(
      "Foto ini hanya dihapus dari antrean lokal, tidak mengubah stok atau katalog.",
      {
        title: "Hapus foto dari antrean?",
        confirmLabel: "Hapus",
        cancelLabel: "Batal",
      },
    );
    if (!ok) return;
    const nextItems = session.items.filter((entry) => entry.id !== itemId);
    if (!nextItems.length) {
      await clearReconcileSession();
      setSession(undefined);
      setActiveItemId(undefined);
      return;
    }
    const next = stampReconcileSession(session, nextItems);
    await persistSession(next);
    if (activeItemId === itemId) setActiveItemId(undefined);
  }

  async function finishSession() {
    if (!session) return;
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
      await clearReconcileSession();
      setSession(undefined);
      setActiveItemId(undefined);
      onFinished(`Cocokkan stok selesai: ${progress.adjusted} dikoreksi, ${progress.checked} sudah dicek.`);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Draft foto belum bisa dihapus.");
    }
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

  const items = session?.items ?? [];
  const progress = summarizeReconcileProgress(items);
  const activeItem = activeItemId ? items.find((item) => item.id === activeItemId) : undefined;

  if (activeItem) {
    const activeIndex = items.findIndex((item) => item.id === activeItem.id);
    return (
      <ReconcileItemView
        key={activeItem.id}
        item={activeItem}
        index={activeIndex}
        total={items.length}
        products={sortedProducts}
        onBack={() => setActiveItemId(undefined)}
        onSaveItem={async (updater) => {
          return updateItem(activeItem.id, updater);
        }}
        onDoneAndNext={(nextSession) => {
          const nextId = nextPendingItemId(nextSession.items, activeItem.id);
          setActiveItemId(nextId);
        }}
        onRefreshCatalog={async () => {
          await queryClient.invalidateQueries({ queryKey: productsQueryKey });
          await queryClient.refetchQueries({ queryKey: productsQueryKey });
          await queryClient.invalidateQueries({ queryKey: dashboardKey });
          await queryClient.invalidateQueries({ queryKey: ["stock-history"] });
          return queryClient.getQueryData<Product[]>(productsQueryKey) ?? [];
        }}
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

      {loadingSession ? (
        <div className="mt-4"><CatalogState status={{ kind: "loading" }} /></div>
      ) : items.length === 0 ? (
        <section className="mt-4 rounded-motif border border-border/80 bg-card p-5 dark:border-border/50">
          <h2 className="text-base font-semibold text-foreground">Mulai sesi dari foto WhatsApp</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            Pilih foto yang sudah disimpan dari WhatsApp (mis. 20 foto). Foto hanya disimpan sementara di perangkat ini sebagai thumbnail ringan dan akan dihapus saat sesi selesai.
          </p>
          <p className="mt-2 rounded-search bg-secondary px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            Motif yang tidak muncul di foto WhatsApp tidak otomatis dianggap habis.
          </p>
          <Button
            type="button"
            className="mt-4 h-12 w-full rounded-full text-sm font-semibold"
            disabled={Boolean(importing)}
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
            Draft foto tersimpan lokal di perangkat ini. Motif yang tidak ada di foto WA tidak otomatis dianggap habis.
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
              disabled={Boolean(importing)}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus aria-hidden="true" className="size-4" />
              {importing ? `Menyiapkan ${importing.current}/${importing.total}…` : "Tambah foto"}
            </Button>
            <Button
              type="button"
              variant={progress.pending === 0 ? "default" : "outline"}
              className="h-11 flex-1 rounded-full text-xs font-semibold"
              disabled={Boolean(importing)}
              onClick={() => { void finishSession(); }}
            >
              <Trash2 aria-hidden="true" className="size-4" />
              Selesai &amp; hapus foto
            </Button>
          </div>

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
                      onOpen={() => setActiveItemId(item.id)}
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
      {!item.pendingRequest && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Hapus foto ${index + 1}`}
          className="absolute right-0.5 bottom-0.5 grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-destructive"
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
  onBack,
  onSaveItem,
  onDoneAndNext,
  onRefreshCatalog,
}: {
  item: ReconcileItem;
  index: number;
  total: number;
  products: readonly Product[];
  onBack: () => void;
  onSaveItem: (updater: (item: ReconcileItem) => ReconcileItem) => Promise<ReconcileSession | undefined>;
  onDoneAndNext: (nextSession: ReconcileSession) => void;
  onRefreshCatalog: () => Promise<Product[]>;
}) {
  const url = useBlobUrl(item.photoBlob);
  const [zoomed, setZoomed] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [motifSearch, setMotifSearch] = useState("");
  const [productId, setProductId] = useState<number | undefined>(item.pendingRequest?.productId ?? item.matchedProductId);
  const [motifId, setMotifId] = useState<number | undefined>(item.matchedMotifId);
  const [variantId, setVariantId] = useState<number | undefined>(item.pendingRequest?.variantId ?? item.matchedVariantId);
  const [physicalText, setPhysicalText] = useState<string>(
    item.pendingRequest
      ? String(item.pendingRequest.nextPhysical)
      : item.notedPhysical !== undefined
        ? String(item.notedPhysical)
        : "",
  );
  const [busy, setBusy] = useState(false);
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
  const selectedVariant = selectedMotif?.variants.find((variant) => variant.id === variantId)
    ?? (selectedMotif?.variants.length === 1 ? selectedMotif.variants[0] : undefined);

  const parsedPhysical = inventoryInteger(physicalText);
  const validPhysical = selectedVariant !== undefined
    && parsedPhysical !== undefined
    && parsedPhysical >= selectedVariant.reserved
    && parsedPhysical <= maxStock;
  const hasChange = Boolean(selectedVariant && parsedPhysical !== undefined && parsedPhysical !== selectedVariant.stock);

  function selectProduct(nextId: number) {
    setProductId(nextId);
    setMotifId(undefined);
    setVariantId(undefined);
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
      setPhysicalText(String(motif.variants[0].stock));
    } else {
      setVariantId(undefined);
      setPhysicalText("");
    }
  }

  function selectVariant(nextVariantId: number) {
    const variant = selectedMotif?.variants.find((entry) => entry.id === nextVariantId);
    setVariantId(nextVariantId);
    setPhysicalText(variant ? String(variant.stock) : "");
    setConflict(false);
    setError(undefined);
  }

  async function executeRequest(req: ReconcilePendingRequest) {
    setBusy(true);
    setError(undefined);
    setConflict(false);
    try {
      const result = await apiRequest<StockResult>(`/api/products/${req.productId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": req.key },
        body: req.body,
      });
      const movementId = result.receipts?.[0]?.movement_id;
      const saved = await onSaveItem((current) => ({
        ...current,
        status: "adjusted",
        matchedProductId: req.productId,
        matchedMotifId: motifId ?? current.matchedMotifId,
        matchedVariantId: req.variantId,
        notedPhysical: req.nextPhysical,
        serverMovementId: movementId,
        pendingRequest: undefined,
        updatedAt: Date.now(),
      }));
      await onRefreshCatalog();
      if (saved) onDoneAndNext(saved);
    } catch (caught) {
      if (isUncertainMutationError(caught)) {
        setError("Hasil koreksi stok belum terkonfirmasi. Ketuk Coba lagi untuk memeriksa permintaan yang sama.");
      } else if (isInventoryConflict(caught)) {
        await onSaveItem((current) => ({ ...current, pendingRequest: undefined, updatedAt: Date.now() }));
        await onRefreshCatalog();
        setConflict(true);
        setError(caught instanceof Error ? caught.message : "Stok atau Keep sudah berubah di perangkat lain. Muat ulang stok terbaru.");
      } else {
        await onSaveItem((current) => ({ ...current, pendingRequest: undefined, updatedAt: Date.now() }));
        setError(caught instanceof Error ? caught.message : "Koreksi stok gagal disimpan.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmAdjustment() {
    if (pending) {
      await executeRequest(pending);
      return;
    }
    if (!selectedProduct || !selectedMotif || !selectedVariant || !validPhysical || parsedPhysical === undefined) return;
    const payload = buildReconcileStockRequest(selectedVariant, parsedPhysical);
    const req: ReconcilePendingRequest = {
      productId: selectedProduct.id,
      variantId: selectedVariant.id,
      expectedPhysical: selectedVariant.stock,
      expectedSize: selectedVariant.size,
      nextPhysical: parsedPhysical,
      body: JSON.stringify(payload),
      key: generateRequestKey(),
    };
    try {
      // Simpan payload & idempotency key ke IndexedDB SEBELUM mengirim request
      // agar retry setelah reload/koneksi putus memakai permintaan yang sama persis.
      await onSaveItem((current) => ({
        ...current,
        matchedProductId: selectedProduct.id,
        matchedMotifId: selectedMotif.id,
        matchedVariantId: selectedVariant.id,
        notedPhysical: parsedPhysical,
        pendingRequest: req,
        updatedAt: Date.now(),
      }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Gagal menyimpan permintaan koreksi di perangkat.");
      return;
    }
    await executeRequest(req);
  }

  async function handleConfirmChecked() {
    if (!selectedProduct || !selectedMotif || !selectedVariant || pending) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await onSaveItem((current) => ({
        ...current,
        status: "checked",
        matchedProductId: selectedProduct.id,
        matchedMotifId: selectedMotif.id,
        matchedVariantId: selectedVariant.id,
        notedPhysical: selectedVariant.stock,
        pendingRequest: undefined,
        updatedAt: Date.now(),
      }));
      if (saved) onDoneAndNext(saved);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Status sudah dicek gagal disimpan.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReloadStock() {
    setBusy(true);
    setError(undefined);
    try {
      const freshProducts = await onRefreshCatalog();
      setConflict(false);
      const latestVariant = freshProducts
        .find((p) => p.id === productId)
        ?.motifs.find((m) => m.id === motifId)
        ?.variants.find((v) => v.id === variantId);
      if (latestVariant) setPhysicalText(String(latestVariant.stock));
    } catch {
      setError("Stok terbaru gagal dimuat. Coba lagi.");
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
                  </Button>
                );
              })}
            </div>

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
                    disabled={locked}
                    onChange={(value) => {
                      setPhysicalText(value);
                      setError(undefined);
                      setConflict(false);
                    }}
                  />
                </div>

                {!validPhysical && physicalText !== "" && (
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
        ) : conflict ? (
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
              : `Konfirmasi koreksi (${selectedVariant.stock} → ${parsedPhysical} pcs)`}
          </Button>
        ) : selectedVariant ? (
          <Button
            type="button"
            className="h-12 w-full rounded-full text-sm font-semibold"
            disabled={busy}
            onClick={() => { void handleConfirmChecked(); }}
          >
            <Check aria-hidden="true" className="size-4" />
            Konfirmasi sudah dicek (tanpa perubahan)
          </Button>
        ) : null}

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
