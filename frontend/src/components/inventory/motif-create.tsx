// Tambah motif satu per satu atau massal, foto dan varian dalam satu kiriman.
import { confirmAction } from "@/lib/confirm";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, Images, SlidersHorizontal } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { dashboardKey } from "@/api/dashboard";
import { generateRequestKey, isUncertainMutationError } from "@/api/inventory";
import { emitUndoMotifsToast } from "@/api/inventory-undo";
import { createMotifs, type NewMotif } from "@/api/motifs";
import { productsQueryKey } from "@/api/products";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { prepareUploadPhoto } from "@/lib/photo-upload";
import { useDraftGuard } from "@/lib/use-draft-guard";
import { SingleMotifFields } from "./single-motif-fields";
import { AppLayout } from "@/components/layout/app-layout";
import { PendingNotice } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Product } from "@/types/product";
import { applySizes, hasRemovedInput, inventoryInteger, maxPhotosPerBatch, readMotifDraft, type MotifDraft } from "./motif-draft";
import { motifActionClass, motifInputClass, MotifPoster, MotifSizePicker } from "./motif-fields";
import { MotifCreateRow } from "./motif-create-rows";
import { MotifMassFill } from "./motif-mass-fill";
import { InventorySheet } from "./stock-sheet";

const photoFormats = "image/jpeg,image/png,image/webp,image/heic,image/heif";
const allowedDirectFormats = new Set(["image/jpeg", "image/png"]);
const mib = 1024 * 1024;

function suggestedModelSizes(product: Product): string[] {
  const latest = product.motifs[product.motifs.length - 1];
  return latest ? latest.variants.map((variant) => variant.size) : [];
}

type CreateSheet = "defaults" | "fill" | number;
type Review = { motifs: NewMotif[]; key: string; stock: number };

export function MotifCreate({ product, bulk, onClose, onSaved }: {
  product: Product; bulk: boolean; onClose: () => void; onSaved: (message: string) => void;
}) {
  const initialSizes = suggestedModelSizes(product);
  const [rows, setRows] = useState<MotifDraft[]>(() =>
    bulk ? [] : [{ id: 0, name: "", variants: applySizes([], initialSizes), customSizes: false }]);
  const [sizes, setSizes] = useState<string[]>(() => initialSizes);
  const defaultPhoto = undefined;
  const [modelPhoto, setModelPhoto] = useState<string | undefined>(defaultPhoto);
  const [batchPrice, setBatchPrice] = useState("");
  const [view, setView] = useState<"summary" | "detail">("detail");
  const [incompleteOnly, setIncompleteOnly] = useState<Set<number>>();
  const [showErrors, setShowErrors] = useState(false);
  const [sheet, setSheet] = useState<CreateSheet>();
  const [review, setReview] = useState<Review>();
  const [singlePending, setSinglePending] = useState<Review>();
  const [photoError, setPhotoError] = useState("");
  const [preparingPhotos, setPreparingPhotos] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const nextID = useRef(1);
  const busy = useRef(false);
  const queryClient = useQueryClient();

  const price = batchPrice.trim() ? inventoryInteger(batchPrice) : null;
  const states = rows.map((row) => readMotifDraft(row, price ?? null));
  const total = states.reduce((sum, state) => sum + state.stock, 0);
  const complete = states.filter((state) => !state.error).length;
  const dirty = !!batchPrice || modelPhoto !== defaultPhoto
    || rows.some((row) => row.photo || row.name || row.variants.some((v) => v.stock !== "" || v.price !== ""));
  const title = bulk ? "Tambah banyak motif" : "Tambah motif";
  const save = useMutation({
    mutationFn: (request: Review) => createMotifs(product.id, request.motifs, request.key),
    networkMode: "always",
    onSuccess: (created) => {
      queryClient.setQueryData<Product[]>(productsQueryKey, (products) => products?.map((item) => {
        if (item.id !== product.id) return item;
        const added = created.filter((next) => !item.motifs.some((existing) => existing.id === next.id));
        return { ...item, motifs: [...item.motifs, ...added] };
      }));
      void queryClient.invalidateQueries({ queryKey: productsQueryKey });
      void queryClient.invalidateQueries({ queryKey: dashboardKey });
      emitUndoMotifsToast(queryClient, product.id, created);
    },
  });
  const uncertain = save.isError && isUncertainMutationError(save.error);
  const singleLocked = !bulk && uncertain && !!singlePending;
  const releaseDraft = useDraftGuard(dirty || uncertain, uncertain
    ? "Penyimpanan motif belum terkonfirmasi. Jika keluar sekarang, periksa katalog sebelum menyimpan ulang. Tetap keluar?"
    : undefined);
  const submitting = preparingPhotos || save.isPending;

  async function addPhotos(files: File[]) {
    if (!files.length) return;
    setPhotoError("");
    if (bulk && rows.length + files.length > maxPhotosPerBatch) {
      setPhotoError("Maksimal 24 foto dalam satu batch.");
      return;
    }
    setPreparingPhotos(true);
    try {
      const prepared = await Promise.all(files.map((file) => prepareUploadPhoto(file)));
      if (prepared.some((file) => !allowedDirectFormats.has(file.type) || file.size > 5 * mib || file.size === 0)) {
        setPhotoError("Pilih foto JPEG atau PNG berukuran maksimal 5 MiB per foto.");
        return;
      }
      if (!bulk) {
        setModelPhoto(undefined);
        setRows((current) => [{ ...current[0], photo: prepared[0] }]);
        return;
      }
      const bytes = [...rows.flatMap((row) => row.photo ? [row.photo] : []), ...prepared].reduce((sum, file) => sum + file.size, 0);
      if (rows.length + prepared.length > maxPhotosPerBatch || bytes > 31 * mib) {
        setPhotoError("Maksimal 24 foto dan total 31 MiB dalam satu batch.");
        return;
      }
      const added = prepared.map((photo) => ({
        id: nextID.current++, photo, name: "", variants: applySizes([], sizes), customSizes: false,
      }));
      setRows((current) => [...current, ...added]);
    } finally {
      setPreparingPhotos(false);
    }
  }

  async function updateDefaults(selected: string[]) {
    if (rows.some((row) => !row.customSizes && hasRemovedInput(row, selected)) &&
      !await confirmAction("Hapus stok dan harga yang sudah diisi untuk ukuran yang dilepas?", "Hapus isian")) return;
    setSizes(selected);
    setRows((current) => current.map((row) => row.customSizes ? row : { ...row, variants: applySizes(row.variants, selected) }));
    setSheet(undefined);
  }

  function submitSave(request: Review) {
    if (busy.current) return;
    busy.current = true;
    save.mutate(request, {
      onSuccess: () => {
        releaseDraft();
        setSinglePending(undefined);
        const count = request.motifs.length;
        onSaved(count === 1 ? "Motif berhasil disimpan." : `${count} motif berhasil disimpan.`);
      },
      onError: (error) => {
        if (!isUncertainMutationError(error)) {
          setSinglePending(undefined);
        }
      },
      onSettled: () => { busy.current = false; },
    });
  }

  function openReview() {
    if (!bulk && uncertain && singlePending) {
      if (busy.current) return;
      // Ulangi persis snapshot payload + Idempotency-Key asli agar replay 201 tidak pernah bentrok 409.
      submitSave(singlePending);
      return;
    }
    setShowErrors(true);
    if (busy.current || preparingPhotos || !rows.length || complete !== rows.length || price === undefined) return;
    const motifs = rows.map(({ name, photo }, index) => ({ name, photo, model_photo_url: modelPhoto, variants: states[index].variants }));
    if (!bulk) {
      const request: Review = { motifs, stock: total, key: generateRequestKey() };
      setSinglePending(request);
      save.reset();
      submitSave(request);
      return;
    }
    save.reset();
    setReview({ motifs, stock: total, key: generateRequestKey() });
  }

  function confirm() {
    if (!review || busy.current) return;
    submitSave(review);
  }

  const activeRow = rows.find((row) => row.id === sheet);

  return <AppLayout enterFrom="right" mainClassName={bulk ? "pt-[max(12px,env(safe-area-inset-top,0px))]" : "pt-[max(16px,env(safe-area-inset-top,0px))]"} footer={
    <div className="app-bottom bottom-[max(18px,env(safe-area-inset-bottom,0px))] px-3">
      <div className="flex min-h-[72px] items-center justify-between gap-2 rounded-action-bar border bg-card px-2 pl-4 py-2">
        <div className="min-w-0" aria-live="polite">
          <p className="text-sm font-semibold">{bulk ? `${rows.length} motif` : `${total} pcs stok fisik`}</p>
          <p className={cn("mt-1 text-xs", bulk ? "text-ready" : "text-muted-foreground")}>
            {bulk ? `${total} pcs stok fisik` : "Barang sudah di gudang"}
          </p>
        </div>
        <Button type="button" className="h-[52px] rounded-full px-4" disabled={submitting || !rows.length}
          onClick={openReview}>{preparingPhotos ? "Memproses…" : save.isPending ? "Menyimpan…" : !bulk && uncertain ? "Coba lagi" : bulk ? "Simpan semua" : "Simpan motif"}</Button>
      </div>
    </div>
  }>
    <header className={cn("flex items-center gap-3", bulk ? "mb-2" : "mb-3")}>
      <Button type="button" variant="outline" className="size-11 rounded-full bg-card" onClick={onClose}
        disabled={submitting} aria-label="Kembali"><ArrowLeft aria-hidden="true" /></Button>
      <div className="min-w-0">
        <h1 className="text-2xl leading-8 font-semibold tracking-tight">{title}</h1>
        {bulk && <p className="text-sm text-muted-foreground">Foto dan stok awal</p>}
      </div>
    </header>

    <fieldset disabled={submitting || singleLocked} aria-busy={submitting}>
      <input ref={fileInput} className="hidden" type="file" accept={photoFormats} multiple={bulk} aria-label="Foto dari galeri"
        onChange={(event) => { void addPhotos(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      {!bulk && <input ref={cameraInput} className="hidden" type="file" accept={photoFormats} capture="environment" aria-label="Ambil foto"
        onChange={(event) => { void addPhotos(Array.from(event.target.files ?? [])); event.target.value = ""; }} />}

      {bulk ? <>
        <div className="grid grid-cols-2 gap-x-2 gap-y-3 rounded-motif bg-card p-3">
          <MotifField label="Model tujuan"><p className={cn(motifInputClass, "flex items-center truncate text-foreground")}>{product.name}</p></MotifField>
          <MotifField label="Foto motif">
            <Button type="button" variant="secondary" onClick={() => fileInput.current?.click()} className="h-11 w-full min-w-0 justify-start rounded-search">
              <Images aria-hidden="true" /><span className="truncate">{rows.length ? `${rows.length} foto terpilih` : "Pilih foto"}</span>
            </Button>
          </MotifField>
          <PriceField price={product.price} value={batchPrice} onChange={setBatchPrice} invalid={showErrors && price === undefined} />
          <MotifField label="Ukuran bawaan">
            <Button type="button" variant="secondary" onClick={() => setSheet("defaults")} className="h-11 w-full min-w-0 justify-between rounded-search">
              <span className="truncate">{sizes.length ? sizes.join(", ") : "Atur ukuran"}</span><SlidersHorizontal aria-hidden="true" />
            </Button>
          </MotifField>
        </div>
        <p className="mt-2 px-1 text-xs text-muted-foreground">Setiap foto yang dimasukkan merepresentasikan satu motif barang, bukan sampul model. Kode otomatis (Motif 001, 002, …) dibuat per model.</p>
        {photoError && <p role="alert" className="mt-2 text-sm text-destructive">{photoError}</p>}
        {rows.length > 0 && <>
          <div className="px-3 pt-4 pb-3">
            <div className="flex justify-between gap-2 text-xs"><p>{complete} dari {rows.length} motif lengkap</p>
              {complete < rows.length && <p className="text-keep">{rows.length - complete} belum lengkap</p>}</div>
            <progress className="mt-1 block h-1.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-secondary [&::-webkit-progress-value]:bg-ready [&::-moz-progress-bar]:bg-ready"
              value={complete} max={rows.length} aria-label="Motif lengkap" />
          </div>
          <div className="flex gap-2">
            <div className="grid flex-1 grid-cols-2 gap-1 rounded-search border bg-card p-0.5" aria-label="Mode input" role="group">
              {([["summary", "Ringkas"], ["detail", "Detail"]] as const).map(([mode, name]) =>
                <Button key={mode} type="button" variant={mode === view ? "default" : "ghost"} aria-pressed={mode === view}
                  onClick={() => setView(mode)} className="h-11 rounded-search text-xs">{name}</Button>)}
            </div>
            <Button type="button" variant="outline" onClick={() => setSheet("fill")} className="h-11 self-center rounded-search bg-card px-4 text-xs">Isi massal</Button>
          </div>
          <div className="mt-1 flex gap-1" aria-label="Status isian" role="group">
            <Button type="button" variant={incompleteOnly ? "outline" : "default"} aria-pressed={!incompleteOnly}
              onClick={() => setIncompleteOnly(undefined)} className={cn(motifActionClass, "text-xs")}>Semua ({rows.length})</Button>
            <Button type="button" variant={incompleteOnly ? "default" : "outline"} aria-pressed={!!incompleteOnly}
              onClick={() => setIncompleteOnly(new Set(rows.filter((_, i) => states[i].error).map((row) => row.id)))} className={cn(motifActionClass, "text-xs")}>Belum lengkap</Button>
          </div>
        </>}
      </> : <div className="space-y-3.5">
        <MotifField label="Model tujuan"><p className={cn(motifInputClass, "flex h-auto min-h-11 items-center wrap-anywhere text-foreground")}>{product.name}</p></MotifField>
        <MotifField label="Foto motif">
          <div className="grid justify-items-center gap-3 rounded-motif bg-card p-4">
            <MotifPoster file={rows[0].photo} url={modelPhoto} className="aspect-[2/3] w-28" placeholder={<span className="text-xs">Foto motif</span>} />
            <div className="grid w-full grid-cols-2 gap-2">
              <Button type="button" variant="secondary" className="h-11 rounded-search text-xs" onClick={() => cameraInput.current?.click()}>
                <Camera aria-hidden="true" />Ambil foto
              </Button>
              <Button type="button" variant="secondary" className="h-11 rounded-search text-xs" onClick={() => fileInput.current?.click()}>
                <Images aria-hidden="true" />Pilih galeri
              </Button>
            </div>
            <p className="text-center text-xs text-muted-foreground">Setiap foto yang dimasukkan merepresentasikan motif barang, bukan sampul model.</p>
          </div>
          {photoError && <p role="alert" className="mt-2 text-sm text-destructive">{photoError}</p>}
        </MotifField>
        <SingleMotifFields row={rows[0]} price={price ?? product.price} error={showErrors ? states[0].error : undefined}
          onChange={(row) => setRows([row])}>
          <PriceField price={product.price} value={batchPrice} onChange={setBatchPrice} invalid={showErrors && price === undefined} />
        </SingleMotifFields>
      </div>}

      {bulk && <div className="mt-6 space-y-5">
        {rows.map((row, index) => {
          const state = states[index];
          if (incompleteOnly && !incompleteOnly.has(row.id) && !state.error) return null;
          return <MotifCreateRow key={row.id} row={row} index={index} physical={state.stock} price={price ?? product.price}
            error={state.error} mode={view} onSizes={() => setSheet(row.id)}
            onChange={(next) => setRows((current) => current.map((item) => item.id === row.id ? next : item))}
            onRemove={() => {
              void confirmAction(`Hapus foto dan isian motif ${index + 1} dari batch?`, "Hapus motif").then((approved) => {
                if (approved) setRows((current) => current.filter((item) => item.id !== row.id));
              });
            }} />;
        })}
        {bulk && incompleteOnly && complete === rows.length && <p className="text-sm text-muted-foreground">Semua motif sudah lengkap.</p>}
      </div>}
      {showErrors && price === undefined && <p role="alert" className="mt-3 text-sm text-destructive">Masukkan harga berupa Rupiah bulat.</p>}
      <PendingNotice pending={preparingPhotos || save.isPending} label={preparingPhotos ? "Memproses foto…" : "Menyimpan motif…"} className="mt-3" />
      {!bulk && save.isError && <div role="alert" className="mt-3 space-y-2 rounded-search bg-card p-3 text-sm text-destructive">
        <p>{uncertain ? "Penyimpanan belum terkonfirmasi. Ketuk Coba lagi untuk memastikan permintaan yang sama." : save.error.message}</p>
        {uncertain && <Button type="button" variant="secondary" className={cn(motifActionClass, "w-full")}
          onClick={() => { setSinglePending(undefined); releaseDraft(); void queryClient.invalidateQueries({ queryKey: productsQueryKey }); onClose(); }}>Periksa katalog</Button>}
      </div>}

    </fieldset>
    {sheet === "defaults" && <MotifSizePicker title="Ukuran bawaan" sizes={sizes}
      onClose={() => setSheet(undefined)} onSave={updateDefaults} />}
    {activeRow && <MotifSizePicker title="Atur ukuran" sizes={activeRow.variants.map(({ size }) => size)} onClose={() => setSheet(undefined)}
      onSave={async (selected) => {
        if (hasRemovedInput(activeRow, selected) && !await confirmAction("Hapus isian untuk ukuran yang dilepas?", "Hapus isian")) return;
        setRows((current) => current.map((row) => row.id === activeRow.id
          ? { ...row, customSizes: true, variants: applySizes(row.variants, selected) } : row));
        setSheet(undefined);
      }}
      onDefaults={activeRow.customSizes && sizes.length ? async () => {
        if (hasRemovedInput(activeRow, sizes) && !await confirmAction("Hapus isian untuk ukuran yang dilepas?", "Hapus isian")) return;
        setRows((current) => current.map((row) => row.id === activeRow.id
          ? { ...row, customSizes: false, variants: applySizes(row.variants, sizes) } : row));
        setSheet(undefined);
      } : undefined} />}
    {sheet === "fill" && <MotifMassFill rows={rows} onClose={() => setSheet(undefined)}
      onApply={(stock, targets, selected) => {
        setRows((current) => current.map((row) => !targets.includes(row.id) ? row : {
          ...row, variants: row.variants.map((variant) => selected.includes(variant.size) ? { ...variant, stock } : variant),
        }));
        setSheet(undefined);
      }} />}
    {review && <InventorySheet title="Periksa stok awal" dismissible={!save.isPending && !uncertain}
      onClose={() => { setReview(undefined); save.reset(); }}>
      <p className="text-sm text-muted-foreground">{review.motifs.length} motif · {review.stock} pcs stok fisik</p>
      <ul className="mt-3 divide-y rounded-search bg-background px-3">
        {review.motifs.map((motif, index) => <li key={index} className="py-2 text-sm">
          <p className="font-semibold">{motif.name.trim() || (bulk ? `Foto ${index + 1} · Nama otomatis` : "Nama otomatis")}</p>
          <p className="text-muted-foreground">{motif.variants.map(({ size, stock, price }) => `${size} · ${stock} pcs · ${formatRupiah(price ?? product.price)}`).join(" / ")}</p>
        </li>)}
      </ul>
      <PendingNotice pending={save.isPending} label="Menyimpan motif…" className="mt-3" />
      {save.isError && <p className="mt-3 text-sm text-destructive" role="alert">
        {uncertain ? "Penyimpanan belum terkonfirmasi. Coba lagi untuk memeriksa hasil permintaan yang sama." : save.error.message}
      </p>}
      <Button type="button" className={cn(motifActionClass, "mt-3 w-full")} disabled={save.isPending} onClick={confirm}>
        {save.isPending ? "Menyimpan…" : uncertain ? "Coba lagi" : "Konfirmasi simpan"}
      </Button>
      {uncertain && <Button type="button" variant="ghost" className={cn(motifActionClass, "mt-2 w-full")}
        onClick={() => { releaseDraft(); void queryClient.invalidateQueries({ queryKey: productsQueryKey }); onClose(); }}>Periksa katalog</Button>}
    </InventorySheet>}
  </AppLayout>;
}

export function MotifField({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0 text-sm text-muted-foreground"><p className="mb-1">{label}</p>{children}</div>;
}

function PriceField({ price, value, onChange, invalid }: { price: number; value: string; onChange: (next: string) => void; invalid: boolean }) {
  return <MotifField label="Harga dasar">
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center" aria-hidden="true">Rp</span>
      <input aria-label="Harga dasar" aria-invalid={invalid || undefined} className={cn(motifInputClass, "pl-9 text-foreground")}
        inputMode="numeric" placeholder={formatRupiah(price).replace(/^Rp\s*/, "")} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  </MotifField>;
}
