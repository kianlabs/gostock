import { Check } from "lucide-react";

// Kotak centang besar agar mudah diketuk; keadaan tersimpan di server.
export function ItemPreparedCheckbox({ checked, disabled, label, onToggle }: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return <button type="button" role="checkbox" aria-checked={checked} aria-label={label}
    disabled={disabled} onClick={onToggle}
    className="app-control grid min-h-11 min-w-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60">
    <span aria-hidden="true" className={`grid size-8 place-items-center rounded-lg border-2 ${checked ? "border-ready bg-ready/20 text-ready" : "border-muted-foreground/60 text-transparent"}`}>
      <Check className="size-5" strokeWidth={3} />
    </span>
  </button>;
}

export function NewItemBadge() {
  return <span className="shrink-0 rounded-full bg-keep/15 px-2 py-0.5 text-xs font-semibold text-keep">Baru</span>;
}
