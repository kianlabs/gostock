import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Download, Share2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { catalogNumber, formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogPhoto } from "@/components/catalog/catalog-photo";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { QuantityValue } from "@/components/layout/inset-ui";
import { Feedback, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import {
  MAX_SHARE_PHOTOS, prepareShareFiles, shareCandidates, shareCaption, sharePlan,
  type ShareCandidate,
} from "@/lib/whatsapp-share";

export function WhatsAppShareScreen() {
  const catalog = useQuery({
    queryKey: productsQueryKey,
    queryFn: ({ signal }) => fetchProducts(signal),
    refetchOnMount: "always",
  });
  const [search, setSearch] = useState("");
  const [openedModels, setOpenedModels] = useState<Record<number, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [captionDraft, setCaptionDraft] = useState<{ key: string; text: string }>();
  const [prepared, setPrepared] = useState<{ key: string; files: File[] }>();
  const [preparing, setPreparing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState<string>();
  const prepareAbort = useRef<AbortController>(undefined);
  const sharePanelRef = useRef<HTMLElement>(null);

  const candidates = useMemo(() => shareCandidates(catalog.data ?? []), [catalog.data]);
  const query = search.trim().toLowerCase();
  const visible = query
    ? candidates.filter((item) => `${item.productName} ${item.motifName}`.toLowerCase().includes(query))
    : candidates;
  const modelGroups = useMemo(() => {
    const map = new Map<number, { productId: number; productName: string; cover: string; ready: number; items: ShareCandidate[] }>();
    for (const item of visible) {
      const existing = map.get(item.productId);
      if (existing) {
        existing.items.push(item);
        existing.ready += item.ready;
      } else {
        map.set(item.productId, {
          productId: item.productId,
          productName: item.productName,
          cover: item.thumbnailUrl ?? item.photoUrl,
          ready: item.ready,
          items: [item],
        });
      }
    }
    return [...map.values()];
  }, [visible]);
  const selected = candidates.filter((item) => selectedIds.has(item.motifId));
  // Ikat foto dan caption yang diubah ke snapshot katalog lengkap (foto, ready,
  // ukuran, dan harga) agar refetch yang mengubah stok/harga langsung
  // membatalkan payload dan caption lama tanpa mengirim stale diam-diam (NEW13).
  const selectionKey = selected.map((item) =>
    `${item.motifId}:${item.productName}:${item.motifName}:${item.photoUrl}:${item.ready}:${item.sizes.map((s) => `${s.size}=${s.ready}@${s.price}`).join(",")}`,
  ).join("|");
  const captionOverride = captionDraft?.key === selectionKey ? captionDraft.text : undefined;
  const staleCaption = !!captionDraft && captionDraft.key !== selectionKey && selected.length > 0;
  const caption = captionOverride ?? shareCaption(selected);
  const files = prepared?.key === selectionKey ? prepared.files : undefined;
  const stalePrepared = !!prepared && prepared.key !== selectionKey && selected.length > 0;
  const plan = files ? sharePlan(navigator, files, "") : undefined;
  const secure = window.isSecureContext;

  function toggle(item: ShareCandidate) {
    setError(undefined);
    setNotice(undefined);
    setCaptionDraft(undefined);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(item.motifId)) next.delete(item.motifId);
      else if (next.size >= MAX_SHARE_PHOTOS) {
        setError(new Error(`Maksimal ${MAX_SHARE_PHOTOS} foto sekali bagikan. Hilangkan satu dulu.`));
        return current;
      } else next.add(item.motifId);
      return next;
    });
  }

  async function prepare() {
    if (preparing || selected.length === 0) return;
    setPreparing(true);
    setError(undefined);
    setNotice(undefined);
    const controller = new AbortController();
    prepareAbort.current = controller;
    try {
      const result = await prepareShareFiles(selected, controller.signal);
      setPrepared({ key: selectionKey, files: result });
      const totalKb = Math.round(result.reduce((sum, file) => sum + file.size, 0) / 1024);
      setNotice(`${result.length} foto siap dibagikan (${totalKb} KB). Tekan Bagikan, lalu pilih grup WhatsApp sendiri.`);
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === "AbortError")) {
        setError(caught instanceof Error ? caught : new Error("Foto gagal disiapkan."));
      }
    } finally {
      setPreparing(false);
    }
  }

  // Harus dipanggil langsung dari tekanan tombol, tanpa await sebelumnya,
  // agar Safari menganggapnya gestur pengguna.
  function share() {
    if (!files || sharing) return;
    setError(undefined);
    setNotice(undefined);
    const currentPlan = sharePlan(navigator, files, "");
    if (currentPlan !== "files-only") {
      setError(new Error("HP ini tidak mendukung bagikan foto langsung. Simpan foto dan salin caption untuk kirim manual dari WhatsApp."));
      return;
    }
    setSharing(true);
    navigator.share({ files })
      .then(() => {
        setNotice("Share sheet semua foto selesai dibuka (tanpa caption menempel). Ini belum bukti terkirim — pastikan terkirim manual di grup WhatsApp, lalu kirim teks penutup terpisah.");
        emitToast({ title: "Share sheet ditutup" });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setNotice("Bagikan dibatalkan. Foto dan teks masih siap di sini.");
        } else {
          setError(new Error("Bagikan gagal. Coba simpan foto dan salin teks, lalu kirim manual dari WhatsApp."));
        }
      })
      .finally(() => setSharing(false));
  }

  function shareClosingText() {
    if (!caption || sharing || !navigator.share) return;
    setError(undefined);
    setNotice(undefined);
    setSharing(true);
    navigator.share({ text: caption })
      .then(() => {
        setNotice("Share sheet teks penutup selesai dibuka. Ini belum bukti terkirim — pastikan terkirim manual di grup WhatsApp.");
        emitToast({ title: "Teks penutup dibuka di share sheet" });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setNotice("Bagikan teks dibatalkan.");
        } else {
          setError(new Error("Bagikan teks gagal. Tekan Salin lalu tempel manual di WhatsApp."));
        }
      })
      .finally(() => setSharing(false));
  }

  async function copyText(text: string, label: string) {
    if (!text) return;
    setError(undefined);
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} tersalin. Tempel di grup WhatsApp secara terpisah.`);
      emitToast({ title: `${label} tersalin` });
    } catch {
      setError(new Error(`${label} gagal disalin otomatis. Tekan lama teks lalu pilih Salin.`));
    }
  }

  function savePhotos() {
    if (!files) return;
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    setNotice("Foto disimpan. Buka WhatsApp, pilih grup, lalu lampirkan foto dari galeri/unduhan.");
  }

  return <AppLayout navigation={{ activeTab: "menu" }}>
    <ScreenHeader title="Bagikan ke WhatsApp" back={getSectionReturnHash("bagikan", "#/beranda")}
      subtitle="Foto stok sendiri yang ready saja. Grup dipilih dan dikirim manual." />
    {!secure && <p role="alert" className="mb-3 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
      Halaman ini belum HTTPS, jadi tombol bagikan bawaan HP tidak bisa dipakai. Salin caption dan simpan foto untuk kirim manual.
    </p>}
    <ol className="mb-4 grid gap-1 rounded-[14px] border border-border/80 bg-card p-4 text-[13px] text-muted-foreground dark:border-border/50">
      <li>1. Centang foto (maksimal {MAX_SHARE_PHOTOS}).</li>
      <li>2. Tekan <strong className="text-foreground">Siapkan foto</strong>, lalu <strong className="text-foreground">Bagikan semua foto</strong> (tanpa caption menempel).</li>
      <li>3. Tulis caption per foto di WhatsApp, lalu kirim teks harga penutup terpisah.</li>
    </ol>

    {catalog.isPending ? <CatalogState status={{ kind: "loading" }} />
      : catalog.isError && !catalog.data ? <CatalogState status={{
          kind: "error", message: "Daftar stok gagal dimuat.",
          onRetry: () => { void catalog.refetch(); },
        }} />
      : candidates.length === 0 ? <CatalogState status={{
          kind: "empty",
          message: "Belum ada stok ready dengan foto. Tambah stok dan foto motif dulu.",
          action: { label: "Ke Stok barang", onClick: () => { window.location.hash = "/stok"; } },
        }} />
      : <>
        <CatalogSearch label="Cari model atau motif" search={{ value: search, onChange: setSearch }} className="min-h-[48px]" />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground" role="status">
            {selected.length} dari {MAX_SHARE_PHOTOS} foto dipilih · {visible.length} motif ready berfoto
          </p>
          {selected.length > 0 && (
            <Button type="button" variant="secondary" className="h-11 rounded-full px-3 text-xs font-semibold"
              onClick={() => sharePanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              Lihat teks &amp; bagikan ↓
            </Button>
          )}
        </div>
        {visible.length === 0
          ? <div className="mt-3"><CatalogState status={{ kind: "empty", message: "Motif tidak ditemukan." }} /></div>
          : <ul className="mt-3 grid gap-2" aria-label="Pilih model untuk dibagikan">
              {modelGroups.map((group) => {
                const open = !!query || !!openedModels[group.productId];
                const chosenInModel = group.items.filter((item) => selectedIds.has(item.motifId)).length;
                return <li key={group.productId}>
                  <button type="button" aria-expanded={open}
                    className="app-control flex w-full items-center gap-3 rounded-[14px] border border-border/80 bg-card px-3.5 py-2.5 text-left dark:border-border/50"
                    onClick={() => setOpenedModels((current) => ({ ...current, [group.productId]: !open }))}>
                    <span className="h-14 w-11 shrink-0 overflow-hidden rounded-photo bg-secondary">
                      <CatalogPhoto photo={{ src: group.cover, alt: "" }} placeholder="Foto" className="h-full w-full" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-semibold text-foreground wrap-anywhere">{group.productName}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                        {group.items.length} motif
                        {chosenInModel > 0 && <span className="ml-2 font-medium text-info">· {chosenInModel} dipilih</span>}
                      </span>
                    </span>
                    <QuantityValue value={catalogNumber.format(group.ready)} scale="group" tone="ready" className="shrink-0" />
                    <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
                  </button>
                  <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
                    <div>
                      <ul className="grid grid-cols-2 gap-2.5 pt-2 sm:grid-cols-3" aria-label={`Foto ${group.productName}`}>
                        {group.items.map((item) => {
                          const checked = selectedIds.has(item.motifId);
                          const prices = [...new Set(item.sizes.map((size) => size.price))];
                          return <li key={item.motifId} className="min-w-0">
                            <button type="button" aria-pressed={checked} onClick={() => toggle(item)}
                              aria-label={`${checked ? "Batalkan" : "Pilih"} ${item.productName} ${item.motifName}`}
                              className={`app-control block w-full min-w-0 rounded-[14px] border bg-card p-2 text-left ${checked ? "border-primary" : "border-border/80 dark:border-border/50"}`}>
                              <span className="relative block">
                                <CatalogPhoto photo={{ src: item.thumbnailUrl ?? item.photoUrl, alt: "" }}
                                  placeholder="Foto motif" className="rounded-photo" />
                                <span aria-hidden="true" className={`absolute top-2 right-2 grid size-9 place-items-center rounded-full border ${checked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card/90 text-muted-foreground"}`}>
                                  {checked && <Check className="size-4" />}
                                </span>
                              </span>
                              <span className="mt-2 block truncate text-[14px] font-semibold text-foreground">{item.motifName}</span>
                              <span className="block text-xs font-medium text-muted-foreground tabular-nums">
                                {prices.length === 1 ? formatRupiah(prices[0]) : `${formatRupiah(Math.min(...prices))}–${formatRupiah(Math.max(...prices))}`}
                              </span>
                              <span className="mt-1 flex flex-wrap items-baseline justify-between gap-1">
                                <QuantityValue value={catalogNumber.format(item.ready)} scale="order" tone="ready" />
                                <span className="text-xs font-medium text-muted-foreground">{item.sizes.map((size) => size.size).join(", ")}</span>
                              </span>
                            </button>
                          </li>;
                        })}
                      </ul>
                    </div>
                  </div>
                </li>;
              })}
            </ul>}

        {selected.length > 0 && <section ref={sharePanelRef} className="mt-5 grid gap-3" aria-label="Teks penutup dan bagikan">
          <label className="grid gap-1.5 text-sm text-muted-foreground">
            Teks penutup terpisah (nama model &amp; harga)
            <textarea value={caption} rows={Math.min(8, caption.split("\n").length + 1)}
              onChange={(event) => setCaptionDraft({ key: selectionKey, text: event.currentTarget.value })}
              className="min-h-11 w-full min-w-0 rounded-search bg-secondary px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
          {staleCaption && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau pilihan motif berubah sejak teks diedit. Teks direset mengikuti data terbaru; periksa kembali sebelum membagikan.
          </p>}
          {stalePrepared && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau foto berubah sejak disiapkan. Tekan Siapkan foto ulang sebelum membagikan.
          </p>}
          {plan === "fallback" && secure && <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground">
            HP ini tidak mendukung bagikan foto langsung. Simpan foto dan salin teks, lalu kirim manual dari WhatsApp.
          </p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {!files
              ? <Button type="button" className="h-[54px] rounded-motif text-base font-semibold"
                  disabled={preparing} onClick={() => { void prepare(); }}>
                  {preparing ? "Menyiapkan foto…" : `Siapkan ${selected.length} foto`}
                </Button>
              : <Button type="button" className="h-[54px] gap-2 rounded-motif text-base font-semibold"
                  disabled={sharing || !secure || plan !== "files-only"} onClick={share}>
                  <Share2 aria-hidden="true" className="size-5" />
                  {sharing ? "Membuka bagikan…" : `Bagikan semua (${selected.length} foto)`}
                </Button>}
            <Button type="button" variant="secondary" className="h-[54px] gap-2 rounded-motif text-base"
              disabled={!caption} onClick={() => { void copyText(caption, "Teks penutup"); }}>
              <Copy aria-hidden="true" className="size-5" /> Salin teks
            </Button>
            {secure && typeof navigator.share === "function" && <Button type="button" variant="secondary"
              className="h-[54px] gap-2 rounded-motif text-base"
              disabled={sharing || !caption} onClick={shareClosingText}>
              <Share2 aria-hidden="true" className="size-5" /> Bagikan teks
            </Button>}
            {files && <Button type="button" variant="secondary" className="h-[54px] gap-2 rounded-motif text-base"
              onClick={savePhotos}>
              <Download aria-hidden="true" className="size-5" /> Simpan foto
            </Button>}
          </div>
        </section>}
      </>}
    <div className="mt-3 grid gap-2">
      <Feedback error={error} pending={preparing} pendingLabel="Menyiapkan foto…" />
      {notice && <p role="status" className="rounded-search bg-card p-3 text-sm text-ready">{notice}</p>}
    </div>
  </AppLayout>;
}
