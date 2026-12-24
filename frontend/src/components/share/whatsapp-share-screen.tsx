import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Download, Share2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { fetchProducts, productsQueryKey } from "@/api/products";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { CatalogPhoto } from "@/components/catalog/catalog-photo";
import { CatalogSearch, CatalogState } from "@/components/catalog/catalog-ui";
import { AppLayout } from "@/components/layout/app-layout";
import { Feedback, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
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
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [captionDraft, setCaptionDraft] = useState<{ key: string; text: string }>();
  const [prepared, setPrepared] = useState<{ key: string; files: File[] }>();
  const [preparing, setPreparing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState<string>();
  const prepareAbort = useRef<AbortController>(undefined);

  const candidates = useMemo(() => shareCandidates(catalog.data ?? []), [catalog.data]);
  const query = search.trim().toLowerCase();
  const visible = query
    ? candidates.filter((item) => `${item.productName} ${item.motifName}`.toLowerCase().includes(query))
    : candidates;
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
  const plan = files ? sharePlan(navigator, files, caption) : undefined;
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
    const currentPlan = sharePlan(navigator, files, caption);
    if (currentPlan === "fallback") {
      setError(new Error("HP ini tidak mendukung bagikan foto langsung. Salin caption, lalu simpan foto dan kirim manual dari WhatsApp."));
      return;
    }
    const data: ShareData = currentPlan === "files-with-caption"
      ? { files, text: caption }
      : currentPlan === "files-only" ? { files } : { text: caption };
    setSharing(true);
    navigator.share(data)
      .then(() => {
        setNotice(currentPlan === "files-only"
          ? "Share sheet selesai dibuka (foto saja, tanpa caption). Ini belum bukti terkirim — salin caption lalu periksa dan kirim manual di grup WhatsApp."
          : currentPlan === "caption-only"
            ? "Share sheet selesai dibuka (teks saja, tanpa foto). Ini belum bukti terkirim — periksa grup WhatsApp dan lampirkan foto manual."
            : "Share sheet selesai dibuka. Ini belum bukti pesan terkirim — periksa grup WhatsApp dan pastikan terkirim manual.");
        emitToast({ title: "Share sheet ditutup" });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setNotice("Bagikan dibatalkan. Foto dan caption masih siap di sini.");
        } else {
          setError(new Error("Bagikan gagal. Coba salin caption dan simpan foto, lalu kirim manual dari WhatsApp."));
        }
      })
      .finally(() => setSharing(false));
  }

  async function copyCaption() {
    if (!caption) return;
    setError(undefined);
    try {
      await navigator.clipboard.writeText(caption);
      setNotice("Caption tersalin. Tempel di grup WhatsApp setelah foto terkirim.");
    } catch {
      setError(new Error("Caption gagal disalin otomatis. Tekan lama teks caption lalu pilih Salin."));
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

  return <AppLayout navigation={{ activeTab: "stok" }}>
    <ScreenHeader title="Bagikan ke WhatsApp" back="#/beranda"
      subtitle="Foto stok sendiri yang ready saja. Grup dipilih dan dikirim manual." />
    {!secure && <p role="alert" className="mb-3 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
      Halaman ini belum HTTPS, jadi tombol bagikan bawaan HP tidak bisa dipakai. Salin caption dan simpan foto untuk kirim manual.
    </p>}
    <ol className="mb-4 grid gap-1 rounded-motif bg-card p-4 text-sm text-muted-foreground">
      <li>1. Centang foto (maksimal {MAX_SHARE_PHOTOS}).</li>
      <li>2. Tekan <strong className="text-foreground">Siapkan foto</strong>, lalu <strong className="text-foreground">Bagikan</strong>.</li>
      <li>3. Pilih grup WhatsApp sendiri, periksa, lalu kirim manual.</li>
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
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          {selected.length} dari {MAX_SHARE_PHOTOS} foto dipilih · {visible.length} motif ready berfoto
        </p>
        {visible.length === 0
          ? <div className="mt-3"><CatalogState status={{ kind: "empty", message: "Motif tidak ditemukan." }} /></div>
          : <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Pilih foto untuk dibagikan">
              {visible.map((item) => {
                const checked = selectedIds.has(item.motifId);
                const prices = [...new Set(item.sizes.map((size) => size.price))];
                return <li key={item.motifId} className="min-w-0">
                  <button type="button" aria-pressed={checked} onClick={() => toggle(item)}
                    aria-label={`${checked ? "Batalkan" : "Pilih"} ${item.productName} ${item.motifName}`}
                    className="app-control block w-full min-w-0 rounded-motif bg-card p-2 text-left">
                    <span className="relative block">
                      <CatalogPhoto photo={{ src: item.thumbnailUrl ?? item.photoUrl, alt: "" }}
                        placeholder="Foto motif" className="rounded-photo" />
                      <span aria-hidden="true" className={`absolute top-2 right-2 grid size-11 place-items-center rounded-full border ${checked ? "bg-primary text-primary-foreground" : "bg-card/90 text-muted-foreground"}`}>
                        {checked && <Check className="size-5" />}
                      </span>
                    </span>
                    <span className="mt-2 block font-semibold wrap-anywhere">{item.productName}</span>
                    <span className="block text-sm text-muted-foreground wrap-anywhere">{item.motifName}</span>
                    <span className="block text-sm font-semibold">
                      {prices.length === 1 ? formatRupiah(prices[0]) : `${formatRupiah(Math.min(...prices))}–${formatRupiah(Math.max(...prices))}`}
                    </span>
                    <span className="block text-xs text-ready">{item.ready} ready · {item.sizes.map((size) => size.size).join(", ")}</span>
                  </button>
                </li>;
              })}
            </ul>}

        {selected.length > 0 && <section className="mt-5 grid gap-3" aria-label="Caption dan bagikan">
          <label className="grid gap-1.5 text-sm text-muted-foreground">
            Caption (bisa diubah)
            <textarea value={caption} rows={Math.min(14, caption.split("\n").length + 1)}
              onChange={(event) => setCaptionDraft({ key: selectionKey, text: event.currentTarget.value })}
              className="min-h-11 w-full min-w-0 rounded-search bg-secondary px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          </label>
          {staleCaption && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau pilihan motif berubah sejak caption diedit. Caption direset mengikuti data terbaru; periksa kembali sebelum membagikan.
          </p>}
          {stalePrepared && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau foto berubah sejak disiapkan. Tekan Siapkan foto ulang sebelum membagikan.
          </p>}
          {plan === "files-only" && <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground">
            HP ini membagikan foto tanpa caption. Salin caption dulu, lalu tempel di grup setelah foto terkirim.
          </p>}
          {plan === "caption-only" && <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground">
            HP ini hanya mendukung bagikan teks tanpa foto. Simpan foto lalu lampirkan manual di WhatsApp.
          </p>}
          {plan === "fallback" && secure && <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground">
            HP ini tidak mendukung bagikan foto langsung. Salin caption dan simpan foto, lalu kirim manual dari WhatsApp.
          </p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {!files
              ? <Button type="button" className="h-[54px] rounded-motif text-base font-semibold"
                  disabled={preparing} onClick={() => { void prepare(); }}>
                  {preparing ? "Menyiapkan foto…" : `Siapkan ${selected.length} foto`}
                </Button>
              : <Button type="button" className="h-[54px] gap-2 rounded-motif text-base font-semibold"
                  disabled={sharing || !secure} onClick={share}>
                  <Share2 aria-hidden="true" className="size-5" />
                  {sharing ? "Membuka bagikan…"
                    : plan === "files-with-caption" ? "Bagikan foto + caption"
                    : plan === "caption-only" ? "Bagikan caption saja (tanpa foto)"
                    : "Bagikan foto (tanpa caption)"}
                </Button>}
            <Button type="button" variant="secondary" className="h-[54px] gap-2 rounded-motif text-base"
              disabled={!caption} onClick={() => { void copyCaption(); }}>
              <Copy aria-hidden="true" className="size-5" /> Salin caption
            </Button>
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
