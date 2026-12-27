import { PackagePlus } from "lucide-react";
import { useState } from "react";
import { CatalogPhoto } from "@/components/catalog/catalog-photo";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { StockAdjustSheet } from "@/components/inventory/stock-adjust-sheet";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { StockQuantity } from "@/components/inventory/stock-controls";
import { QuantityValue } from "@/components/layout/inset-ui";
import { actionClass, fieldClass, Field } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { useDraftGuard } from "@/lib/use-draft-guard";
import type { Motif, Product, Variant } from "@/types/product";
import { evaluateOrderQuantity } from "./order-quantity";

export type OrderDraft = Record<number, number>;

export interface OrderPickerView {
  productId?: number;
  search: string;
  readyOnly: boolean;
}

function AddStockButton({ label, onClick, className = "" }: { label: string; onClick: () => void; className?: string }) {
  return <Button type="button" variant="secondary" className={`h-11 rounded-search px-3 text-xs ${className}`}
    aria-label={`Tambah stok ${label}`} onClick={onClick}>
    <PackagePlus aria-hidden="true" className="size-4" />Tambah stok
  </Button>;
}

export function OrderPicker({ products, selection, onChange, initialProduct, initialMotif, view, onViewChange }: {
  products: Product[];
  selection: OrderDraft;
  onChange: (selection: OrderDraft) => void;
  initialProduct?: number;
  initialMotif?: number;
  view?: OrderPickerView;
  onViewChange?: (view: OrderPickerView) => void;
}) {
  const [localProductId, setLocalProduct] = useState(initialProduct ?? products[0]?.id ?? 0);
  const [localSearch, setLocalSearch] = useState("");
  const [localReadyOnly, setLocalReadyOnly] = useState(true);
  const [editing, setEditing] = useState<number | undefined>(initialMotif);
  const [restocking, setRestocking] = useState<number>();
  const [editingText, setEditingText] = useState<Record<number, string>>({});
  const [limitNotice, setLimitNotice] = useState<{ variantId: number; message: string }>();
  const productId = view?.productId ?? localProductId;
  const search = view?.search ?? localSearch;
  const readyOnly = view?.readyOnly ?? localReadyOnly;
  const setProduct = (next: number) => {
    setLocalProduct(next);
    setLimitNotice(undefined);
    onViewChange?.({ productId: next, search: "", readyOnly });
  };
  const setSearch = (next: string) => {
    setLocalSearch(next);
    onViewChange?.({ productId: view?.productId ?? localProductId, search: next, readyOnly });
  };
  const setReadyOnly = (next: boolean) => {
    setLocalReadyOnly(next);
    onViewChange?.({ productId: view?.productId ?? localProductId, search, readyOnly: next });
  };
  const product = products.find(({ id }) => id === productId) ?? products[0];
  const only = product?.motifs.length === 1 ? product.motifs[0] : undefined;
  const singlePhoto = only?.thumbnail_url || only?.image_url || product?.image_url;
  const motifs = product?.motifs.filter((motif) =>
    motif.name.toLocaleLowerCase("id-ID").includes(search.trim().toLocaleLowerCase("id-ID")) &&
    (!readyOnly || motif.variants.some((variant) => variant.available > 0 || selection[variant.id] > 0))) ?? [];
  const motif = product?.motifs.find(({ id }) => id === editing);
  const restockMotif = product?.motifs.find(({ id }) => id === restocking);
  const limitMotif = limitNotice && product?.motifs.find(({ variants }) => variants.some(({ id }) => id === limitNotice.variantId));
  const hiddenMatches = readyOnly && !!search.trim() && !!product?.motifs.some(({ name }) =>
    name.toLocaleLowerCase("id-ID").includes(search.trim().toLocaleLowerCase("id-ID")));
  const currentVariantIds = new Set(product?.motifs.flatMap((m) => m.variants.map((v) => v.id)) ?? []);
  const otherModelPieces = Object.entries(selection).reduce((sum, [id, qty]) => (qty > 0 && !currentVariantIds.has(Number(id)) ? sum + qty : sum), 0);

  function clearEditingText(variantId: number) {
    setEditingText((previous) => {
      if (!(variantId in previous)) return previous;
      const next = { ...previous };
      delete next[variantId];
      return next;
    });
  }

  function changeQuantity(variant: Variant, raw: string, itemLabel: string) {
    const currentValid = selection[variant.id] ?? 0;
    const result = evaluateOrderQuantity(raw, currentValid, variant.available, itemLabel);
    if (result.draftText !== undefined) {
      setEditingText((previous) => ({ ...previous, [variant.id]: result.draftText! }));
      if (limitNotice?.variantId === variant.id) setLimitNotice(undefined);
      return;
    }
    clearEditingText(variant.id);
    if (result.accepted) {
      if (limitNotice?.variantId === variant.id) setLimitNotice(undefined);
      onChange({ ...selection, [variant.id]: result.nextQuantity });
    } else if (result.limitMessage) {
      setLimitNotice({ variantId: variant.id, message: result.limitMessage });
    }
  }

  function blurQuantity(variant: Variant) {
    if (editingText[variant.id] === "") {
      clearEditingText(variant.id);
      if ((selection[variant.id] ?? 0) !== 0) onChange({ ...selection, [variant.id]: 0 });
    }
  }

  function emptySelection() {
    if (!product) return <CatalogState status={{
      kind: "empty", message: "Catat barang yang sudah tiba sebelum membuat pesanan.",
      action: { label: "Tambah produk", onClick: () => { window.location.hash = "/stok/tambah-model"; } },
    }} />;
    if (!product.motifs.length) return <CatalogState status={{
      kind: "empty", message: "Belum ada stok awal untuk model ini. Pilih model lain atau isi stok.",
      action: { label: "Isi stok awal", onClick: () => { window.location.hash = `/stok/${product.id}?aksi=single`; } },
    }} />;
    if (hiddenMatches) return <CatalogState status={{
      kind: "empty", message: "Motif ini terdaftar, tetapi stoknya habis atau sedang di-keep.",
      action: { label: "Tampilkan motif habis", onClick: () => setReadyOnly(false) },
    }} />;
    if (search.trim()) return <CatalogState status={{
      kind: "empty", message: "Tidak ada motif yang cocok dengan pencarian dan filter.",
      action: { label: "Hapus pencarian", onClick: () => setSearch("") },
    }} />;
    return <CatalogState status={{
      kind: "empty", message: "Semua stok model ini habis atau sedang di-keep.",
      action: { label: "Lihat semua stok", onClick: () => setReadyOnly(false) },
    }} />;
  }

  return <>
    <Field label="Model produk"><select className={fieldClass} value={product?.id ?? ""} onChange={(event) => {
      setProduct(Number(event.currentTarget.value)); setEditing(undefined);
    }}>
      {!products.length && <option value="">Belum ada model</option>}
      {products.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
    </select></Field>
    {otherModelPieces > 0 && <p role="status" className="mt-2 rounded-search bg-card px-3 py-2 text-xs text-info">
      {otherModelPieces} pcs sudah dipilih dari model lain.
    </p>}
    {limitNotice && <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-search bg-destructive/10 px-3 py-2">
      <p role="alert" className="text-sm text-destructive">{limitNotice.message}</p>
      {limitMotif && <AddStockButton label={limitMotif.name} onClick={() => { setLimitNotice(undefined); setRestocking(limitMotif.id); }} />}
    </div>}
    {!only && !!product?.motifs.length && <div className="mt-3 grid grid-cols-[1fr_auto] gap-2 border-b pb-3">
      <CatalogSearch label="Cari motif" search={{ value: search, onChange: setSearch }} />
      <Button variant="secondary" className={actionClass} aria-pressed={readyOnly} onClick={() => setReadyOnly(!readyOnly)}>
        {readyOnly ? "Ready saja" : "Semua stok"}
      </Button>
    </div>}
    {only && product ? <div className="mt-4 rounded-motif bg-card p-3">
      <div className="flex items-center gap-3">
        <div className="w-20 shrink-0">
          <CatalogPhoto photo={singlePhoto ? { src: singlePhoto, alt: product.name } : undefined} placeholder="Foto produk" className="rounded-photo" />
        </div>
        <p className="font-semibold wrap-anywhere">{product.name}</p>
      </div>
      {only.variants.length ? <ul className="mt-3 divide-y">
        {only.variants.map((variant) => {
          const chosen = selection[variant.id] ?? 0;
          return <li key={variant.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div><p className="text-[15px] font-semibold text-foreground">{variant.size}</p>
              <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground tabular-nums">
                <span>{formatRupiah(variant.price)}</span>
                <QuantityValue value={catalogNumber.format(variant.available)} unit="ready" scale="order" tone={variant.available > 0 ? "ready" : "destructive"} />
              </p>
            </div>
            {!variant.available && !chosen ? <AddStockButton label={`${product.name} ${variant.size}`} onClick={() => setRestocking(only.id)} /> :
              <StockQuantity label={`Jumlah ${variant.size}`} min={0} max={variant.available}
                value={editingText[variant.id] ?? String(chosen)}
                onChange={(raw) => changeQuantity(variant, raw, `${product.name} ${variant.size}`)}
                onBlur={() => blurQuantity(variant)} />}
          </li>;
        })}
      </ul> : <CatalogState status={{
        kind: "empty", message: "Produk ini belum memiliki ukuran. Pilih produk lain atau tambahkan ukuran.",
        action: { label: "Kelola ukuran", onClick: () => { window.location.hash = `/stok/${product.id}/motif/${only.id}?aksi=edit-motif`; } },
      }} />}
    </div> : motifs.length ? <ul aria-label="Pilihan barang" className="mt-4 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {motifs.map((item) => {
        const single = item.variants.length === 1 ? item.variants[0] : undefined;
        const ready = item.variants.reduce((sum, variant) => sum + variant.available, 0);
        const chosen = item.variants.reduce((sum, variant) => sum + (selection[variant.id] ?? 0), 0);
        const image = item.thumbnail_url || item.image_url;
        const price = Math.min(...item.variants.map((variant) => variant.price));
        return <li key={item.id} className="min-w-0">
          <CatalogPhoto photo={image ? { src: image, alt: item.name } : undefined} placeholder="Foto motif" className="rounded-photo" />
          <div className="mx-1 mt-2 border-b pb-2 text-sm text-muted-foreground min-[380px]:mx-3">
            <p className="font-semibold text-base text-foreground wrap-anywhere">{item.name}</p>
            <p>{Number.isFinite(price) ? formatRupiah(price) : "—"}</p>
            <p className="wrap-anywhere text-xs">{item.variants.length ? `${single ? "" : "Ukuran "}${item.variants.map((variant) => variant.size).join(", ")}` : "Belum ada ukuran"}</p>
            <div className="mt-1">
              {ready > 0
                ? <QuantityValue value={catalogNumber.format(ready)} unit="pcs ready" scale="order" tone="ready" />
                : <span className="text-sm font-semibold text-destructive">Habis</span>}
            </div>
          </div>
          {!ready && !chosen && item.variants.length ? <AddStockButton label={item.name} className="mx-auto mt-1 flex w-full min-[380px]:w-[calc(100%-24px)]"
            onClick={() => setRestocking(item.id)} /> : single ? <div className="mt-1 flex justify-center max-[360px]:[&>div]:gap-0">
            <StockQuantity label={`Jumlah ${item.name} ${single.size}`} min={0} max={single.available}
              value={editingText[single.id] ?? String(chosen)}
              onChange={(raw) => changeQuantity(single, raw, `${item.name} ${single.size}`)}
              onBlur={() => blurQuantity(single)} />
          </div> : <Button className="mx-auto mt-1 flex h-11 w-full rounded-search text-xs min-[380px]:w-[calc(100%-24px)]"
            aria-label={`Pilih ukuran ${item.name}`} disabled={!ready && !chosen} onClick={() => setEditing(item.id)}>
            {chosen ? `${chosen} pcs dipilih` : "Pilih ukuran"}
          </Button>}
        </li>;
      })}
    </ul> : <div className="mt-4">{emptySelection()}</div>}
    {!only && product && motif && <OrderSizes key={motif.id} motif={motif} modelName={product.name} selection={selection}
      onRestock={() => setRestocking(motif.id)} onClose={() => setEditing(undefined)} onSave={(values) => { onChange({ ...selection, ...values }); setEditing(undefined); }} />}
    {/* Panel stok ditumpuk di atas pilihan ukuran agar isian pesanan tidak hilang. */}
    {product && restockMotif && <StockAdjustSheet key={`restock-${restockMotif.id}`} product={product} motif={restockMotif} mode="add"
      onClose={() => setRestocking(undefined)} onSaved={() => setRestocking(undefined)} />}
  </>;
}

function OrderSizes({ motif, modelName, selection, onRestock, onClose, onSave }: {
  motif: Motif;
  modelName: string;
  selection: OrderDraft;
  onRestock: () => void;
  onClose: () => void;
  onSave: (draft: OrderDraft) => void;
}) {
  const [draft, setDraft] = useState<Record<number, number>>(
    () => Object.fromEntries(motif.variants.map(({ id }) => [id, selection[id] ?? 0])),
  );
  const [editingText, setEditingText] = useState<Record<number, string>>({});
  const [limitNotice, setLimitNotice] = useState<{ variantId: number; message: string }>();
  const dirty = motif.variants.some(({ id }) => (draft[id] ?? 0) !== (selection[id] ?? 0));
  const draftGuard = useDraftGuard(dirty);
  const quantityFor = (id: number) => draft[id] ?? 0;

  function clearEditingText(variantId: number) {
    setEditingText((previous) => {
      if (!(variantId in previous)) return previous;
      const next = { ...previous };
      delete next[variantId];
      return next;
    });
  }

  function changeVariant(variant: Variant, raw: string) {
    const currentValid = quantityFor(variant.id);
    const result = evaluateOrderQuantity(raw, currentValid, variant.available, `Ukuran ${variant.size}`);
    if (result.draftText !== undefined) {
      setEditingText((previous) => ({ ...previous, [variant.id]: result.draftText! }));
      if (limitNotice?.variantId === variant.id) setLimitNotice(undefined);
      return;
    }
    clearEditingText(variant.id);
    if (result.accepted) {
      if (limitNotice?.variantId === variant.id) setLimitNotice(undefined);
      setDraft((previous) => ({ ...previous, [variant.id]: result.nextQuantity }));
    } else if (result.limitMessage) {
      setLimitNotice({ variantId: variant.id, message: result.limitMessage });
    }
  }

  function blurVariant(variant: Variant) {
    if (editingText[variant.id] === "") {
      clearEditingText(variant.id);
      setDraft((previous) => ({ ...previous, [variant.id]: 0 }));
    }
  }

  return <InventorySheet title={`${modelName} · ${motif.name}`} onClose={onClose}
    beforeClose={draftGuard.confirmDiscard}>
    <ul className="mt-4 divide-y divide-border rounded-search bg-secondary px-3">
      {motif.variants.map((variant) => <li key={variant.id} className="flex min-h-[68px] flex-wrap items-center justify-between gap-2 py-2">
        <div>
          <p className="font-semibold">Ukuran {variant.size}</p>
          <p className="text-xs text-muted-foreground">{formatRupiah(variant.price)} · <span className="text-ready">Tersedia {variant.available} pcs</span></p>
        </div>
        {!variant.available && !quantityFor(variant.id) ? <AddStockButton label={`ukuran ${variant.size}`} className="bg-card" onClick={onRestock} /> :
          <StockQuantity label={`Jumlah ${variant.size}`} min={0} max={variant.available}
            value={editingText[variant.id] ?? String(quantityFor(variant.id))}
            onChange={(value) => changeVariant(variant, value)}
            onBlur={() => blurVariant(variant)} />}
      </li>)}
    </ul>
    {limitNotice && <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <p role="alert" className="text-sm text-destructive">{limitNotice.message}</p>
      <AddStockButton label={motif.name} onClick={() => { setLimitNotice(undefined); onRestock(); }} />
    </div>}
    <Button className={`mt-4 w-full ${actionClass}`}
      onClick={() => onSave(Object.fromEntries(motif.variants.map(({ id }) => [id, editingText[id] === "" ? 0 : quantityFor(id)])))}>
      Simpan pilihan ukuran
    </Button>
  </InventorySheet>;
}
