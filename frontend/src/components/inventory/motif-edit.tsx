import { useDraftGuard } from "@/lib/use-draft-guard";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Images, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { dashboardKey } from "@/api/dashboard";
import { saveMotifVariant, updateMotif } from "@/api/motifs";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { AppLayout } from "@/components/layout/app-layout";
import { PendingNotice } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { prepareUploadPhoto } from "@/lib/photo-upload";
import { cn } from "@/lib/utils";
import type { Motif, Product, Variant } from "@/types/product";
import { inventoryInteger, normalizeSize, sameSize, standardSizes } from "./motif-draft";
import { motifActionClass, motifInputClass, MotifPoster } from "./motif-fields";
import { DeleteCatalogSheet } from "./delete-catalog-sheet";
import { InventorySheet } from "./stock-sheet";

export function MotifEdit({ product, motif, onClose, onSaved }: {
  product: Product; motif: Motif; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [baseline] = useState({ name: motif.name, image_url: motif.image_url });
  const [name, setName] = useState(motif.name);
  const [photo, setPhoto] = useState<File>();
  const [photoError, setPhotoError] = useState("");
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const [variantEditor, setVariantEditor] = useState<Variant | "add">();
  const [notice, setNotice] = useState("");
  const formId = useId();
  const file = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const queryClient = useQueryClient();
  const releaseDraft = useDraftGuard(name !== baseline.name || !!photo);
  const save = useMutation({
    mutationFn: () => updateMotif(product.id, motif.id, name, baseline, photo),
    networkMode: "always",
    onError: async (error) => {
      if (isInventoryConflict(error)) await queryClient.invalidateQueries({ queryKey: productsQueryKey });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: productsQueryKey });
      void queryClient.invalidateQueries({ queryKey: dashboardKey });
    },
  });

  const conflict = isInventoryConflict(save.error);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || photoError || conflict) return;
    busy.current = true;
    save.mutate(undefined, {
      onSuccess: () => { releaseDraft(); onSaved("Motif berhasil diperbarui."); },
      onSettled: () => { busy.current = false; },
    });
  }

  return <AppLayout enterFrom="right" footer={
    <div className="app-bottom bottom-[max(18px,env(safe-area-inset-bottom,0px))] px-4">
      {conflict ? <Button type="button" className="h-[52px] w-full rounded-full" onClick={onClose}>Periksa motif terbaru</Button> :
      <Button type="submit" form={formId} className="h-[52px] w-full rounded-full"
        disabled={save.isPending || Boolean(photoError) || (!photo && name.trim() === baseline.name.trim())}>
        {save.isPending ? "Menyimpan…" : "Simpan perubahan"}
      </Button>}
    </div>
  }>
    <header className="mb-4 flex items-center gap-3">
      <Button type="button" variant="outline" className="size-11 rounded-full bg-card" onClick={onClose}
        disabled={save.isPending} aria-label="Kembali"><ArrowLeft aria-hidden="true" /></Button>
      <div><h1 className="text-2xl font-semibold tracking-tight">Edit motif</h1>
        <p className="text-sm text-muted-foreground">{product.name}</p></div>
    </header>
    <form id={formId} onSubmit={submit} className="space-y-4" aria-busy={save.isPending}>
      <div className="grid justify-items-center gap-3 rounded-motif bg-card p-4">
        <MotifPoster file={photo} url={motif.thumbnail_url ?? (motif.image_url || undefined)} className="aspect-[2/3] w-28" />
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" aria-label="Foto pengganti" className="hidden" disabled={save.isPending || preparingPhoto}
          onChange={(event) => {
            const next = event.target.files?.[0];
            event.target.value = "";
            if (!next) return;
            setPreparingPhoto(true);
            void prepareUploadPhoto(next).then((prepared) => {
              if (!["image/jpeg", "image/png"].includes(prepared.type) || prepared.size > 5 * 1024 * 1024 || !prepared.size) {
                setPhotoError("Pilih foto JPEG atau PNG hingga 5 MiB.");
                return;
              }
              setPhotoError("");
              setPhoto(prepared);
            }).finally(() => setPreparingPhoto(false));
          }} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" className={motifActionClass} onClick={() => file.current?.click()} disabled={save.isPending}>
            <Images aria-hidden="true" />Ganti foto promosi
          </Button>
          {(photo || photoError) && <Button type="button" variant="ghost" className={motifActionClass} disabled={save.isPending}
            onClick={() => { setPhoto(undefined); setPhotoError(""); }}>Batalkan foto baru</Button>}
        </div>
        {photoError && <p role="alert" className="text-sm text-destructive">{photoError}</p>}
      </div>
      <label className="block text-sm text-muted-foreground">
        Nama motif
        <input placeholder="Nama otomatis jika kosong" maxLength={120} className={cn(motifInputClass, "mt-1 text-foreground")} value={name}
          disabled={save.isPending} onChange={(event) => setName(event.target.value)} />
      </label>
    </form>
    <PendingNotice pending={preparingPhoto || save.isPending} label={preparingPhoto ? "Memproses foto…" : "Menyimpan perubahan motif…"} className="mt-3" />
    {save.isError && <p role="alert" className="mt-3 text-sm text-destructive">{save.error.message}</p>}

    <section className="mt-6" aria-labelledby={`${formId}-sizes`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${formId}-sizes`} className="text-lg font-semibold">Ukuran & harga</h2>
        <Button type="button" variant="secondary" onClick={() => setVariantEditor("add")} className={motifActionClass}>
          <Plus aria-hidden="true" />Ukuran
        </Button>
      </div>
      <ul className="divide-y rounded-motif bg-card px-3">
        {motif.variants.map((variant) => <li key={variant.id} className="flex items-center gap-2 py-2">
          <div className="min-w-0 flex-1">
            <p className="wrap-anywhere font-semibold">{variant.size} <span className="ml-2 text-sm">{formatRupiah(variant.price)}</span></p>
            <p className="text-xs text-muted-foreground">{variant.uses_default_price ? "Harga model" : "Harga khusus"} · {variant.stock} fisik · {variant.reserved} keep</p>
          </div>
          <Button type="button" variant="outline" className="size-11 rounded-full"
            aria-label={`Edit ukuran ${variant.size}`} onClick={() => setVariantEditor(variant)}><Pencil aria-hidden="true" /></Button>
        </li>)}
      </ul>
      {notice && <p role="status" className="mt-3 text-sm text-ready">{notice}</p>}
    </section>

    {variantEditor && <VariantEditor product={product} motif={motif} variant={variantEditor === "add" ? undefined : variantEditor}
      onClose={() => setVariantEditor(undefined)}
      onSaved={(message) => { setNotice(message); setVariantEditor(undefined); }} />}
  </AppLayout>;
}

function VariantEditor({ product, motif, variant, onClose, onSaved }: {
  product: Product;
  motif: Motif;
  variant?: Variant;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [createKey] = useState(generateRequestKey);
  const [size, setSize] = useState(variant?.size ?? "");
  const [price, setPrice] = useState(variant && !variant.uses_default_price ? String(variant.price) : "");
  const [stock, setStock] = useState("");
  const [validation, setValidation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const busy = useRef(false);
  const queryClient = useQueryClient();
  const releaseDraft = useDraftGuard(size !== (variant?.size ?? "") || !!stock || price !== (variant && !variant.uses_default_price ? String(variant.price) : ""));
  const mutation = useMutation({
    mutationFn: async () => {
      await saveMotifVariant(product.id, motif.id, {
        size: normalizeSize(size),
        price: inventoryInteger(price) ?? null,
        ...(variant ? { expected: { size: variant.size, price: variant.price, uses_default_price: variant.uses_default_price, stock: variant.stock } } : { stock: inventoryInteger(stock) }),
      }, variant?.id, createKey);
    },
    networkMode: "always",
    onError: async (error) => {
      if (isInventoryConflict(error)) await queryClient.invalidateQueries({ queryKey: productsQueryKey });
    },
    onSuccess: async () => {
      releaseDraft();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: productsQueryKey }),
        queryClient.invalidateQueries({ queryKey: dashboardKey }),
      ]);
      onSaved("Ukuran berhasil disimpan.");
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = normalizeSize(size);
    const others = motif.variants.filter((item) => item.id !== variant?.id);
    if (busy.current || isInventoryConflict(mutation.error)) return;
    // Setelah respons hilang, katalog mungkin sudah memuat ukuran yang baru disimpan.
    const retryCreate = !variant && isUncertainMutationError(mutation.error);
    if (!normalized || [...normalized].length > 40) setValidation("Isi ukuran, maksimal 40 karakter.");
    else if (!retryCreate && others.some((item) => sameSize(item.size, normalized))) setValidation("Ukuran ini sudah ada pada motif.");
    else if (!retryCreate && others.length && (sameSize(normalized, "All Size") || others.some((item) => sameSize(item.size, "All Size")))) {
      setValidation("All Size harus menjadi satu-satunya ukuran pada motif.");
    } else if (price.trim() && !inventoryInteger(price)) setValidation("Harga jual harus lebih dari Rp0.");
    else if (!variant && inventoryInteger(stock) === undefined) setValidation("Isi stok fisik. Gunakan 0 bila ukuran belum tersedia.");
    else {
      setValidation("");
      busy.current = true;
      mutation.mutate(undefined, { onSettled: () => { busy.current = false; } });
    }
  }

  if (deleting && variant) {
    const label = [product.name, product.motifs.length > 1 ? motif.name : "", `Ukuran ${variant.size}`].filter(Boolean).join(" · ");
    return <DeleteCatalogSheet kind="ukuran" name={variant.size} label={label} variants={[variant]}
      path={`/api/products/${product.id}/motifs/${motif.id}/variants/${variant.id}`}
      onClose={() => setDeleting(false)} onDeleted={() => onSaved("Ukuran berhasil dihapus.")} />;
  }

  return <InventorySheet title={variant ? "Edit ukuran" : "Tambah ukuran"}
    beforeClose={releaseDraft.confirmDiscard}
    dismissible={!mutation.isPending} onClose={onClose}>
    <form className="space-y-3" onSubmit={submit}>
      <fieldset disabled={mutation.isPending} className="space-y-3">
        <div role="group" aria-label="Ukuran standar" className="flex flex-wrap gap-1.5">
          {standardSizes.map((option) => <Button type="button" disabled={!!variant?.reserved} key={option} onClick={() => setSize(option)}
            aria-pressed={sameSize(option, size)} variant={sameSize(option, size) ? "default" : "outline"} className="h-11 min-w-11 rounded-search px-2 text-xs">
            {option}
          </Button>)}
        </div>
        <label className="block text-sm text-muted-foreground">Ukuran
          <input className={cn(motifInputClass, "mt-1 text-foreground")} maxLength={40} readOnly={!!variant?.reserved} value={size} onChange={(event) => setSize(event.target.value)} />
        </label>
        {!!variant?.reserved && <p className="text-sm text-muted-foreground">Ukuran terkunci selama masih ada Keep.</p>}
        <label className="block text-sm text-muted-foreground">Harga khusus (opsional)
          <input className={cn(motifInputClass, "mt-1 text-foreground")} inputMode="numeric" placeholder={formatRupiah(product.price)} value={price}
            onChange={(event) => setPrice(event.target.value)} />
        </label>
        {!variant && <label className="block text-sm text-muted-foreground">Stok fisik awal
          <input className={cn(motifInputClass, "mt-1 text-foreground")} inputMode="numeric" value={stock}
            onChange={(event) => setStock(event.target.value)} />
        </label>}
      </fieldset>
      {isInventoryConflict(mutation.error) ?
        <Button type="button" className={cn(motifActionClass, "w-full")} onClick={onClose}>Periksa ukuran terbaru</Button> :
      <Button type="submit" className={cn(motifActionClass, "w-full")} disabled={mutation.isPending}>
        {mutation.isPending ? "Menyimpan…" : "Simpan ukuran"}
      </Button>}
      {variant && <Button type="button" variant="ghost"
        className={cn(motifActionClass, "w-full text-destructive")} disabled={mutation.isPending}
        onClick={() => { setDeleting(true); setValidation(""); mutation.reset(); }}>
        <Trash2 aria-hidden="true" />Hapus ukuran
      </Button>}
    </form>
    <PendingNotice pending={mutation.isPending} label="Menyimpan ukuran…" className="mt-3" />
    {(validation || mutation.isError) && <p role="alert" className="mt-3 text-sm text-destructive">{validation || mutation.error?.message}</p>}
  </InventorySheet>;
}
