import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { inventoryInteger, type MotifDraft } from "./motif-draft";
import { motifActionClass, motifInputClass } from "./motif-fields";
import { InventorySheet } from "./stock-sheet";

export function MotifMassFill({ rows, onClose, onApply }: {
  rows: MotifDraft[];
  onClose: () => void;
  onApply: (stock: string, targets: number[], sizes: string[]) => void;
}) {
  const [quantity, setQuantity] = useState("");
  const [targets, setTargets] = useState<number[]>([]);
  const [sizes, setSizes] = useState<string[]>([]);
  const [counted, setCounted] = useState(false);

  const targetRows = rows.filter((row) => targets.includes(row.id));
  const sizeOptions = [...new Set((targetRows.length ? targetRows : rows).flatMap((row) => row.variants.map(({ size }) => size)))];
  const affected = targetRows.reduce((total, row) => total + row.variants.filter(({ size }) => sizes.includes(size)).length, 0);
  const amount = inventoryInteger(quantity);

  return <InventorySheet title="Isi massal" onClose={onClose}>
    <div className="space-y-3">
      <label className="block text-sm text-muted-foreground">
        Stok fisik awal per ukuran
        <input className={cn(motifInputClass, "mt-1 border-border bg-background text-foreground")} inputMode="numeric"
          value={quantity} onChange={(event) => setQuantity(event.target.value)} />
      </label>
      <fieldset>
        <legend className="mb-1 text-sm text-muted-foreground">Motif target</legend>
        <div className="grid grid-cols-3 gap-1">
          {rows.map((row, index) => <Button key={row.id} type="button" variant={targets.includes(row.id) ? "default" : "outline"}
            aria-pressed={targets.includes(row.id)} onClick={() => setTargets((current) => toggle(current, row.id))}
            className="h-11 min-w-0 overflow-hidden rounded-search text-xs"><span className="truncate">{row.name.trim() || `Foto ${index + 1}`}</span></Button>)}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm text-muted-foreground">Ukuran target</legend>
        <div className="grid grid-cols-3 gap-1">
          {sizeOptions.map((size) => <Button key={size} type="button" variant={sizes.includes(size) ? "default" : "outline"}
            aria-pressed={sizes.includes(size)} onClick={() => setSizes((current) => toggle(current, size))}
            className="h-11 min-w-0 overflow-hidden rounded-search text-xs"><span className="truncate">{size}</span></Button>)}
        </div>
      </fieldset>
      {affected > 0 && amount !== undefined && <p role="status" className="rounded-search border bg-background p-3 text-sm text-ready">
        {affected} isian ukuran akan diisi {amount} pcs.
      </p>}
      <label className="flex min-h-11 items-center gap-2 rounded-search bg-secondary px-3 text-sm">
        <input type="checkbox" checked={counted} onChange={(event) => setCounted(event.target.checked)} className="size-5 accent-primary" />
        Stok awal sudah saya hitung
      </label>
      <Button type="button" className={cn(motifActionClass, "w-full")} disabled={!counted || !affected || amount === undefined}
        onClick={() => { if (amount !== undefined) onApply(String(amount), targets, sizes); }}>Terapkan ke motif</Button>
    </div>
  </InventorySheet>;
}

function toggle<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter((item) => item !== value) : [...items, value];
}
