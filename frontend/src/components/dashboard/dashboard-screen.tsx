import { useQuery } from "@tanstack/react-query";
import { Box, ChevronRight, Clock, Images, PackageCheck, Plus, Search, ShoppingBag, Timer, Wallet } from "lucide-react";
import { dashboardKey, fetchDashboardSummary } from "@/api/dashboard";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";

const quick = [
  { label: "Tambah stok", href: "#/stok?aksi=restock", icon: Box },
  { label: "Tambah motif", href: "#/stok?aksi=pilih-model", icon: Images },
  { label: "Cek stok", href: "#/stok", icon: Search },
];

export function DashboardScreen({ admin }: { admin?: ReactNode }) {
  const summary = useQuery({ queryKey: dashboardKey, queryFn: ({ signal }) => fetchDashboardSummary(signal),
    refetchOnMount: "always", refetchInterval: 60_000 });
  const data = summary.data;
  const work = [
    { label: "Keep aktif", count: data?.active, detail: undefined, href: "#/pesanan?status=active", icon: Clock, color: "text-keep" },
    { label: "Belum bayar", count: data?.unpaid, detail: data?.unpaid_amount ? formatRupiah(data.unpaid_amount) : undefined, href: "#/pesanan?payment=unpaid", icon: Wallet, color: "text-keep" },
    { label: "Siap diserahkan", count: data?.prepared, detail: undefined, href: "#/pesanan?status=prepared", icon: PackageCheck, color: "text-ready" },
    { label: "Keep jatuh tempo", count: data?.expiring, detail: undefined, href: "#/pesanan?status=expiring", icon: Timer, color: "text-destructive" },
  ];
  return <AppLayout navigation={{ activeTab: "home" }} mainClassName="px-5 pt-[max(24px,env(safe-area-inset-top,0px))]">
    <header className="flex min-h-11 items-center justify-between">
      <span className="text-2xl leading-[30px] font-bold tracking-[-1.05px]">gostock.</span>{admin}
    </header>
    <h1 className="mt-4 text-[32px] leading-10 font-semibold tracking-[-0.8px]">Halo, Mama.</h1>
    <section className="mt-3" aria-label="Ringkasan stok">
      {data ? <>
        <dl className="grid grid-cols-[1.2fr_1fr_1fr] divide-x divide-border tabular-nums">
          {[["Ready", data.ready, "text-ready"], ["Fisik", data.physical, "text-foreground"], ["Keep", data.keep, "text-keep"]].map(([label, count, color], index) =>
            <div key={label} className={index ? "min-w-0 px-3" : "min-w-0 pr-2"}>
              <dt className={`text-sm ${color}`}>{label}</dt><dd className="flex flex-wrap items-baseline gap-1">
                <strong className={index === 0 ? `text-[clamp(2rem,11vw,3rem)] leading-[58px] font-semibold tracking-[-1.65px] wrap-anywhere ${color}` : `text-[clamp(1.35rem,7.2vw,2rem)] leading-tight font-semibold wrap-anywhere ${color}`}>{catalogNumber.format(Number(count))}</strong>
                <span className="text-xs text-muted-foreground">pcs</span>
              </dd>
            </div>)}
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">{data.models} model · {data.motifs} motif</p>
      </> : <CatalogState status={summary.isError ? { kind: "error", message: "Ringkasan gagal dimuat.", onRetry: () => { void summary.refetch(); } } : { kind: "loading" }} />}
    </section>
    <Button className="mt-5 h-[52px] w-full rounded-full md:max-w-sm" nativeButton={false} render={<a href="#/pesanan/catat" />}>
      <ShoppingBag aria-hidden="true" /> Catat pesanan
    </Button>
    <div className="mt-3 grid grid-cols-3 gap-2 text-center md:max-w-sm">
      {quick.map(({ label, href, icon: Icon }) => <a className="app-control grid min-h-14 place-items-center gap-1 rounded-search py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" key={href} href={href}>
        <span className="grid size-10 place-items-center rounded-full bg-card"><Icon className="size-[18px]" aria-hidden="true" /></span>{label}
      </a>)}
    </div>
    <section className="mt-5">
      <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">Perlu ditangani</h2>
        <a className="app-control grid min-h-11 place-items-center rounded-search px-2 text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" href="#/pesanan">Lihat semua</a></div>
      <ul className="divide-y divide-border rounded-motif bg-card px-3">
        {work.map(({ label, count, detail, href, icon: Icon, color }) => <li key={href}><a className="app-control flex min-h-11 items-center gap-2 rounded-search text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" href={href}>
          <Icon className={`size-4 shrink-0 ${color}`} aria-hidden="true" /><span className="min-w-0 flex-1">{label}</span>
          {detail && <span className="text-xs tabular-nums text-muted-foreground">{detail}</span>}
          {count !== undefined ? <span className={`tabular-nums font-medium ${color}`}>{count}</span> : summary.isPending ? <span aria-hidden="true" className="h-4 w-7 animate-pulse rounded bg-secondary motion-reduce:animate-none" /> : null}
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </a></li>)}
      </ul>
    </section>
    <Button variant="secondary" className={`mt-3 w-full justify-start md:max-w-sm ${actionClass}`} nativeButton={false} render={<a href="#/siapkan" />}>
      <Plus aria-hidden="true" /> Siapkan barang <ChevronRight className="ml-auto" aria-hidden="true" />
    </Button>
  </AppLayout>;
}
