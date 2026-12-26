import { confirmDiscardDraft, useDraftGuard } from "@/lib/use-draft-guard";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { emitUndoStockToast } from "@/api/inventory-undo";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { CatalogBackButton, CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { cn } from "@/lib/utils";
import type { Product, Variant } from "@/types/product";
import { RestockFillSheet } from "./restock-fill-sheet";
import { maxStock, maxStockChanges, useStockMutation } from "./stock-api";
import { StockMotifHeader, StockMutationError, StockQuantity } from "./stock-controls";
import { summarizeStock } from "./stock-data";
import { inventoryInteger } from "./motif-draft";
import { InventorySheet } from "./stock-sheet";

type RestockFilter = "all" | "unfilled" | "out";
type RestockMode = "Ringkas" | "Detail";
type RestockDraft = Record<number, { size: string; value: string }>;

interface RestockScreenProps {
  products: readonly Product[];
  initialProductId?: number;
  onCreate: () => void;
  onFirstStock: (id: number) => void;
  backLink: CatalogLink;
  onSaved: (message: string, productId: number) => void;
}

export function RestockScreen({ products, initialProductId, onCreate, onFirstStock, backLink, onSaved }: RestockScreenProps) {
  const [productId, setProductId] = useState(initialProductId);
  const product = products.find(({ id }) => id === productId) ?? products[0];

  return (
    <AppLayout mainClassName="pt-[max(16px,env(safe-area-inset-top,0px))]" footer={null}>
      <header className="flex items-start gap-3">
        <CatalogBackButton label="Kembali ke stok" link={backLink} />
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Restock barang</h1>
          <p className="mt-1 text-sm text-muted-foreground">Masukkan tambahan pcs untuk satu atau banyak motif.</p>
        </div>
      </header>
      <label className="mt-1 grid gap-0.5 text-sm text-muted-foreground">
        Model produk
        <select className="h-11 w-full rounded-search bg-secondary px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-45" value={product?.id ?? ""} onChange={(event) => { const value = Number(event.currentTarget.value); void confirmDiscardDraft().then((approved) => { if (approved) setProductId(value); }); }} disabled={products.length === 0}>
          {products.length === 0 && <option value="">Belum ada model</option>}
          {products.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
        </select>
      </label>
      {product?.motifs.length ? <RestockForm key={product.id} product={product} onSaved={onSaved} /> : (
        <div className="mt-3"><CatalogState status={{ kind: "empty",
          message: product ? "Model ini belum punya motif. Tambahkan motif dan stok awal sebelum restock." : "Tambahkan model dan motif sebelum restock.",
          action: product ? { label: "Tambah motif", onClick: () => onFirstStock(product.id) } : { label: "Tambah model", onClick: onCreate },
        }} /></div>
      )}
    </AppLayout>
  );
}

function RestockForm({ product, onSaved }: { product: Product; onSaved: RestockScreenProps["onSaved"] }) {
  const [draft, setDraft] = useState<RestockDraft>({});
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<RestockMode>("Detail");
  const [filter, setFilter] = useState<RestockFilter>("all");
  const [unfilled, setUnfilled] = useState<Set<number>>();
  const [sheet, setSheet] = useState<"fill" | "confirm">();
  const [counted, setCounted] = useState(false);
  const [completed, setCompleted] = useState(false);
  const formId = useId();
  const queryClient = useQueryClient();
  const releaseRef = useRef(() => {});
  const mutation = useStockMutation(product.id, (count, receipts) => {
    setCompleted(true);
    setSheet(undefined);
    releaseRef.current();
    emitUndoStockToast(queryClient, product.id, `Restock ${count} ukuran disimpan`, receipts);
    onSaved(`Restock ${count} ukuran berhasil disimpan.`, product.id);
  });
  const releaseDraft = useDraftGuard(
    Object.values(draft).some((entry) => entry.value !== "0") || mutation.uncertain,
    mutation.uncertain
      ? "Hasil restock belum terkonfirmasi. Jika keluar sekarang, periksa riwayat stok sebelum mengulang. Tetap keluar?"
      : undefined,
  );
  useEffect(() => { releaseRef.current = releaseDraft; }, [releaseDraft]);
  const entries = product.motifs.map((motif) => ({
    motif,
    summary: summarizeStock(motif),
    changes: motif.variants.flatMap((variant) => {
      const quantity = inventoryInteger(draft[variant.id]?.value ?? "0");
      return quantity && quantity <= maxStock - variant.stock ? [{ variant_id: variant.id, quantity, expected_size: variant.size }] : [];
    }),
  }));
  const changes = entries.flatMap((entry) => entry.changes);
  const filled = entries.filter((entry) => entry.changes.length > 0);
  const total = changes.reduce((sum, change) => sum + change.quantity, 0);
  const sizes = new Map(product.motifs.flatMap(({ variants }) => variants.map(({ id, size }) => [id, size] as const)));
  const stale = Object.entries(draft).filter(([id, entry]) => sizes.get(Number(id)) !== entry.size);
  const invalid = stale.length > 0 || product.motifs.some(({ variants }) => variants.some((variant) => !isRestockQuantityValid(draft, variant)));
  const query = search.trim().toLocaleLowerCase("id-ID");
  const visible = entries.length === 1 ? entries : entries.filter(({ motif, summary }) => motif.name.toLocaleLowerCase("id-ID").includes(query) &&
    (filter === "all" || (filter === "unfilled" ? unfilled?.has(motif.id) : summary.ready === 0)));
  const maxReached = changes.length > maxStockChanges;

  function setNumbers(values: Record<number, string>) {
    const next = { ...draft };
    for (const [key, value] of Object.entries(values)) {
      const id = Number(key);
      const size = sizes.get(id);
      if (size) next[id] = { size, value };
    }
    setDraft(next);
    mutation.reset();
  }

  function closeSheet() {
    setSheet(undefined);
    setCounted(false);
    if (mutation.conflict) mutation.reset();
  }

  return (
    <>
      {entries.length > 1 && <>
        <CatalogSearch label="Cari motif" search={{ value: search, onChange: setSearch }} className="mt-3" />
        <div className="mt-6 flex justify-between px-3 text-xs">
          <p role="status">{filled.length} dari {entries.length} motif diisi</p>
          <p className="text-muted-foreground">Keep tetap aman</p>
        </div>
        <div className="mt-8 flex gap-2">
          <div role="group" aria-label="Mode restock" className="grid min-w-0 flex-1 grid-cols-2 gap-1 rounded-lg border border-border bg-card p-1">
            {(["Ringkas", "Detail"] as const).map((choice) => (
              <Button key={choice} type="button" variant={mode === choice ? "default" : "ghost"} aria-pressed={mode === choice} className="h-11 rounded-search text-xs" onClick={() => setMode(choice)}>
                {choice}
              </Button>
            ))}
          </div>
          <Button type="button" variant="secondary" className="h-11 self-center rounded-search border border-border bg-card text-xs" disabled={!visible.length || mutation.uncertain} onClick={() => setSheet("fill")}>Isi massal</Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1" role="group" aria-label="Filter restock">
          {([{ value: "all", label: `Semua (${entries.length})` }, { value: "unfilled", label: "Belum diisi" }, { value: "out", label: "Stok habis" }] as const).map(({ value, label }) => (
            <Button type="button" key={value} variant={filter === value ? "default" : "secondary"} aria-pressed={filter === value} className="h-11 rounded-search text-xs" onClick={() => {
              // Pertahankan baris saat pengguna mengetik jumlah beberapa digit.
              if (value === "unfilled") setUnfilled(new Set(entries.filter((item) => !item.changes.length).map((item) => item.motif.id)));
              setFilter(value);
            }}>{label}</Button>
          ))}
        </div>
      </>}
      {visible.length ? (
        <ul className="mt-3 divide-y divide-border">
          {visible.map(({ motif, summary }) => (
            <li key={motif.id} className="px-0 py-3">
              <div className="px-3">
                <StockMotifHeader motif={motif} modelName={product.name} description={<>
                  Fisik {catalogNumber.format(summary.physical)} · <span className="text-keep">Keep {catalogNumber.format(summary.keep)}</span> · <span className="text-ready">Ready {catalogNumber.format(summary.ready)}</span>
                </>} />
              </div>
              <ul className={cn("mt-3 text-sm", mode === "Detail" ? "divide-y divide-border border-t border-border" : "rounded-search bg-card px-2")}>
                {motif.variants.length === 0 && <a className="my-2 inline-flex min-h-11 items-center text-info"
                  href={`#/stok/${product.id}/motif/${motif.id}?aksi=edit-motif`}>Kelola ukuran</a>}
                {motif.variants.map((variant) => (
                  <RestockVariant key={variant.id} motifName={motif.name} variant={variant} mode={mode} draft={draft} locked={mutation.uncertain} onChange={(value) => setNumbers({ [variant.id]: value })} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : <div className="mt-4"><CatalogState status={{ kind: "empty", message: entries.length ? "Motif tidak ditemukan pada filter ini." : "Belum ada motif untuk direstock." }} /></div>}
      {stale.length > 0 ? <div role="alert" className="mt-4 text-sm text-destructive">
        Ukuran berubah atau dihapus. Periksa lagi tambahan untuk {stale.map(([, entry]) => entry.size).join(", ")}.
        <Button type="button" className="mt-2 h-11 w-full rounded-full" disabled={mutation.uncertain} onClick={() => {
          const next = { ...draft };
          for (const [id] of stale) delete next[Number(id)];
          setDraft(next);
        }}>Kosongkan isian ukuran yang berubah</Button>
      </div> : (invalid || maxReached) && <p role="alert" className="mt-4 text-sm text-destructive">
        {maxReached ? `Maksimal ${maxStockChanges} ukuran per restock.` : "Tambahan stok harus berupa bilangan bulat yang memenuhi batas fisik."}
      </p>}
      <div className="app-bottom">
        <div className="flex min-h-[72px] items-center justify-between gap-2 rounded-(--radius-action-bar) border border-border bg-card px-2 pl-4">
          <div className="text-sm leading-[22px] tabular-nums">
            <p className="font-semibold text-info">Total masuk +{catalogNumber.format(total)} pcs</p>
            <p className="text-muted-foreground">{filled.length} motif siap disimpan</p>
          </div>
          <Button type="button" className="h-[52px] rounded-(--radius-action) px-4 font-semibold" disabled={!mutation.uncertain && (!changes.length || invalid || maxReached)} onClick={() => setSheet("confirm")}>Simpan restock</Button>
        </div>
      </div>
      {sheet === "fill" && <RestockFillSheet motifs={visible.map(({ motif }) => motif)} onClose={closeSheet} onApply={(next) => {
        setNumbers(next);
        closeSheet();
      }} />}
      {sheet === "confirm" && (
        <InventorySheet title="Konfirmasi restock" onClose={closeSheet} dismissible={!mutation.pending} footer={
          mutation.conflict ? <Button type="button" className="h-11 w-full rounded-full" onClick={closeSheet}>Periksa stok terbaru</Button> :
          <Button type="submit" form={formId} className="h-11 w-full rounded-full" disabled={mutation.pending || completed || (!mutation.uncertain && (!counted || invalid || maxReached))}>
            {mutation.pending ? "Menyimpan…" : mutation.uncertain ? "Coba lagi" : "Terapkan restock"}
          </Button>
        }>
          <form id={formId} className="mt-2 space-y-3" aria-busy={mutation.pending} onSubmit={(event) => {
            event.preventDefault();
            if (completed) return;
            if (mutation.uncertain) mutation.retry();
            else if (!mutation.conflict && counted && !invalid && !maxReached) mutation.save({ reason: "barang_masuk", changes });
          }}>
            {invalid && <p role="alert" className="text-sm text-destructive">Stok atau ukuran berubah. Tutup dan periksa kembali isian.</p>}
            <ul className="divide-y divide-border rounded-search border border-border bg-background px-3">
              {filled.map(({ motif, changes }) => (
                <li key={motif.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
                  <span className="wrap-anywhere">{motif.name} · {changes.map((entry) => `${entry.expected_size} +${entry.quantity}`).join(", ")}</span><span className="font-semibold text-ready">+{catalogNumber.format(changes.reduce((sum, change) => sum + change.quantity, 0))} pcs</span>
                </li>
              ))}
            </ul>
            <p className="rounded-lg border border-border bg-background p-3 text-sm font-medium text-ready">{filled.length} motif · Total +{catalogNumber.format(total)} pcs</p>
            <label className="flex min-h-11 items-center gap-2 rounded-search border border-border bg-secondary px-3 text-sm">
              <input type="checkbox" className="size-5 shrink-0 accent-info" checked={counted} onChange={(event) => setCounted(event.currentTarget.checked)} disabled={mutation.pending} />
              Barang masuk sudah saya hitung
            </label>
            <StockMutationError error={mutation.error} uncertain={mutation.uncertain} pending={mutation.pending} pendingLabel="Menyimpan restock…" />
          </form>
        </InventorySheet>
      )}
    </>
  );
}

function isRestockQuantityValid(draft: RestockDraft, variant: Variant) {
  const amount = inventoryInteger(draft[variant.id]?.value ?? "0");
  return amount !== undefined && (amount === 0 || amount <= maxStock - variant.stock);
}

function RestockVariant({ motifName, variant, mode, draft, locked, onChange }: {
  motifName: string;
  variant: Variant;
  mode: RestockMode;
  draft: RestockDraft;
  locked: boolean;
  onChange: (value: string) => void;
}) {
  const value = draft[variant.id]?.value ?? "0";
  const amount = inventoryInteger(value);
  const valid = isRestockQuantityValid(draft, variant);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2.5">
      <div className="min-w-0 wrap-anywhere">
        <p className="font-semibold">Ukuran {variant.size}</p>
        {mode === "Detail" && <>
          <p className="text-muted-foreground">Saat ini {catalogNumber.format(variant.stock)} (Keep {catalogNumber.format(variant.reserved)})</p>
          {valid && amount !== undefined && <p className={cn("text-xs leading-5", amount ? "text-info" : "text-muted-foreground")}>
            Hasil Fisik {catalogNumber.format(variant.stock + amount)} · Ready {catalogNumber.format(variant.available + amount)}
          </p>}
        </>}
      </div>
      <StockQuantity label={`tambahan stok ${motifName} ${variant.size}`} value={value} min={0} max={Math.max(0, maxStock - variant.stock)} onChange={onChange} disabled={locked} withBorder />
    </li>
  );
}
