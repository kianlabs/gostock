import { useInfiniteQuery } from "@tanstack/react-query";
import { Bookmark, CircleCheck, PackagePlus, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { CatalogBackButton, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";
import type { CatalogLink } from "@/lib/catalog-navigation";
import type { Motif, Product } from "@/types/product";
import { fetchStockHistory, stockHistoryQueryKey, stockReasons, type StockMovement } from "./stock-api";
import { StockMotifHeader } from "./stock-controls";
import { summarizeStock } from "./stock-data";

const filters = [
  { id: "all", label: "Semua", query: "" },
  { id: "in", label: "Masuk", query: "masuk" },
  { id: "keep", label: "Keep", query: "keep" },
  { id: "out", label: "Keluar", query: "keluar" },
  { id: "correction", label: "Koreksi", query: "koreksi" },
  { id: "damage", label: "Rusak", query: "rusak" },
] as const;

type HistoryFilter = (typeof filters)[number]["id"];

const movementDate = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});

export function StockHistoryScreen({ product, motif, backLink }: {
  product: Product;
  motif: Motif;
  backLink: CatalogLink;
}) {
  const [filter, setFilter] = useState<HistoryFilter>(() => {
    const raw = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("type");
    return filters.find((item) => item.query === raw)?.id ?? "all";
  });
  const serverType = filters.find((item) => item.id === filter)?.query ?? "";
  useEffect(() => {
    const [path, query] = window.location.hash.split("?");
    const params = new URLSearchParams(query);
    if (params.get("aksi") !== "history") return;
    if (serverType) params.set("type", serverType);
    else params.delete("type");
    window.history.replaceState(window.history.state, "", `${path}?${params}`);
  }, [serverType]);
  const history = useInfiniteQuery({
    queryKey: stockHistoryQueryKey(product.id, motif.id, serverType),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchStockHistory(product.id, motif.id, pageParam, signal, serverType),
    getNextPageParam: (lastPage) => lastPage.next_before || undefined,
  });
  const summary = summarizeStock(motif);
  const visible = history.data?.pages.flatMap((page) => page.movements) ?? [];

  return (
    <AppLayout mainClassName="pt-[max(16px,env(safe-area-inset-top,0px))]" footer={null}>
      <header className="flex items-center gap-3">
        <CatalogBackButton label={product.motifs.length === 1 ? "Kembali ke detail produk" : "Kembali ke detail motif"} link={backLink} />
        <h1 className="text-2xl font-semibold tracking-tight">Riwayat stok</h1>
      </header>
      <div className="mt-6 px-3">
        <StockMotifHeader motif={motif} modelName={product.name} showModelOnly={product.motifs.length === 1} modelPhoto={product.motifs.length === 1 ? product.image_url : undefined} description={
          <>Fisik {catalogNumber.format(summary.physical)} pcs · {catalogNumber.format(summary.ready)} ready · {catalogNumber.format(summary.keep)} keep</>
        } />
      </div>
      <div className="mt-5 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Filter riwayat stok">
        {filters.map(({ id, label }) => (
          <Button type="button" key={id} variant="secondary"
            className="h-11 shrink-0 rounded-full border border-border/80 bg-card px-4 text-xs font-medium text-foreground dark:border-border/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
          </Button>
        ))}
      </div>
      <div className="mt-3">
        {history.isPending ? <CatalogState status={{ kind: "loading" }} /> : (
          <>
            {visible.length > 0 && <ul className="app-list-enter divide-y divide-border">{visible.map((movement) => <HistoryRow key={movement.id} movement={movement} />)}</ul>}
            {history.isError ? <CatalogState status={{ kind: "error", message: "Riwayat stok gagal dimuat.", onRetry: history.isFetchNextPageError ? () => void history.fetchNextPage() : () => void history.refetch() }} /> :
              visible.length === 0 && <CatalogState status={{
                kind: "empty",
                message: filter === "all" ? "Belum ada perubahan stok." : "Tidak ada perubahan stok untuk filter ini.",
              }} />}
            {history.hasNextPage && !history.isError && (
              <Button type="button" variant="secondary" className="mt-4 h-11 w-full rounded-full" disabled={history.isFetching} onClick={() => void history.fetchNextPage()}>
                {history.isFetchingNextPage ? "Memuat…" : "Muat riwayat lebih lama"}
              </Button>
            )}
          </>
        )}
      </div>
    </AppLayout>
  );
}

function HistoryRow({ movement }: { movement: StockMovement }) {
  const physicalDelta = movement.physical_after - movement.physical_before;
  const reservedDelta = movement.reserved_after - movement.reserved_before;
  const Icon = reservedDelta ? Bookmark : movement.reason === "rusak" ? TriangleAlert : physicalDelta > 0 ? PackagePlus : CircleCheck;
  const tone = physicalDelta ? (physicalDelta > 0 ? "text-info" : "text-destructive") : "text-keep";
  const reason = labelForReason(movement.reason);
  const date = new Date(movement.created_at);
  const signedQuantity = (amount: number) => `${amount > 0 ? "+" : ""}${catalogNumber.format(amount)} pcs`;

  return (
    <li className="grid grid-cols-[40px_minmax(0,1fr)] gap-3 px-3 py-3">
      <div className={`grid size-10 place-items-center rounded-lg border border-border bg-secondary ${tone}`}><Icon aria-hidden="true" size={16} /></div>
      <div className="min-w-0 wrap-anywhere">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h2 className="font-semibold">{reason}</h2>
          <p className={`text-sm font-semibold tabular-nums ${tone}`}>{physicalDelta ? signedQuantity(physicalDelta) : `${signedQuantity(reservedDelta)} keep`}</p>
        </div>
        {!Number.isNaN(date.getTime()) && <time dateTime={movement.created_at} className="text-sm text-muted-foreground">{movementDate.format(date)} WIB</time>}
        <p className="text-xs leading-5 tabular-nums text-muted-foreground">
          Ukuran {movement.size} · Fisik {catalogNumber.format(movement.physical_before)} → {catalogNumber.format(movement.physical_after)} pcs
          {" · "}Keep {catalogNumber.format(movement.reserved_before)} → {catalogNumber.format(movement.reserved_after)}
          {movement.order_id && <>{" · "}<a className="inline-flex min-h-11 items-center text-info underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" href={`#/pesanan/${movement.order_id}`}>Pesanan #{movement.order_id}</a></>}
        </p>
      </div>
    </li>
  );
}

function labelForReason(reason: string) {
  if (reason === "stok_awal" || reason === "initial") return "Stok awal";
  if (reason === "keep") return "Reservasi Keep";
  if (reason === "kurangi_keep") return "Pengurangan Keep";
  if (reason === "batalkan_keep") return "Batalkan Keep";
  if (reason === "serah_terima") return "Barang diserahkan";
  if (reason === "koreksi_serah_terima") return "Koreksi salah serah terima";
  return stockReasons[reason as keyof typeof stockReasons] ?? reason;
}
