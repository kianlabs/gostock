import { useDraftGuard } from "@/lib/use-draft-guard";
import { inventoryInteger, readMotifDraft, type MotifDraft } from "@/components/inventory/motif-draft";
import { MotifPoster } from "@/components/inventory/motif-fields";
import { SingleMotifFields } from "@/components/inventory/single-motif-fields";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { formatRupiah } from "./catalog-format";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { createProduct, productForm, ProductValidationError, productsQueryKey, type ProductInput } from "@/api/products";
import { generateRequestKey, InventoryRequestError, inventoryRequest, isInventoryConflict } from "@/api/inventory";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import type { Product } from "@/types/product";
import { CatalogBackButton } from "./catalog-ui";

interface AddModelScreenProps {
  product?: Product;
  backLink: CatalogLink;
  enterFrom?: "left" | "right";
  onSaved: (product: Product) => void;
  onCheckCatalog: () => void;
}

const inputClass = "h-[52px] w-full rounded-search bg-secondary px-4 text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring aria-invalid:outline-1 aria-invalid:outline-destructive disabled:opacity-60";

export function AddModelScreen({ product, backLink, enterFrom, onSaved, onCheckCatalog }: AddModelScreenProps) {
  const id = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [baseline] = useState(() => product && ({ name: product.name, price: product.price, image_url: product.image_url }));
  const [name, setName] = useState(product?.name ?? "");
  const [price, setPrice] = useState(product ? String(product.price) : "");
  const [photo, setPhoto] = useState<File>();
  const [includeStock, setIncludeStock] = useState(false);
  const [motif, setMotif] = useState<MotifDraft>({ id: 0, variants: [], name: "", customSizes: false });
  const [review, setReview] = useState<ProductInput>();
  const initial = readMotifDraft(motif, null);
  const [showErrors, setShowErrors] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; price?: string }>({});
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async ({ input, key }: { input: ProductInput; key: string }) => {
      if (!product) return createProduct(input, key);
      await inventoryRequest(`/api/products/${product.id}`, { method: "PATCH", ...productForm(input, baseline) });
      return { ...product, name: input.name, price: input.price };
    },
    retry: false,
    networkMode: "always",
    onSuccess: (saved) => {
      if (!product) {
        queryClient.setQueryData<Product[]>(productsQueryKey, (current) => {
          if (!current || current.some((entry) => entry.id === saved.id)) return current;
          return [...current, saved];
        });
      }
      void queryClient.invalidateQueries({ queryKey: productsQueryKey });
    },
    onSettled: () => { submitting.current = false; },
  });
  const knownFailure = mutation.error instanceof ProductValidationError ||
    (mutation.error instanceof InventoryRequestError && mutation.error.status >= 400 && mutation.error.status < 500 && mutation.error.status !== 408);
  const uncertain = mutation.isError && !knownFailure;
  const conflict = isInventoryConflict(mutation.error);
  const locked = mutation.isPending || uncertain || conflict;
  const dirty = !!photo || includeStock || !!motif.name || motif.variants.length > 0 || name !== (baseline?.name ?? "") || price !== String(baseline?.price ?? "");
  const releaseDraft = useDraftGuard(dirty, locked
    ? "Penyimpanan belum terkonfirmasi. Jika keluar, periksa katalog sebelum menyimpan lagi. Tetap keluar?"
    : undefined);

  function save(input: ProductInput, key = generateRequestKey()) {
    if (submitting.current) return;
    submitting.current = true;
    mutation.mutate({ input, key }, {
      onSuccess: (saved) => { releaseDraft(); onSaved(saved); },
      onError: () => setReview(undefined),
    });
  }

  function retryCreate() {
    if (!product && uncertain && mutation.variables) {
      save(mutation.variables.input, mutation.variables.key);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || locked || review) return;
    setShowErrors(true);

    const cleanName = name.trim();
    const amount = parsePrice(price);
    const priceError = validatePriceError(price, amount);
    const nextErrors = {
      name: cleanName ? undefined : "Masukkan nama model.",
      price: priceError,
    };
    setErrors(nextErrors);
    if (nextErrors.name) nameRef.current?.focus();
    else if (nextErrors.price) priceRef.current?.focus();
    if (!cleanName || amount === undefined) return;

    const input = { name: cleanName, price: amount, photo };
    if (!includeStock) {
      if ((motif.name || motif.variants.length) && !window.confirm("Simpan model tanpa isian stok awal tadi?")) return;
      return save(input);
    }
    if (initial.error) {
      const form = event.currentTarget;
      requestAnimationFrame(() => form.querySelector('[role="alert"]')?.scrollIntoView({ block: "center" }));
      return;
    }
    setReview({ ...input, initial_motif: { name: motif.name.trim(), variants: initial.variants } });
  }

  return (
    <AppLayout
      enterFrom={enterFrom}
      mainClassName="px-5 pt-[max(20px,env(safe-area-inset-top,0px))]"
      footer={
        <div className="app-bottom bottom-[max(30px,env(safe-area-inset-bottom,0px))] px-5">
          {uncertain && !product ? (
            <div className="grid grid-cols-2 gap-2 rounded-action-bar bg-background p-1">
              <Button variant="secondary" className="h-12 rounded-full" onClick={onCheckCatalog}>Periksa katalog</Button>
              <Button className="h-12 rounded-full" onClick={retryCreate}>Coba lagi</Button>
            </div>
          ) : uncertain || conflict ? (
            <Button type="button" className="h-[52px] w-full rounded-(--radius-action) text-base font-semibold" onClick={onCheckCatalog}>
              Periksa katalog
            </Button>
          ) : (
            <Button type="submit" form={id} disabled={mutation.isPending} className="h-[52px] w-full rounded-(--radius-action) text-base font-semibold">
              {mutation.isPending ? "Menyimpan…" : includeStock ? "Periksa stok awal" : "Simpan model"}
            </Button>
          )}
        </div>
      }
    >
      <header className="-ml-1 flex items-center gap-3">
        <CatalogBackButton label="Kembali ke Stok barang" link={mutation.isPending ? undefined : backLink} />
        <h1 className="text-2xl leading-[31px] font-semibold tracking-[-0.025em]">{product ? "Edit model" : "Tambah model"}</h1>
      </header>
      <form id={id} onSubmit={submit} noValidate aria-busy={mutation.isPending} className="mt-6 space-y-5">
        <div>
          <label htmlFor={`${id}-name`} className="mb-2 block text-muted-foreground">Nama model</label>
          <input id={`${id}-name`} ref={nameRef} name="name" maxLength={120} required autoComplete="off" disabled={locked}
            className={inputClass} value={name} placeholder="Masukkan nama model"
            aria-invalid={!!errors.name} aria-describedby={errors.name ? `${id}-name-error` : undefined}
            onChange={(event) => { setName(event.currentTarget.value); setErrors((current) => ({ ...current, name: undefined })); }} />
          {errors.name && <p id={`${id}-name-error`} role="alert" className="mt-2 text-sm text-destructive">{errors.name}</p>}
        </div>
        <div>
          <label htmlFor={`${id}-price`} className="mb-2 block text-muted-foreground">Harga dasar</label>
          <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-4 flex items-center">Rp</span>
            <input id={`${id}-price`} ref={priceRef} name="price" required autoComplete="off" inputMode="numeric" disabled={locked}
              className={`${inputClass} pl-11 tabular-nums`} value={price} placeholder="70.000"
              aria-invalid={!!errors.price} aria-describedby={errors.price ? `${id}-price-error` : undefined}
              onChange={(event) => { setPrice(event.currentTarget.value); setErrors((current) => ({ ...current, price: undefined })); }} />
          </div>
          {errors.price && <p id={`${id}-price-error`} role="alert" className="mt-2 text-sm text-destructive">{errors.price}</p>}
        </div>
        <label className="block space-y-2 text-muted-foreground">
          <span>{product?.image_url ? "Ganti foto promosi model" : "Foto promosi model (opsional)"}</span>
          <input type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" disabled={locked}
            className="block min-h-11 w-full truncate text-base file:mr-2 file:min-h-11 file:rounded-full file:bg-secondary file:px-3 file:text-foreground"
            onChange={(event) => setPhoto(event.currentTarget.files?.[0])} />
          <span className="block text-xs">JPEG atau PNG, maksimal 5 MiB.</span>
        </label>
        {(photo || product?.image_url) && <MotifPoster file={photo} url={product?.image_url} className="aspect-[2/3] w-20" />}
        {!product && <fieldset disabled={locked} className="space-y-4 border-t pt-3">
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" className="size-5 shrink-0 accent-info" checked={includeStock}
              onChange={(event) => setIncludeStock(event.target.checked)} />
            <span className="font-semibold">Isi stok awal satu motif</span>
          </label>
          {includeStock ? <>
            <p className="text-sm text-muted-foreground">Pilih satu atau beberapa ukuran. Foto model juga dipakai untuk motif ini.</p>
            <SingleMotifFields row={motif} onChange={setMotif} price={parsePrice(price) ?? 0}
              error={showErrors ? initial.error : undefined} />
          </> : <p className="text-sm text-muted-foreground">
            Model disimpan tanpa stok. Setelah itu, tambahkan satu atau banyak motif beserta jumlahnya.
          </p>}
        </fieldset>}
      </form>
      {review?.initial_motif && <InventorySheet title="Periksa stok awal" dismissible={!mutation.isPending} onClose={() => setReview(undefined)}>
        <p className="wrap-anywhere font-semibold">{review.name} · {review.initial_motif.name || "Nama motif otomatis"}</p>
        <ul className="my-3 divide-y rounded-search bg-background px-3 text-sm">
          {review.initial_motif.variants.map((variant) => <li key={variant.size} className="py-3 wrap-anywhere">
            {variant.size} · {variant.stock} pcs · {formatRupiah(variant.price ?? review.price)}
          </li>)}
        </ul>
        <p className="text-sm text-muted-foreground">Pastikan {initial.stock} pcs sudah tiba dan dihitung.</p>
        <Button className="mt-4 h-12 w-full rounded-full" disabled={mutation.isPending} onClick={() => save(review)}>
          {mutation.isPending ? "Menyimpan…" : "Simpan model dan stok"}
        </Button>
      </InventorySheet>}
      {mutation.isPending && <p role="status" className="sr-only">Menyimpan model…</p>}
      {mutation.isError && <p role="alert" className="mt-4 rounded-search bg-card p-3 text-sm text-destructive">
        {uncertain ? "Galat server atau koneksi. Penyimpanan belum terkonfirmasi. Periksa katalog atau ulangi permintaan yang sama." : mutation.error.message}
      </p>}
    </AppLayout>
  );
}

function parsePrice(text: string) {
  const amount = inventoryInteger(text);
  if (amount !== undefined && amount > 0) return amount;
}

function validatePriceError(text: string, parsed: number | undefined): string | undefined {
  if (parsed !== undefined) return undefined;
  const value = text.trim();
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(value)) {
    const amount = Number(value.replaceAll(".", ""));
    if (Number.isFinite(amount) && amount > 2_000_000_000) {
      return "Harga dasar maksimal Rp2.000.000.000.";
    }
  }
  return "Masukkan harga dasar dalam rupiah, lebih dari nol.";
}
