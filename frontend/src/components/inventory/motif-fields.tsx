import { ImagePlus, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectOnFocus } from "@/lib/select-on-focus";
import { InventorySheet } from "./stock-sheet";
import { inventoryInteger, maxSizesPerMotif, normalizeSize, sameSize, standardSizes, toggleSize } from "./motif-draft";

export const motifInputClass = "h-11 min-w-0 w-full rounded-search border border-transparent bg-secondary px-3 text-base placeholder:text-muted-foreground outline-none focus-visible:border-ring aria-invalid:border-destructive disabled:opacity-45";
export const motifActionClass = "h-11 rounded-full px-4";

export function MotifPoster({ file, url, className, placeholder }: { file?: File; url?: string; className?: string; placeholder?: ReactNode }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!file || !img.current) return;
    const blob = URL.createObjectURL(file);
    img.current.src = blob;
    return () => URL.revokeObjectURL(blob);
  }, [file]);
  return (
    <div className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-photo border bg-secondary text-muted-foreground", className)}>
      {file || url ? <img ref={img} src={file ? undefined : url} decoding="sync" className="absolute inset-0 size-full object-contain" alt="Foto promosi" />
        : <div className="grid justify-items-center gap-1"><ImagePlus aria-hidden="true" className="size-5" />{placeholder}</div>}
    </div>
  );
}

export function SizeChips({ selected, onChange, outlined = false }: { selected: string[]; onChange: (sizes: string[]) => void; outlined?: boolean }) {
  const options = [...standardSizes, ...selected.filter((size) => !standardSizes.some((standard) => sameSize(size, standard)))];
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Ukuran">
      {options.map((size) => {
        const pressed = selected.some((item) => sameSize(item, size));
        const next = toggleSize(selected, size);
        return <Button key={size} type="button" aria-pressed={pressed} disabled={next.length > maxSizesPerMotif}
          onClick={() => onChange(next)} variant={pressed && !outlined ? "default" : "outline"}
          className={cn("h-11 min-w-11 rounded-[10px] px-2 text-xs", outlined && pressed && "border-foreground bg-secondary dark:border-foreground")}>{size}</Button>;
      })}
    </div>
  );
}

export function MotifSizePicker({ title, sizes, onClose, onSave, onDefaults }: {
  title: string; sizes: string[]; onClose: () => void; onSave: (sizes: string[]) => void; onDefaults?: () => void;
}) {
  const [selected, setSelected] = useState(sizes);
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");

  function addSize() {
    const size = normalizeSize(custom);
    if (!size) return;
    if (selected.some((entry) => sameSize(entry, size))) {
      setError("Ukuran ini sudah dipilih.");
      return;
    }
    const canonicalSize = standardSizes.find((entry) => sameSize(entry, size)) ?? size;
    const next = toggleSize(selected, canonicalSize);
    if ([...size].length > 40 || next.length > maxSizesPerMotif) {
      setError("Maksimal 24 ukuran, masing-masing hingga 40 karakter.");
      return;
    }
    setSelected(next);
    setCustom("");
    setError("");
  }

  return <InventorySheet title={title} onClose={onClose}>
    <p className="mb-1 text-sm text-muted-foreground">Pilih ukuran yang tersedia</p>
    <SizeChips selected={selected} onChange={setSelected} />
    <div className="mt-3 flex gap-2">
      <input aria-label="Ukuran kustom" value={custom} maxLength={40} onChange={(event) => setCustom(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addSize(); } }}
        placeholder="Ukuran kustom, misalnya 3L" className={motifInputClass} />
      <Button type="button" onClick={addSize} variant="secondary" className="h-11 rounded-search">Tambah</Button>
    </div>
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    <Button type="button" className={cn(motifActionClass, "mt-3 w-full")} disabled={!selected.length}
      onClick={() => onSave(selected)}>Terapkan ukuran</Button>
    {onDefaults && <Button type="button" variant="ghost" className={cn(motifActionClass, "mt-2 w-full")} onClick={onDefaults}>Gunakan ukuran bawaan</Button>}
  </InventorySheet>;
}

export function PhysicalInput({ label, value, onChange, invalid, stepper = false, compact = false }: {
  label: string; value: string; onChange: (value: string) => void; invalid?: boolean; stepper?: boolean; compact?: boolean;
}) {
  const number = inventoryInteger(value);
  return <div className={cn("flex min-w-0 items-center", stepper && "gap-1")}>
    {stepper && <Button type="button" size="icon" variant="outline" className="size-11 rounded-full"
      aria-label={`Kurangi ${label}`} disabled={!number} onClick={() => onChange(String((number ?? 0) - 1))}><Minus /></Button>}
    <input aria-label={label} aria-invalid={invalid || undefined} inputMode="numeric" value={value}
      placeholder="—" className={cn(motifInputClass, (stepper || compact) && "max-w-14 border-border bg-background px-1 text-center tabular-nums")}
      {...selectOnFocus}
      onChange={(event) => onChange(event.target.value)} />
    {stepper && <Button type="button" size="icon" className="size-11 rounded-full" disabled={number === 2_000_000_000}
      aria-label={`Tambah ${label}`} onClick={() => onChange(String((number ?? 0) + 1))}><Plus /></Button>}
  </div>;
}
