import { confirmAction } from "@/lib/confirm";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { MotifCreateRow } from "./motif-create-rows";
import { applySizes, hasRemovedInput, type MotifDraft } from "./motif-draft";
import { motifInputClass, MotifSizePicker, SizeChips } from "./motif-fields";

interface SingleMotifFieldsProps {
  row: MotifDraft;
  index?: number;
  price: number;
  error?: string;
  onChange: (row: MotifDraft) => void;
  children?: ReactNode;
}

export function SingleMotifFields({ row, index, price, error, onChange, children }: SingleMotifFieldsProps) {
  const [picker, setPicker] = useState(false);
  const sizes = row.variants.map(({ size }) => size);

  async function changeSizes(selected: string[]) {
    if (hasRemovedInput(row, selected) && !await confirmAction("Hapus stok dan harga yang sudah diisi untuk ukuran yang dilepas?", "Hapus isian")) return;
    onChange({ ...row, variants: applySizes(row.variants, selected) });
    setPicker(false);
  }

  return <>
    <label className="block text-sm text-muted-foreground">
      Nama motif (opsional)
      <input className={`${motifInputClass} mt-1 text-foreground`} placeholder="Kosongkan untuk nama otomatis"
        value={row.name} maxLength={120} onChange={(event) => onChange({ ...row, name: event.target.value })} />
    </label>
    {children}
    <div>
      <p className="mb-2 text-sm font-medium">Ukuran & stok fisik awal</p>
      <SizeChips selected={sizes} onChange={changeSizes} />
      <Button type="button" variant="ghost" className="h-11" onClick={() => setPicker(true)}>Atur ukuran khusus</Button>
      {!!sizes.length && <p className="mb-2 text-xs text-muted-foreground">Isi jumlah yang sudah dihitung. Kosongkan harga jika mengikuti harga dasar.</p>}
      <MotifCreateRow row={row} price={price} error={error} mode="single" index={index} onChange={onChange} />
    </div>
    {picker && <MotifSizePicker title="Atur ukuran" sizes={sizes} onClose={() => setPicker(false)} onSave={changeSizes} />}
  </>;
}
