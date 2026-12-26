import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Download, RotateCcw, Share2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogPhoto } from "@/components/catalog/catalog-photo";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue } from "@/components/layout/inset-ui";
import { Feedback, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  candidateSnapshotKey, chunkShareBatches, extractFreshCatalog, MAX_SHARE_PHOTOS, prepareShareFiles,
  reconcileSelectedWithCatalog, selectAllReadyIds, shareCandidates, shareCaption, sharePlan,
  toggleModelSelection, type ShareCandidate,
} from "@/lib/whatsapp-share";

type BatchState = "pending" | "sheet_closed" | "cancelled" | "failed";

export function WhatsAppShareScreen() {
  const catalog = useQuery({
    queryKey: productsQueryKey,
    queryFn: ({ signal }) => fetchProducts(signal),
    refetchOnMount: "always",
  });
  const [search, setSearch] = useState("");
  const [openedModels, setOpenedModels] = useState<Record<number, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [activeBatchIndex, setActiveBatchIndex] = useState(0);
  const [batchStates, setBatchStates] = useState<Record<number, BatchState>>({});
  const [captionDraft, setCaptionDraft] = useState<{ key: string; text: string }>();
  const [prepared, setPrepared] = useState<{ batchIndex: number; key: string; files: File[] }>();
  const [preparing, setPreparing] = useState(false);
  const [failedPrepareTarget, setFailedPrepareTarget] = useState<number>();
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState<string>();
  const prepareAbort = useRef<AbortController>(undefined);
  const sharePanelRef = useRef<HTMLElement>(null);

  const candidates = useMemo(() => shareCandidates(catalog.data ?? []), [catalog.data]);
  const query = search.trim().toLowerCase();
  const visible = query
    ? candidates.filter((item) => `${item.productName} ${item.motifName}`.toLowerCase().includes(query))
    : candidates;
  const modelGroups = useMemo(() => {
    const map = new Map<number, { productId: number; productName: string; cover: string; ready: number; items: ShareCandidate[] }>();
    for (const item of visible) {
      const existing = map.get(item.productId);
      if (existing) {
        existing.items.push(item);
        existing.ready += item.ready;
      } else {
        map.set(item.productId, {
          productId: item.productId,
          productName: item.productName,
          cover: item.thumbnailUrl ?? item.photoUrl,
          ready: item.ready,
          items: [item],
        });
      }
    }
    return [...map.values()];
  }, [visible]);

  const selected = useMemo(
    () => candidates.filter((item) => selectedIds.has(item.motifId)),
    [candidates, selectedIds],
  );
  const batches = useMemo(() => chunkShareBatches(selected, MAX_SHARE_PHOTOS), [selected]);
  const safeBatchIndex = batches.length === 0 ? 0 : Math.min(activeBatchIndex, batches.length - 1);
  const activeBatch = batches[safeBatchIndex];

  // Ikat foto dan caption yang diubah ke snapshot katalog lengkap (foto, ready,
  // ukuran, dan harga) agar refetch yang mengubah stok/harga langsung
  // membatalkan payload dan caption lama tanpa mengirim stale diam-diam (NEW13).
  const selectionKey = selected.map((item) =>
    `${item.motifId}:${item.productName}:${item.motifName}:${item.photoUrl}:${item.ready}:${candidateSnapshotKey(item)}`,
  ).join("|");
  const captionOverride = captionDraft?.key === selectionKey ? captionDraft.text : undefined;
  const staleCaption = !!captionDraft && captionDraft.key !== selectionKey && selected.length > 0;
  const caption = captionOverride ?? shareCaption(selected);

  const files = activeBatch && prepared?.batchIndex === safeBatchIndex && prepared?.key === activeBatch.key
    ? prepared.files
    : undefined;
  const stalePrepared = !!prepared && !!activeBatch && prepared.batchIndex === safeBatchIndex && prepared.key !== activeBatch.key;
  const plan = files ? sharePlan(navigator, files, "") : undefined;
  const secure = window.isSecureContext;
  const allReadySelected = candidates.length > 0 && candidates.every((item) => selectedIds.has(item.motifId));
  const openedBatchCount = batches.filter((b) => batchStates[b.index] === "sheet_closed").length;
  const activeBatchState: BatchState = activeBatch ? (batchStates[activeBatch.index] ?? "pending") : "pending";
  const hasNextBatch = !!activeBatch && safeBatchIndex + 1 < batches.length;

  function resetQueueState() {
    prepareAbort.current?.abort();
    setPrepared(undefined);
    setFailedPrepareTarget(undefined);
    setActiveBatchIndex(0);
    setBatchStates({});
    setCaptionDraft(undefined);
    setError(undefined);
    setNotice(undefined);
  }

  function toggle(item: ShareCandidate) {
    resetQueueState();
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(item.motifId)) next.delete(item.motifId);
      else next.add(item.motifId);
      return next;
    });
  }

  function toggleAllReady() {
    resetQueueState();
    if (allReadySelected) {
      setSelectedIds(new Set());
      return;
    }
    const next = selectAllReadyIds(candidates);
    setSelectedIds(next);
    if (next.size > 0) {
      const totalBatches = Math.ceil(next.size / MAX_SHARE_PHOTOS);
      setNotice(`${next.size} motif ready berfoto dipilih (${totalBatches} batch maks ${MAX_SHARE_PHOTOS} foto).`);
    }
  }

  function toggleModel(modelItems: readonly ShareCandidate[]) {
    resetQueueState();
    setSelectedIds((current) => toggleModelSelection(current, modelItems));
  }

  function selectBatch(index: number) {
    if (preparing || sharing || index < 0 || index >= batches.length) return;
    prepareAbort.current?.abort();
    setActiveBatchIndex(index);
    setPrepared(undefined);
    setFailedPrepareTarget(undefined);
    setError(undefined);
    setNotice(undefined);
  }

  // Cek ulang stok ready terbaru dari server lalu siapkan HANYA batch aktif (maks 10 foto).
  // Jika refetch katalog gagal, JANGAN siapkan foto dari cache lama; pertahankan pilihan untuk Coba Lagi.
  async function prepareBatch(targetIndex = safeBatchIndex) {
    if (preparing || selectedIds.size === 0) return;
    prepareAbort.current?.abort();
    setPreparing(true);
    setFailedPrepareTarget(undefined);
    setError(undefined);
    setNotice(undefined);
    const controller = new AbortController();
    prepareAbort.current = controller;
    try {
      const refreshed = await catalog.refetch({ cancelRefetch: true });
      const latestProducts = extractFreshCatalog(refreshed);
      const freshCandidates = shareCandidates(latestProducts);
      const { valid, validIds, removedCount } = reconcileSelectedWithCatalog(selectedIds, freshCandidates);
      if (removedCount > 0) {
        setSelectedIds(validIds);
        setPrepared(undefined);
        setBatchStates({});
        setActiveBatchIndex(0);
        setNotice(
          valid.length === 0
            ? "Seluruh motif yang dipilih sudah tidak ready. Pilih motif lain yang masih tersedia."
            : `${removedCount} motif sudah habis/tidak ready dan dilewati. Antrean diperbarui menjadi ${valid.length} foto — tekan Siapkan lagi.`,
        );
        return;
      }
      const freshBatches = chunkShareBatches(valid, MAX_SHARE_PHOTOS);
      const idx = Math.min(targetIndex, freshBatches.length - 1);
      const batch = freshBatches[idx];
      if (!batch) return;
      setActiveBatchIndex(idx);
      const result = await prepareShareFiles(batch.items, controller.signal);
      setPrepared({ batchIndex: idx, key: batch.key, files: result });
      const totalKb = Math.round(result.reduce((sum, file) => sum + file.size, 0) / 1024);
      setNotice(`Batch ${idx + 1}/${freshBatches.length} siap (${result.length} foto · ${totalKb} KB). Tekan Bagikan lalu pilih grup WhatsApp sendiri.`);
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === "AbortError")) {
        setPrepared(undefined);
        setFailedPrepareTarget(targetIndex);
        setError(caught instanceof Error ? caught : new Error("Foto batch gagal disiapkan."));
      }
    } finally {
      setPreparing(false);
    }
  }

  // Harus dipanggil langsung dari tekanan tombol, tanpa await sebelumnya,
  // agar Safari menganggapnya gestur pengguna.
  function share() {
    if (!files || !activeBatch || sharing) return;
    setError(undefined);
    setNotice(undefined);
    const currentPlan = sharePlan(navigator, files, "");
    if (currentPlan !== "files-only") {
      setError(new Error("HP ini tidak mendukung bagikan foto langsung. Simpan foto dan salin caption untuk kirim manual dari WhatsApp."));
      return;
    }
    const batchNum = activeBatch.index + 1;
    const totalBatches = activeBatch.total;
    setSharing(true);
    navigator.share({ files })
      .then(() => {
        setBatchStates((prev) => ({ ...prev, [activeBatch.index]: "sheet_closed" }));
        setNotice(
          totalBatches > 1
            ? `Share sheet Batch ${batchNum}/${totalBatches} selesai dibuka (tanpa caption menempel). Ini belum bukti terkirim — pastikan sudah terkirim manual di WhatsApp, lalu lanjut ke batch berikutnya.`
            : "Share sheet semua foto selesai dibuka (tanpa caption menempel). Ini belum bukti terkirim — pastikan terkirim manual di grup WhatsApp, lalu kirim teks penutup terpisah.",
        );
        emitToast({ title: totalBatches > 1 ? `Batch ${batchNum}/${totalBatches} ditutup` : "Share sheet ditutup" });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setBatchStates((prev) => ({ ...prev, [activeBatch.index]: "cancelled" }));
          setNotice(`Batch ${batchNum}/${totalBatches} dibatalkan. Foto masih siap — tekan Ulangi batch bila ingin mencoba lagi.`);
        } else {
          setBatchStates((prev) => ({ ...prev, [activeBatch.index]: "failed" }));
          setError(new Error(`Batch ${batchNum}/${totalBatches} gagal dibagikan. Ulangi batch atau simpan foto lalu kirim manual dari WhatsApp.`));
        }
      })
      .finally(() => setSharing(false));
  }

  function shareClosingText() {
    if (!caption || sharing || !navigator.share) return;
    setError(undefined);
    setNotice(undefined);
    setSharing(true);
    navigator.share({ text: caption })
      .then(() => {
        setNotice("Share sheet teks penutup selesai dibuka. Ini belum bukti terkirim — pastikan terkirim manual di grup WhatsApp.");
        emitToast({ title: "Teks penutup dibuka di share sheet" });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setNotice("Bagikan teks dibatalkan.");
        } else {
          setError(new Error("Bagikan teks gagal. Tekan Salin lalu tempel manual di WhatsApp."));
        }
      })
      .finally(() => setSharing(false));
  }

  async function copyText(text: string, label: string) {
    if (!text) return;
    setError(undefined);
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} tersalin. Tempel di grup WhatsApp secara terpisah.`);
      emitToast({ title: `${label} tersalin` });
    } catch {
      setError(new Error(`${label} gagal disalin otomatis. Tekan lama teks lalu pilih Salin.`));
    }
  }

  function savePhotos() {
    if (!files) return;
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    setNotice("Foto batch aktif disimpan. Buka WhatsApp, pilih grup, lalu lampirkan foto dari galeri/unduhan.");
  }

  return <AppLayout navigation={{ activeTab: "menu" }}>
    <ScreenHeader title="Bagikan ke WhatsApp" back={getSectionReturnHash("bagikan", "#/beranda")}
      subtitle="Pilih cepat stok ready berfoto. Antrean otomatis maks 10 foto per batch." />
    {!secure && <p role="alert" className="mb-3 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
      Halaman ini belum HTTPS, jadi tombol bagikan bawaan HP tidak bisa dipakai. Salin caption dan simpan foto untuk kirim manual.
    </p>}

    {catalog.isPending ? <CatalogState status={{ kind: "loading" }} />
      : catalog.isError && !catalog.data ? <CatalogState status={{
          kind: "error", message: "Daftar stok gagal dimuat.",
          onRetry: () => { void catalog.refetch(); },
        }} />
      : candidates.length === 0 ? <CatalogState status={{
          kind: "empty",
          message: "Belum ada stok ready dengan foto. Tambah stok dan foto motif dulu.",
          action: { label: "Ke Stok barang", onClick: () => { window.location.hash = "/stok"; } },
        }} />
      : <>
        <CatalogSearch label="Cari model atau motif" search={{ value: search, onChange: setSearch }} className="min-h-[48px]" />

        {/* Fast Pick Bar: Pilih Semua Ready + status & lompat ke antrean */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={allReadySelected ? "default" : "secondary"}
              disabled={preparing || sharing}
              className="h-11 rounded-full border border-border/80 px-4 text-xs font-semibold dark:border-border/50"
              onClick={toggleAllReady}
            >
              {allReadySelected ? "Batal Pilih Semua" : `Pilih Semua Ready (${candidates.length})`}
            </Button>
            {selected.length > 0 && !allReadySelected && (
              <Button
                type="button"
                variant="ghost"
                disabled={preparing || sharing}
                className="h-11 rounded-full px-3 text-xs text-muted-foreground"
                onClick={() => {
                  resetQueueState();
                  setSelectedIds(new Set());
                }}
              >
                Kosongkan
              </Button>
            )}
          </div>
          {selected.length > 0 && (
            <Button type="button" variant="secondary" className="h-11 rounded-full px-3.5 text-xs font-semibold"
              onClick={() => sharePanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              Antrean ({batches.length} batch) ↓
            </Button>
          )}
        </div>
        <p className="mt-2 text-xs text-muted-foreground tabular-nums" role="status">
          {selected.length} foto dipilih
          {batches.length > 0 ? ` (${batches.length} batch maks ${MAX_SHARE_PHOTOS})` : ""}
          {" · "}{visible.length} motif ready berfoto
        </p>

        {visible.length === 0
          ? <div className="mt-3"><CatalogState status={{ kind: "empty", message: "Motif tidak ditemukan." }} /></div>
          : <ul className="mt-3 grid gap-2" aria-label="Pilih model untuk dibagikan">
              {modelGroups.map((group) => {
                const open = !!query || !!openedModels[group.productId];
                const chosenInModel = group.items.filter((item) => selectedIds.has(item.motifId)).length;
                const allInModelChosen = chosenInModel === group.items.length && group.items.length > 0;
                return <li key={group.productId}>
                  <div className="flex items-center gap-2 rounded-[14px] border border-border/80 bg-card pr-2.5 dark:border-border/50">
                    <button type="button" aria-expanded={open}
                      className="app-control flex min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left"
                      onClick={() => setOpenedModels((current) => ({ ...current, [group.productId]: !open }))}>
                      <span className="h-14 w-11 shrink-0 overflow-hidden rounded-photo bg-secondary">
                        <CatalogPhoto photo={{ src: group.cover, alt: "" }} placeholder="Foto" className="h-full w-full" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-semibold text-foreground wrap-anywhere">{group.productName}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                          {group.items.length} motif
                          {chosenInModel > 0 && <span className="ml-1.5 font-medium text-info">· {chosenInModel} dipilih</span>}
                        </span>
                      </span>
                      <QuantityValue value={catalogNumber.format(group.ready)} scale="group" tone="ready" className="shrink-0" />
                      <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
                    </button>
                    <button
                      type="button"
                      aria-pressed={allInModelChosen}
                      aria-label={`${allInModelChosen ? "Batalkan semua motif" : "Pilih semua motif"} ${group.productName}`}
                      disabled={preparing || sharing}
                      onClick={() => toggleModel(group.items)}
                      className={cn(
                        "app-control inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-semibold",
                        allInModelChosen
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border/80 bg-secondary/60 text-foreground dark:border-border/50",
                      )}
                    >
                      {allInModelChosen && <Check aria-hidden="true" className="size-3.5" />}
                      {allInModelChosen ? "Dipilih" : "Pilih"}
                    </button>
                  </div>
                  <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
                    <div>
                      <ul className="grid grid-cols-2 gap-2.5 pt-2 sm:grid-cols-3" aria-label={`Foto ${group.productName}`}>
                        {group.items.map((item) => {
                          const checked = selectedIds.has(item.motifId);
                          const prices = [...new Set(item.sizes.map((size) => size.price))];
                          return <li key={item.motifId} className="min-w-0">
                            <button type="button" aria-pressed={checked} onClick={() => toggle(item)}
                              aria-label={`${checked ? "Batalkan" : "Pilih"} ${item.productName} ${item.motifName}`}
                              className={`app-control block w-full min-w-0 rounded-[14px] border bg-card p-2 text-left ${checked ? "border-primary" : "border-border/80 dark:border-border/50"}`}>
                              <span className="relative block">
                                <CatalogPhoto photo={{ src: item.thumbnailUrl ?? item.photoUrl, alt: "" }}
                                  placeholder="Foto motif" className="rounded-photo" />
                                <span aria-hidden="true" className={`absolute top-2 right-2 grid size-9 place-items-center rounded-full border ${checked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card/90 text-muted-foreground"}`}>
                                  {checked && <Check className="size-4" />}
                                </span>
                              </span>
                              <span className="mt-2 block truncate text-[14px] font-semibold text-foreground">{item.motifName}</span>
                              <span className="block text-xs font-medium text-muted-foreground tabular-nums">
                                {prices.length === 1 ? formatRupiah(prices[0]) : `${formatRupiah(Math.min(...prices))}–${formatRupiah(Math.max(...prices))}`}
                              </span>
                              <span className="mt-1 flex flex-wrap items-baseline justify-between gap-1">
                                <QuantityValue value={catalogNumber.format(item.ready)} scale="order" tone="ready" />
                                <span className="text-xs font-medium text-muted-foreground">{item.sizes.map((size) => size.size).join(", ")}</span>
                              </span>
                            </button>
                          </li>;
                        })}
                      </ul>
                    </div>
                  </div>
                </li>;
              })}
            </ul>}

        {selected.length > 0 && activeBatch && <section ref={sharePanelRef} className="mt-5 grid gap-3" aria-label="Antrean bagikan dan teks penutup">
          {/* Progres Antrean Batch */}
          <InsetGroup ariaLabel="Antrean batch bagikan">
            <div className="grid gap-2.5 px-4 py-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-semibold text-foreground tabular-nums">
                  Batch {activeBatch.index + 1} dari {activeBatch.total} ({activeBatch.items.length} foto)
                </p>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {openedBatchCount}/{batches.length} dibuka di share sheet
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
                  style={{ width: `${Math.round((openedBatchCount / batches.length) * 100)}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                Isi batch aktif: {[...new Set(activeBatch.items.map((item) => item.productName))].join(", ")}.
                {" "}Hanya batch aktif yang disiapkan agar ringan di HP; stok ready dicek ulang sebelum menyiapkan.
              </p>
              {batches.length > 1 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5" role="group" aria-label="Pilih batch aktif">
                  {batches.map((batch) => {
                    const state = batchStates[batch.index] ?? "pending";
                    const isActive = batch.index === safeBatchIndex;
                    return (
                      <button
                        key={batch.index}
                        type="button"
                        disabled={preparing || sharing}
                        aria-current={isActive ? "step" : undefined}
                        onClick={() => selectBatch(batch.index)}
                        className={cn(
                          "app-control inline-flex min-h-9 min-w-9 items-center justify-center rounded-full border px-2.5 text-xs font-semibold tabular-nums",
                          isActive
                            ? "border-primary bg-primary text-primary-foreground"
                            : state === "sheet_closed"
                              ? "border-ready/40 bg-ready/10 text-ready"
                              : state === "cancelled" || state === "failed"
                                ? "border-keep/50 bg-keep/10 text-keep"
                                : "border-border/80 bg-secondary/50 text-foreground dark:border-border/50",
                        )}
                      >
                        {batch.index + 1}
                        {state === "sheet_closed" ? " ✓" : state === "cancelled" || state === "failed" ? " !" : ""}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </InsetGroup>

          {stalePrepared && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau foto berubah sejak disiapkan. Tekan Siapkan ulang sebelum membagikan.
          </p>}
          {plan === "fallback" && secure && <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground">
            HP ini tidak mendukung bagikan foto langsung. Simpan foto dan salin teks, lalu kirim manual dari WhatsApp.
          </p>}

          <div className="grid gap-2 sm:grid-cols-2">
            {!files
              ? <Button type="button" className="h-[54px] rounded-motif text-base font-semibold"
                  disabled={preparing} onClick={() => { void prepareBatch(safeBatchIndex); }}>
                  {preparing
                    ? "Cek stok & siapkan…"
                    : batches.length > 1
                      ? `Siapkan Batch ${activeBatch.index + 1}/${activeBatch.total} (${activeBatch.items.length} foto)`
                      : `Siapkan ${activeBatch.items.length} foto`}
                </Button>
              : <Button type="button" className="h-[54px] gap-2 rounded-motif text-base font-semibold"
                  disabled={sharing || !secure || plan !== "files-only"} onClick={share}>
                  {activeBatchState === "cancelled" || activeBatchState === "failed" || activeBatchState === "sheet_closed"
                    ? <RotateCcw aria-hidden="true" className="size-5" />
                    : <Share2 aria-hidden="true" className="size-5" />}
                  {sharing
                    ? "Membuka bagikan…"
                    : activeBatchState === "cancelled" || activeBatchState === "failed"
                      ? `Ulangi Batch ${activeBatch.index + 1}/${activeBatch.total}`
                      : activeBatchState === "sheet_closed"
                        ? `Ulangi Batch ${activeBatch.index + 1}/${activeBatch.total}`
                        : batches.length > 1
                          ? `Bagikan Batch ${activeBatch.index + 1}/${activeBatch.total} (${activeBatch.items.length} foto)`
                          : `Bagikan semua (${activeBatch.items.length} foto)`}
                </Button>}

            {hasNextBatch && (
              <Button
                type="button"
                variant={activeBatchState === "sheet_closed" ? "default" : "secondary"}
                className="h-[54px] rounded-motif text-base font-semibold"
                disabled={preparing || sharing}
                onClick={() => { void prepareBatch(safeBatchIndex + 1); }}
              >
                Bagikan Berikutnya (Batch {safeBatchIndex + 2}/{batches.length})
              </Button>
            )}

            {files && <Button type="button" variant="secondary" className="h-[54px] gap-2 rounded-motif text-base"
              onClick={savePhotos}>
              <Download aria-hidden="true" className="size-5" /> Simpan foto batch
            </Button>}
          </div>

          <label className="grid gap-1.5 text-sm text-muted-foreground">
            Teks penutup terpisah (nama model &amp; harga)
            <textarea value={caption} rows={Math.min(8, caption.split("\n").length + 1)}
              onChange={(event) => setCaptionDraft({ key: selectionKey, text: event.currentTarget.value })}
              className="min-h-11 w-full min-w-0 rounded-search bg-secondary px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
          {staleCaption && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau pilihan motif berubah sejak teks diedit. Teks direset mengikuti data terbaru; periksa kembali sebelum membagikan.
          </p>}
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" variant="secondary" className="h-[52px] gap-2 rounded-motif text-base"
              disabled={!caption} onClick={() => { void copyText(caption, "Teks penutup"); }}>
              <Copy aria-hidden="true" className="size-5" /> Salin teks
            </Button>
            {secure && typeof navigator.share === "function" && <Button type="button" variant="secondary"
              className="h-[52px] gap-2 rounded-motif text-base"
              disabled={sharing || !caption} onClick={shareClosingText}>
              <Share2 aria-hidden="true" className="size-5" /> Bagikan teks
            </Button>}
          </div>
        </section>}
      </>}
    <div className="mt-3 grid gap-2">
      <Feedback error={error} pending={preparing} pendingLabel="Mengecek stok & menyiapkan batch…" />
      {failedPrepareTarget !== undefined && !preparing && selected.length > 0 && (
        <Button
          type="button"
          variant="secondary"
          className="h-11 justify-self-start rounded-full px-5 text-sm font-semibold"
          onClick={() => { void prepareBatch(failedPrepareTarget); }}
        >
          Coba Lagi
        </Button>
      )}
      {notice && <p role="status" className="rounded-search bg-card p-3 text-sm text-ready">{notice}</p>}
    </div>
  </AppLayout>;
}
