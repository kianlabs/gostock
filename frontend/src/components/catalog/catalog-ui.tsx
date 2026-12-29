import { ArrowLeft, ClipboardCheck, Images, PackagePlus, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import { useSlowPending } from "@/lib/use-slow-pending";
import { cn } from "@/lib/utils";

export interface CatalogSearchProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

export type CatalogStatus =
  | { kind: "loading" }
  | { kind: "empty"; message: string; action?: { label: string; onClick: () => void } }
  | { kind: "error"; message: string; onRetry?: () => void };

export function CatalogSearch({ label, search, className }: {
  label: string;
  search?: CatalogSearchProps;
  className?: string;
}) {
  return (
    <label className={cn("flex min-h-[46px] min-w-0 items-center gap-2 rounded-search border border-border/70 bg-secondary px-3.5 text-muted-foreground dark:border-transparent focus-within:border-ring focus-within:outline-2 focus-within:outline-ring", className)}>
      <Search aria-hidden="true" className="size-[1.1em] shrink-0" />
      <span className="sr-only">{label}</span>
      <input
        type="search"
        name="catalog-search"
        autoComplete="off"
        enterKeyHint="search"
        placeholder={`${label}…`}
        value={search?.value ?? ""}
        onChange={(event) => search?.onChange(event.currentTarget.value)}
        disabled={!search || search.disabled}
        className="min-w-0 flex-1 self-stretch text-base text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed"
      />
    </label>
  );
}

export function CatalogAddButton({ label, onClick, link, className }: {
  label: "Model" | "Produk" | "Motif";
  onClick?: () => void;
  link?: CatalogLink;
  className?: string;
}) {
  return (
    <Button
      aria-label={`Tambah ${label.toLowerCase()}`}
      className={cn("h-11 gap-1 rounded-full px-4 text-[13.5px] font-semibold", className)}
      onClick={onClick}
      render={link && <a {...link} />}
      nativeButton={!link}
      disabled={!onClick && !link}
    >
      <Plus aria-hidden="true" className="size-4" />{label}
    </Button>
  );
}

export function CatalogBackButton({ label, link }: { label: string; link?: CatalogLink }) {
  return (
    <Button
      aria-label={label}
      variant="secondary"
      size="icon"
      className="size-11 rounded-full border border-border/80 bg-card dark:border-border/50"
      render={link && <a {...link} />}
      nativeButton={!link}
      disabled={!link}
    >
      <ArrowLeft aria-hidden="true" className="size-4.5" />
    </Button>
  );
}

export function CatalogBatchActions({ onAddMany, onRestockMany, onReconcile, compact }: {
  onAddMany?: () => void;
  onRestockMany?: () => void;
  onReconcile?: () => void;
  compact?: boolean;
}) {
  if (!onAddMany && !onRestockMany && !onReconcile) return null;
  const className = cn("h-11 min-w-0 gap-1.5 rounded-full px-3 text-xs font-medium text-muted-foreground hover:text-foreground", compact ? "" : "justify-start");

  return (
    <div className="flex flex-wrap items-center gap-1">
      {onAddMany && <Button variant="ghost" className={className} onClick={onAddMany}>
        <Images aria-hidden="true" className="size-4" />Tambah banyak
      </Button>}
      {onRestockMany && <Button variant="ghost" className={className} onClick={onRestockMany}>
        <PackagePlus aria-hidden="true" className="size-4" />Restock
      </Button>}
      {onReconcile && <Button variant="ghost" className={className} onClick={onReconcile}>
        <ClipboardCheck aria-hidden="true" className="size-4" />Cocokkan
      </Button>}
    </div>
  );
}

export function CatalogState({ status }: { status: CatalogStatus }) {
  const slow = useSlowPending(status.kind === "loading");
  if (status.kind === "loading") {
    return (
      <div role="status" aria-live="polite" className="space-y-2 rounded-[14px] border border-border/80 bg-card p-4 text-sm font-medium text-muted-foreground dark:border-border/50">
        <p>Memuat…</p>
        {slow && <p className="text-xs font-normal text-keep">Koneksi agak lambat, masih memuat data…</p>}
        <div aria-hidden="true" className="space-y-2 motion-safe:animate-pulse">
          <div className="h-2 w-3/5 rounded-full bg-muted-foreground/25" />
          <div className="h-2 w-2/5 rounded-full bg-muted-foreground/25" />
        </div>
      </div>
    );
  }

  const isError = status.kind === "error";
  const action = isError ? { label: "Coba lagi", onClick: status.onRetry } : status.action;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[14px] border border-border/80 bg-card p-4 text-sm dark:border-border/50">
      <div role={isError ? "alert" : "status"}>
        <p className={cn("font-semibold", isError ? "text-destructive" : "text-muted-foreground")}>
          {isError ? "Gagal" : "Kosong"}
        </p>
        <p className="mt-0.5 text-foreground">{status.message}</p>
      </div>
      {action && (
        <Button className="h-11 rounded-full px-4 text-xs font-semibold" onClick={action.onClick} disabled={!action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
