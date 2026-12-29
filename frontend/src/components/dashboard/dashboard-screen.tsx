import { useQuery } from "@tanstack/react-query";
import {
  ChevronRight, ClipboardList, FileText, Handshake, MessageCircle,
  PackagePlus, Plus, SquarePlus, Users, Wallet,
} from "lucide-react";
import type { ReactNode } from "react";
import { dashboardKey, fetchDashboardSummary } from "@/api/dashboard";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, QuantityValue, SectionLabel } from "@/components/layout/inset-ui";

const quickActions = [
  { label: "Pesanan", href: "#/pesanan/catat", icon: Plus },
  { label: "Sinergi", href: "#/sinergi?tab=entry", icon: Handshake },
  { label: "Siapkan", href: "#/siapkan", icon: ClipboardList },
  { label: "Buku Kas", href: "#/kas", icon: Wallet },
  { label: "Restock", href: "#/stok?aksi=restock", icon: PackagePlus },
  { label: "Produk", href: "#/stok/tambah-model", icon: SquarePlus },
  { label: "Bagikan", href: "#/bagikan", icon: MessageCircle },
  { label: "Pelanggan", href: "#/pelanggan", icon: Users },
] as const;

const wibDateFormat = new Intl.DateTimeFormat("id-ID", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "Asia/Jakarta",
});

const wibHourFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "numeric",
  hourCycle: "h23",
  timeZone: "Asia/Jakarta",
});

function greetingWib(now: Date): string {
  const hour = Number(wibHourFormat.format(now));
  if (hour >= 4 && hour < 11) return "Selamat pagi";
  if (hour >= 11 && hour < 15) return "Selamat siang";
  if (hour >= 15 && hour < 18) return "Selamat sore";
  return "Selamat malam";
}

export function DashboardScreen({ admin }: { admin?: ReactNode }) {
  const summary = useQuery({
    queryKey: dashboardKey,
    queryFn: ({ signal }) => fetchDashboardSummary(signal),
    staleTime: 10_000,
    refetchInterval: 60_000,
  });
  const data = summary.data;
  const now = new Date();
  const todayLabel = wibDateFormat.format(now);
  const work: {
    label: string;
    count: number | undefined;
    detail?: string;
    href: string;
    dot: string;
    color: string;
  }[] = [
    { label: "Keep aktif", count: data?.active, href: "#/pesanan?status=active", dot: "bg-keep", color: "text-keep" },
    { label: "Belum lunas", count: data?.unpaid, detail: data?.unpaid_amount ? formatRupiah(data.unpaid_amount) : undefined, href: "#/pesanan?payment=unpaid", dot: "bg-keep", color: "text-keep" },
    { label: "Perlu refund / pembatalan", count: data?.refund_due, detail: data?.refund_due_amount ? formatRupiah(data.refund_due_amount) : undefined, href: "#/pesanan?payment=refund_due", dot: "bg-destructive", color: "text-destructive" },
    { label: "Siap diserahkan", count: data?.prepared, href: "#/pesanan?status=prepared", dot: "bg-info", color: "text-info" },
    { label: "Keep jatuh tempo", count: data?.expiring, href: "#/pesanan?status=expiring", dot: "bg-destructive", color: "text-destructive" },
  ];

  return (
    <AppLayout navigation={{ activeTab: "home" }} mainClassName="md:max-w-3xl xl:max-w-3xl">
      <header className="flex min-h-11 items-center justify-between md:hidden">
        <span className="text-2xl leading-[30px] font-bold tracking-[-1.05px]">gostock.</span>
        {admin}
      </header>

      <div className="mt-4 md:mt-0">
        <h1 className="text-[26px] leading-[1.2] font-semibold tracking-[-0.025em] text-foreground">
          {greetingWib(now)}
        </h1>
        <p className="mt-1 text-[13.5px] text-muted-foreground">Dans Label · {todayLabel}</p>
      </div>

      <section className="mt-5" aria-label="Ringkasan stok">
        {data ? (
          <InsetGroup>
            <a
              href="#/stok"
              className="app-control flex items-center justify-between gap-3 px-4 py-4 text-left"
            >
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-muted-foreground">Stok tersedia (Ready)</p>
                <p className="mt-1">
                  <QuantityValue value={catalogNumber.format(data.ready)} scale="hero" tone="ready" />
                </p>
              </div>
              <div className="flex items-center gap-2 text-right">
                <p className="text-[13px] text-muted-foreground tabular-nums">
                  {catalogNumber.format(data.models)} model · {catalogNumber.format(data.motifs)} motif
                </p>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              </div>
            </a>
            <dl className="grid grid-cols-2 divide-x divide-border/70 tabular-nums">
              <div className="px-4 py-3">
                <dt className="text-[13px] text-muted-foreground">Fisik</dt>
                <dd className="mt-1">
                  <QuantityValue value={catalogNumber.format(data.physical)} scale="group" />
                </dd>
              </div>
              <div className="px-4 py-3">
                <dt className="text-[13px] text-muted-foreground">Keep</dt>
                <dd className="mt-1">
                  <QuantityValue value={catalogNumber.format(data.keep)} scale="group" tone={data.keep > 0 ? "keep" : "foreground"} />
                </dd>
              </div>
            </dl>
          </InsetGroup>
        ) : summary.isPending ? (
          <CatalogState status={{ kind: "loading" }} />
        ) : null}
        {summary.isError && (
          <CatalogState
            status={{
              kind: "error",
              message: data ? "Ringkasan gagal diperbarui." : "Ringkasan gagal dimuat.",
              onRetry: () => { void summary.refetch(); },
            }}
          />
        )}
      </section>

      <section className="mt-6" aria-label="Aksi cepat">
        <SectionLabel>Aksi cepat</SectionLabel>
        <div className="grid grid-cols-4 gap-2">
          {quickActions.map(({ label, href, icon: Icon }) => {
            const primary = href === "#/pesanan/catat";
            return (
              <a
                key={href}
                href={href}
                className={
                  primary
                    ? "app-control flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-[14px] border border-transparent bg-primary px-1.5 py-2.5 text-center text-primary-foreground"
                    : "app-control flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-[14px] border border-border/80 bg-card px-1.5 py-2.5 text-center text-foreground dark:border-border/50"
                }
              >
                <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={primary ? 2 : 1.75} />
                <span className={`text-[12px] leading-tight max-[360px]:text-[11px] ${primary ? "font-semibold" : "font-medium"}`}>
                  {label}
                </span>
              </a>
            );
          })}
        </div>
        <InsetGroup className="mt-2.5">
          <a
            href="#/rekap"
            className="app-control flex min-h-[56px] items-center gap-3 px-4 py-3 text-left"
          >
            <FileText aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium text-foreground">Rekap Harian</span>
              <span className="block text-xs text-muted-foreground">Totalan penjualan &amp; kas 16.00 WIB</span>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          </a>
        </InsetGroup>
      </section>

      <section className="mt-6" aria-label="Perlu ditangani">
        <SectionLabel
          action={
            <a
              className="app-control flex min-h-11 items-center rounded-search px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground"
              href="#/pesanan"
            >
              Lihat semua
            </a>
          }
        >
          Perlu ditangani
        </SectionLabel>
        {data?.active === 0 && data.unpaid === 0 && data.refund_due === 0 && data.prepared === 0 && data.expiring === 0 ? (
          <CatalogState
            status={{
              kind: "empty",
              message: "Tidak ada tugas hari ini.",
              action: { label: "Cek stok", onClick: () => { window.location.hash = "/stok"; } },
            }}
          />
        ) : (
          <InsetGroup as="ul" ariaLabel="Daftar perlu ditangani">
            {work.map(({ label, count, detail, href, dot, color }) => (
              <li key={href}>
                <a
                  href={href}
                  className="app-control flex min-h-[56px] items-center gap-3 px-4 py-3 text-left"
                >
                  <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${count ? dot : "bg-muted-foreground/35"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium text-foreground wrap-anywhere">{label}</span>
                    {detail && count !== undefined && count > 0 && (
                      <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">{count} pesanan</span>
                    )}
                  </span>
                  {detail && count !== undefined && count > 0 ? (
                    <span className={`shrink-0 text-right text-[15.5px] font-semibold tabular-nums ${color}`}>
                      {detail}
                    </span>
                  ) : count !== undefined ? (
                    <span className={`min-w-5 text-right text-[18px] font-semibold tabular-nums ${count > 0 ? color : "text-muted-foreground"}`}>
                      {count}
                    </span>
                  ) : summary.isPending ? (
                    <span aria-hidden="true" className="h-4 w-7 animate-pulse rounded bg-secondary motion-reduce:animate-none" />
                  ) : null}
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                </a>
              </li>
            ))}
          </InsetGroup>
        )}
      </section>
    </AppLayout>
  );
}
