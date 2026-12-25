import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, CircleAlert, ClipboardList, Clock, Handshake, MessageCircle, PackagePlus, Search, ShoppingBag, SquarePlus, Truck, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { dashboardKey, fetchDashboardSummary } from "@/api/dashboard";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";

const quick = [
  { label: "Tambah stok", href: "#/stok?aksi=restock", icon: PackagePlus },
  { label: "Tambah produk", href: "#/stok/tambah-model", icon: SquarePlus },
  { label: "Cek stok", href: "#/stok", icon: Search },
];

export function DashboardScreen({ admin }: { admin?: ReactNode }) {
  const summary = useQuery({ queryKey: dashboardKey, queryFn: ({ signal }) => fetchDashboardSummary(signal),
    refetchOnMount: "always", refetchInterval: 60_000 });
  const data = summary.data;
  const work = [
    { label: "Keep aktif", count: data?.active, href: "#/pesanan?status=active", icon: Clock, color: "text-keep" },
    { label: "Belum bayar", count: data?.unpaid, detail: data?.unpaid_amount ? formatRupiah(data.unpaid_amount) : undefined, href: "#/pesanan?payment=unpaid", icon: Wallet, color: "text-keep" },
    { label: "Perlu refund / pembatalan", count: data?.refund_due, detail: data?.refund_due_amount ? formatRupiah(data.refund_due_amount) : undefined, href: "#/pesanan?payment=refund_due", icon: Wallet, color: "text-destructive" },
    { label: "Siap diserahkan", count: data?.prepared, href: "#/pesanan?status=prepared", icon: Truck, color: "text-info" },
    { label: "Keep jatuh tempo", count: data?.expiring, href: "#/pesanan?status=expiring", icon: CircleAlert, color: "text-destructive" },
  ];
  return <AppLayout navigation={{ activeTab: "home" }} mainClassName="px-5 md:max-w-3xl xl:max-w-3xl">
    <header className="flex min-h-11 items-center justify-between md:hidden">
      <span className="text-2xl leading-[30px] font-bold tracking-[-1.05px]">gostock.</span>{admin}
    </header>
    <h1 className="mt-[18px] text-[32px] leading-10 font-semibold tracking-[-0.8px]">Halo, Admin.</h1>
    <section className="mt-4 min-h-[126px]" aria-label="Ringkasan stok">
      {data ? <>
        <dl className="grid grid-cols-[1.1fr_1fr_1fr] gap-1 tabular-nums">
          {([["Ready", data.ready, "text-ready"], ["Fisik", data.physical, "text-muted-foreground"], ["Keep", data.keep, "text-keep"]] as const).map(([label, count, color], index) =>
            <div key={label} className="min-w-0">
              <dt className={color}>{label}</dt>
              <dd className="flex min-h-[58px] flex-wrap items-center gap-x-1">
                <strong className={index === 0 ? "text-[clamp(2rem,11.65vw,3rem)] leading-[58px] font-semibold tracking-[-1.65px] wrap-anywhere" : "text-[clamp(1.35rem,7.8vw,2rem)] leading-tight font-semibold wrap-anywhere"}>
                  {catalogNumber.format(count)}
                </strong>
                <span className="mt-2 text-sm text-muted-foreground">pcs</span>
              </dd>
            </div>)}
        </dl>
        <p className="mt-6 text-sm text-muted-foreground">{data.models} model · {data.motifs} motif</p>
      </> : summary.isPending && <CatalogState status={{ kind: "loading" }} />}
      {summary.isError && <CatalogState status={{ kind: "error", message: data ? "Ringkasan gagal diperbarui." : "Ringkasan gagal dimuat.", onRetry: () => { void summary.refetch(); } }} />}
    </section>
    <Button className="mt-[25px] h-[54px] w-full gap-2.5 rounded-motif text-base font-semibold" nativeButton={false} render={<a href="#/pesanan/catat" />}>
      <ShoppingBag className="size-5" aria-hidden="true" /> Catat pesanan
    </Button>
    <div className="mt-3.5 grid grid-cols-3 gap-1.5 text-center">
      {quick.map(({ label, href, icon: Icon }) => <a className="app-control grid place-items-center gap-1.5 rounded-search text-sm max-[360px]:text-xs" key={href} href={href}>
        <span className="grid size-11 place-items-center rounded-full bg-secondary"><Icon className="size-5" aria-hidden="true" /></span>{label}
      </a>)}
    </div>
    <section className="mt-[27px]">
      <div className="mb-1 flex items-center justify-between"><h2 className="text-xl font-semibold">Perlu ditangani</h2>
        <a className="app-control grid min-h-11 place-items-center rounded-search px-2 text-xs text-muted-foreground" href="#/pesanan">Lihat semua</a></div>
      {data?.active === 0 && data.unpaid === 0 && data.refund_due === 0 ? <CatalogState status={{ kind: "empty", message: "Tidak ada tugas hari ini.", action: { label: "Cek stok", onClick: () => { window.location.hash = "/stok"; } } }} /> :
        <ul className="divide-y divide-border">
          {work.map(({ label, count, detail, href, icon: Icon, color }) => <li key={href}><a className="app-control flex min-h-[51px] items-center gap-2 rounded-search px-4 max-[360px]:px-1" href={href}>
            <Icon className={`mr-1 size-5 shrink-0 ${color}`} aria-hidden="true" /><span className="min-w-0 flex-1">{label}</span>
            {detail && <span className="max-w-1/3 text-xs tabular-nums text-muted-foreground wrap-anywhere">{detail}</span>}
            {count !== undefined ? <span className={`tabular-nums font-medium ${color}`}>{count}</span> : summary.isPending ? <span aria-hidden="true" className="h-4 w-7 animate-pulse rounded bg-secondary motion-reduce:animate-none" /> : null}
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </a></li>)}
        </ul>}
    </section>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <a className="app-control flex min-h-[60px] items-center gap-3 rounded-motif bg-card px-4" href="#/sinergi?tab=entry">
        <Handshake aria-hidden="true" className="size-5 text-info" />
        <span className="font-semibold leading-5">Catat Sinergi<span className="block text-sm font-normal text-muted-foreground">Barang toko lain masuk pesanan</span></span>
        <ArrowRight className="ml-auto size-5" aria-hidden="true" />
      </a>
      <a className="app-control flex min-h-[60px] items-center gap-3 rounded-motif bg-card px-4" href="#/bagikan">
        <MessageCircle aria-hidden="true" className="size-5 text-info" />
        <span className="font-semibold leading-5">Bagikan ke WhatsApp<span className="block text-sm font-normal text-muted-foreground">Foto stok ready + caption, kirim manual</span></span>
        <ArrowRight className="ml-auto size-5" aria-hidden="true" />
      </a>
    </div>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <a className="app-control flex min-h-[60px] items-center gap-3 rounded-motif bg-card px-4" href="#/sinergi">
        <Handshake aria-hidden="true" className="size-5 text-info" />
        <span className="font-semibold leading-5">Sinergi Toko<span className="block text-sm font-normal text-muted-foreground">Ambil, retur, settlement</span></span>
        <ArrowRight className="ml-auto size-5" aria-hidden="true" />
      </a>
      <a className="app-control flex min-h-[60px] items-center gap-3 rounded-motif bg-card px-4" href="#/kas">
        <Wallet aria-hidden="true" className="size-5 text-info" />
        <span className="font-semibold leading-5">Buku Kas<span className="block text-sm font-normal text-muted-foreground">Masuk, keluar, selisih tercatat</span></span>
        <ArrowRight className="ml-auto size-5" aria-hidden="true" />
      </a>
    </div>
    <a className="app-control mt-3 flex min-h-[60px] items-center gap-3 rounded-motif bg-card px-4" href="#/siapkan">
      <ClipboardList className="size-5 text-info" aria-hidden="true" />
      <span className="font-semibold leading-5">Siapkan barang<span className="block text-sm font-normal text-muted-foreground">Daftar ambil hari ini</span></span>
      <ArrowRight className="ml-auto size-5" aria-hidden="true" />
    </a>
  </AppLayout>;
}
