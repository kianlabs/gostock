import { ArrowLeft, Images, PackagePlus, Plus, Search } from "lucide-react";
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
    <label className={cn("flex min-h-11 min-w-0 items-center gap-2 rounded-search bg-secondary px-3 text-muted-foreground focus-within:outline-2 focus-within:outline-ring", className)}>
      <Search aria-hidden="true" className="size-[1.15em] shrink-0" />
      <span className="sr-only">{label}</span>
      <input
        type="search"
        name="catalog-search"
        autoComplete="off"
        placeholder={`${label}…`}
        value={search?.value ?? ""}
        onChange={(event) => search?.onChange(event.currentTarget.value)}
        disabled={!search || search.disabled}
        className="min-w-0 flex-1 self-stretch text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed"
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
      className={cn("h-11 gap-1 rounded-(--radius-search) px-3 font-semibold", className)}
      onClick={onClick}
      render={link && <a {...link} />}
      nativeButton={!link}
      disabled={!onClick && !link}
    >
      <Plus aria-hidden="true" />{label}
    </Button>
  );
}

export function CatalogBackButton({ label, link }: { label: string; link?: CatalogLink }) {
  return (
    <Button
      aria-label={label}
      variant="secondary"
      size="icon"
      className="size-11 rounded-(--radius-filter) border-border bg-card"
      render={link && <a {...link} />}
      nativeButton={!link}
      disabled={!link}
    >
      <ArrowLeft aria-hidden="true" className="size-5" />
    </Button>
  );
}

export function CatalogBatchActions({ onAddMany, onRestockMany, compact }: {
  onAddMany?: () => void;
  onRestockMany?: () => void;
  compact?: boolean;
}) {
  if (!onAddMany && !onRestockMany) return null;
  const className = cn("h-11 min-w-0 gap-1.5 rounded-(--radius-search) px-1 text-current", compact ? "text-xs" : "justify-start");

  return (
    <div className="grid grid-cols-2 gap-2">
      <Button variant="ghost" className={className} onClick={onAddMany} disabled={!onAddMany}>
        <Images aria-hidden="true" />Tambah banyak
      </Button>
      {onRestockMany && <Button variant="ghost" className={className} onClick={onRestockMany}>
        <PackagePlus aria-hidden="true" />Restock
      </Button>}
    </div>
  );
}

export function CatalogState({ status }: { status: CatalogStatus }) {
  const slow = useSlowPending(status.kind === "loading");
  if (status.kind === "loading") {
    return (
      <div role="status" aria-live="polite" className="space-y-2 rounded-search bg-secondary p-3 text-sm font-medium text-muted-foreground">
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-search bg-secondary p-3 text-sm">
      <div role={isError ? "alert" : "status"}>
        <p className={cn("font-semibold", isError ? "text-destructive" : "text-muted-foreground")}>
          {isError ? "Gagal" : "Kosong"}
        </p>
        <p className="mt-1">{status.message}</p>
      </div>
      {action && (
        <Button className="h-11 rounded-(--radius-filter) px-5 font-semibold" onClick={action.onClick} disabled={!action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
