import { useDraftGuard } from "@/lib/use-draft-guard";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { emitUndoStockToast } from "@/api/inventory-undo";
import { productsQueryKey } from "@/api/products";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { Button } from "@/components/ui/button";
import type { Motif, Product, Variant } from "@/types/product";
import { StockMotifHeader, StockMutationError, StockQuantity } from "./stock-controls";
import { formatPriceRange } from "./stock-data";
import { maxStock, stockReasons, useStockMutation, type StockChange, type StockReason } from "./stock-api";
import { inventoryInteger } from "./motif-draft";
import { InventorySheet } from "./stock-sheet";

function initialDraft(motif: Motif, initialDelta: number) {
  const delta = motif.variants.length === 1 ? initialDelta : 0;
  return Object.fromEntries(motif.variants.map((variant) => [
    variant.id,
    String(delta ? Math.min(maxStock, Math.max(variant.reserved, variant.stock + delta)) : variant.stock),
  ]));
}

export type StockAdjustMode = "add" | "reduce" | "correct";
const modeLabels = { add: "Tambah stok", reduce: "Kurangi stok", correct: "Koreksi stok" } as const;

export function StockAdjustSheet({ product, motif, initialDelta = 0, mode, onClose, onSaved }: {
  product: Product;
  motif: Motif;
  initialDelta?: number;
  mode?: StockAdjustMode;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [reloadError, setReloadError] = useState(false);
  const [baseline, setBaseline] = useState(motif.variants);
  const [draft, setDraft] = useState(() => initialDraft(motif, initialDelta));
  const [reason, setReason] = useState<StockReason>(mode === "reduce" || mode === "correct" || initialDelta < 0 ? "koreksi" : "barang_masuk");
  const releaseRef = useRef<() => void>(() => {});
  const mutation = useStockMutation(product.id, (count, receipts) => {
    releaseRef.current();
    emitUndoStockToast(queryClient, product.id, `Stok ${count} ukuran diperbarui`, receipts);
    onSaved(`Stok ${count} ukuran berhasil diperbarui.`);
  });
  const locked = mutation.pending || mutation.uncertain || mutation.conflict;
  const { changes, error, total } = prepareStockAdjustment(baseline, draft, reason, mode);

  const allowedReasons = Object.entries(stockReasons).filter(([value]) => !mode || (
    mode === "add" ? value === "barang_masuk" : mode === "correct" ? value === "koreksi" : value !== "barang_masuk"
  ));

  const releaseDraft = useDraftGuard(
    baseline.some((variant) => draft[variant.id] !== String(variant.stock)) || mutation.uncertain,
    mutation.uncertain
      ? "Hasil perubahan stok belum terkonfirmasi. Jika keluar sekarang, periksa riwayat stok sebelum mengulang. Tetap keluar?"
      : undefined,
  );
  useEffect(() => { releaseRef.current = releaseDraft; }, [releaseDraft]);

  async function reload() {
    // Konflik sudah memicu pemuatan ulang katalog. Ulangi hanya jika pemuatan gagal.
    const previous = queryClient.getQueryState(productsQueryKey);
    if (previous?.status !== "success" || previous.isInvalidated) {
      await queryClient.refetchQueries({ queryKey: productsQueryKey });
    }
    const catalog = queryClient.getQueryState<Product[]>(productsQueryKey);
    const latest = catalog?.data?.find((item) => item.id === product.id)?.motifs.find((item) => item.id === motif.id);
    if (!latest || catalog?.status !== "success" || catalog.isInvalidated) {
      setReloadError(true);
      return;
    }
    setReloadError(false);
    setBaseline(latest.variants);
    setDraft(initialDraft(latest, 0));
    mutation.reset();
  }

  return (
    <InventorySheet title={mode ? modeLabels[mode] : "Atur stok"} onClose={onClose} beforeClose={releaseDraft.confirmDiscard} dismissible={!mutation.pending}>
      <form className="mt-7" aria-busy={mutation.pending} onSubmit={(event) => {
        event.preventDefault();
        if (mutation.uncertain) mutation.retry();
        else if (!error && !mutation.conflict) mutation.save({ reason, changes });
      }}>
        <div className="px-3"><StockMotifHeader motif={motif} modelName={product.name} showModelOnly={product.motifs.length === 1} modelPhoto={product.motifs.length === 1 ? product.image_url : undefined} description={formatPriceRange(motif, product.price)} /></div>
        <p className="mb-2 text-right text-sm text-muted-foreground">Ubah jumlah fisik</p>
        <ul className="divide-y divide-border overflow-hidden rounded-search bg-secondary">
          {baseline.map((variant) => (
            <li key={variant.id} className="flex min-h-[69px] flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2">
              <div className="min-w-0 wrap-anywhere">
                <p className="text-sm font-semibold">Ukuran {variant.size}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  <span className={variant.available ? "text-ready" : "text-destructive"}>{catalogNumber.format(variant.available)} ready</span>
                  {" · "}<span className={variant.reserved ? "text-keep" : undefined}>{catalogNumber.format(variant.reserved)} keep</span>
                </p>
              </div>
              <StockQuantity label={`stok fisik ${variant.size}`} min={mode === "add" ? variant.stock : variant.reserved} max={mode === "reduce" ? variant.stock : Math.max(maxStock, variant.stock)} value={draft[variant.id]} disabled={locked} onChange={(value) => {
                setDraft((previous) => ({ ...previous, [variant.id]: value }));
                mutation.reset();
              }} />
            </li>
          ))}
        </ul>
        {allowedReasons.length > 1 && <label className="mt-3 grid gap-1 text-sm text-muted-foreground">
          Alasan perubahan
          <select className="h-11 w-full rounded-search bg-secondary px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-45" value={reason} disabled={locked} onChange={(event) => {
            setReason(event.currentTarget.value as StockReason);
            mutation.reset();
          }}>
            {allowedReasons.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>}
        <div className="mt-4 flex justify-between border-t border-border px-0 pt-2 pr-8 text-sm text-muted-foreground">
          <span>Total stok fisik (pcs)</span>
          <output className="text-lg font-semibold tabular-nums text-foreground"><span className="app-count" key={total}>{error ? "—" : catalogNumber.format(total)}</span></output>
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        {reloadError && <p role="alert" className="mt-2 text-sm text-destructive">Stok terbaru gagal dimuat. Coba lagi.</p>}
        <StockMutationError error={mutation.error} uncertain={mutation.uncertain} pending={mutation.pending} pendingLabel="Menyimpan stok…" />
        <div className="mt-6 grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className="h-11 rounded-full" disabled={mutation.pending} onClick={() => { void releaseDraft.confirmDiscard().then((approved) => { if (approved) onClose(); }); }}>Batal</Button>
          {mutation.conflict ? (
            <Button type="button" className="h-11 rounded-full" onClick={(event) => { event.preventDefault(); void reload(); }}>Muat ulang stok</Button>
          ) : (
            <Button type="submit" className="h-11 rounded-full" disabled={mutation.pending || (!mutation.uncertain && (!!error || !changes.length))}>
              {mutation.pending ? "Menyimpan…" : mutation.uncertain ? "Coba lagi" : "Simpan perubahan"}
            </Button>
          )}
        </div>
      </form>
    </InventorySheet>
  );
}


function prepareStockAdjustment(variants: readonly Variant[], draft: Record<number, string>, reason: StockReason, mode?: StockAdjustMode) {
  let total = 0;
  const changes: StockChange[] = [];
  for (const variant of variants) {
    const raw = draft[variant.id]?.trim() ?? "";
    const quantity = inventoryInteger(raw);
    if (quantity === undefined) {
      const numeric = Number(raw.replaceAll(".", ""));
      if (/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(raw) && Number.isFinite(numeric) && numeric > maxStock) {
        return { changes, total, error: `Stok ${variant.size} melebihi batas maksimal (${catalogNumber.format(maxStock)}).` };
      }
      return { changes, total, error: `Stok ${variant.size} harus berupa bilangan bulat nonnegatif.` };
    }
    if (quantity < variant.reserved) {
      return { changes, total, error: `Stok ${variant.size} minimal sebesar Keep (${variant.reserved}).` };
    }
    if (quantity > maxStock && quantity !== variant.stock) {
      return { changes, total, error: `Stok ${variant.size} melebihi batas maksimal (${catalogNumber.format(maxStock)}).` };
    }
    total += quantity;
    const delta = quantity - variant.stock;
    if (!delta) continue;
    if (reason === "barang_masuk" && delta < 0) return { changes, total, error: "Barang masuk hanya bisa menambah stok fisik." };
    if ((mode === "reduce" || reason === "rusak" || reason === "retur_supplier") && delta > 0) {
      return { changes, total, error: "Jumlah fisik baru harus lebih rendah untuk pengurangan stok." };
    }
    changes.push({
      variant_id: variant.id,
      quantity: reason === "barang_masuk" ? delta : quantity,
      expected_physical: variant.stock,
      expected_size: variant.size,
    });
  }
  return { changes, total };
}
