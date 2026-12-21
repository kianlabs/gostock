import { useState } from "react";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { Button } from "@/components/ui/button";
import type { Motif } from "@/types/product";
import { maxStock } from "./stock-api";
import { inventoryInteger } from "./motif-draft";
import { InventorySheet } from "./stock-sheet";

export function RestockFillSheet({ motifs, onApply, onClose }: {
  motifs: readonly Motif[];
  onApply: (entries: Record<number, string>) => void;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [motifIds, setMotifIds] = useState(() => motifs.map((motif) => motif.id));
  const [sizes, setSizes] = useState<string[]>([]);
  const sizeOptions = [...new Set(motifs.filter(({ id }) => motifIds.includes(id)).flatMap(({ variants }) => variants.map(({ size }) => size)))];
  const targetVariants = motifs.filter(({ id }) => motifIds.includes(id)).flatMap(({ variants }) => variants.filter(({ size }) => sizes.includes(size)));
  const quantity = inventoryInteger(amount);
  const overflow = quantity !== undefined && targetVariants.some((variant) => quantity > maxStock - variant.stock);
  const canApply = quantity !== undefined && quantity > 0 && !overflow && targetVariants.length > 0;

  function toggle<T>(selection: readonly T[], value: T) {
    return selection.includes(value) ? selection.filter((entry) => entry !== value) : [...selection, value];
  }

  const optionClass = "flex min-h-11 items-center gap-2 rounded-search border border-border bg-background px-3 py-1 text-sm wrap-anywhere has-checked:border-info/65 has-checked:text-foreground";
  return (
    <InventorySheet title="Isi massal" onClose={onClose}>
      <form className="mt-2 space-y-3" onSubmit={(event) => {
        event.preventDefault();
        if (canApply) onApply(Object.fromEntries(targetVariants.map(({ id }) => [id, String(quantity)])));
      }}>
        <label className="grid gap-1 text-sm text-muted-foreground">
          Tambahan stok per ukuran
          <input inputMode="numeric" type="text" value={amount} onChange={(event) => setAmount(event.currentTarget.value)} className="h-11 rounded-search border border-border bg-background px-3 text-base text-foreground outline-none focus-visible:border-ring disabled:opacity-45" placeholder="0 pcs" />
        </label>
        {motifs.length > 1 && <fieldset>
          <legend className="mb-1 text-sm text-muted-foreground">Motif target</legend>
          <div className="grid grid-cols-2 gap-1.5">
            {motifs.map((motif) => (
              <label className={optionClass} key={motif.id}>
                <input type="checkbox" className="size-4 shrink-0 accent-info" checked={motifIds.includes(motif.id)} onChange={() => setMotifIds(toggle(motifIds, motif.id))} />
                {motif.name}
              </label>
            ))}
          </div>
        </fieldset>}
        <fieldset>
          <legend className="mb-1 text-sm text-muted-foreground">Ukuran target</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {sizeOptions.map((size) => (
              <label className={optionClass} key={size}>
                <input type="checkbox" className="size-4 shrink-0 accent-info" checked={sizes.includes(size)} onChange={() => setSizes(toggle(sizes, size))} />
                {size}
              </label>
            ))}
          </div>
        </fieldset>
        {overflow && <p role="alert" className="text-sm text-destructive">Tambahan melampaui batas stok salah satu ukuran.</p>}
        <p role="status" className="flex min-h-14 items-center rounded-lg border border-border bg-background p-3 text-sm font-medium text-ready">
          {canApply ? `+${catalogNumber.format(quantity)} pcs per ukuran · Total +${catalogNumber.format(quantity * targetVariants.length)} pcs` : "Isi jumlah dan pilih target."}
        </p>
        <Button type="submit" className="h-11 w-full rounded-full" disabled={!canApply}>Terapkan ke isian</Button>
      </form>
    </InventorySheet>
  );
}
