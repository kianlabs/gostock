import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Download, Share2 } from "lucide-react";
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
  MAX_SHARE_PHOTOS, prepareShareFiles, shareCandidates, shareCaption, sharePhotoCaption, sharePlan,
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
  const [captionMode, setCaptionMode] = useState<"combined" | "per-photo">("per-photo");
  const [captionDraft, setCaptionDraft] = useState<{ key: string; text: string }>();
  const [perPhotoDrafts, setPerPhotoDrafts] = useState<{ key: string; texts: Record<number, string> }>();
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
  const perPhotoOverrides = perPhotoDrafts?.key === selectionKey ? perPhotoDrafts.texts : undefined;
  const staleCaption = ((!!captionDraft && captionDraft.key !== selectionKey)
    || (!!perPhotoDrafts && perPhotoDrafts.key !== selectionKey)) && selected.length > 0;
  const caption = captionOverride ?? shareCaption(selected);
  const photoCaptionFor = (item: ShareCandidate) => perPhotoOverrides?.[item.motifId] ?? sharePhotoCaption(item);
  const files = prepared?.key === selectionKey ? prepared.files : undefined;
  const stalePrepared = !!prepared && prepared.key !== selectionKey && selected.length > 0;
  const plan = files ? sharePlan(navigator, files, caption) : undefined;
  const secure = window.isSecureContext;

  function toggle(item: ShareCandidate) {
    setError(undefined);
    setNotice(undefined);
    setCaptionDraft(undefined);
    setPerPhotoDrafts(undefined);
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
      setError(new Error("HP ini tidak mendukung bagikan foto langsung. Simpan foto dan salin caption untuk kirim manual dari WhatsApp."));
      return;
    }
    const data: ShareData = currentPlan === "files-with-caption"
      ? { files, text: caption }
      : currentPlan === "files-only" ? { files } : { text: caption };
    setSharing(true);
    navigator.share(data)
      .then(() => {
        setNotice(currentPlan === "files-with-caption"
          ? "Share sheet foto + caption selesai dibuka. Ini belum bukti terkirim — periksa grup WhatsApp dan pastikan terkirim manual."
          : currentPlan === "files-only"
            ? "Share sheet foto selesai dibuka (HP ini tidak menerima caption bersama foto; salin caption lalu tempel manual). Ini belum bukti terkirim."
            : "Share sheet teks selesai dibuka (tanpa foto). Ini belum bukti terkirim — lampirkan foto manual di WhatsApp.");
        emitToast({ title: "Share sheet ditutup" });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setNotice("Bagikan dibatalkan. Foto dan caption masih siap di sini.");
        } else {
          setError(new Error("Bagikan gagal. Coba simpan foto dan salin caption, lalu kirim manual dari WhatsApp."));
        }
      })
      .finally(() => setSharing(false));
  }

  function shareSinglePhoto(index: number, text: string) {
    const file = files?.[index];
    if (!file || sharing) return;
    setError(undefined);
    setNotice(undefined);
    const singlePlan = sharePlan(navigator, [file], text);
    if (singlePlan !== "files-with-caption" && singlePlan !== "files-only") {
      setError(new Error("HP ini tidak mendukung bagikan foto langsung. Gunakan Salin lalu kirim manual dari WhatsApp."));
      return;
    }
    const payload: ShareData = singlePlan === "files-with-caption"
      ? { files: [file], text }
      : { files: [file] };
    setSharing(true);
    navigator.share(payload)
      .then(() => {
        setNotice(singlePlan === "files-with-caption"
          ? `Share sheet foto ${index + 1} + caption selesai dibuka. Ini belum bukti terkirim — pastikan terkirim manual di grup WhatsApp.`
          : `Share sheet foto ${index + 1} selesai dibuka (HP ini tidak menerima caption bersama foto; tekan Salin lalu tempel manual). Ini belum bukti terkirim.`);
        emitToast({ title: `Foto ${index + 1} dibuka di share sheet` });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") {
          setNotice("Bagikan dibatalkan. Foto dan caption masih siap di sini.");
        } else {
          setError(new Error("Bagikan gagal. Coba tekan Salin dan simpan foto, lalu kirim manual dari WhatsApp."));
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

  return <AppLayout navigation={{ activeTab: "stok" }}>
    <ScreenHeader title="Bagikan ke WhatsApp" back="#/beranda"
      subtitle="Foto stok sendiri yang ready saja. Grup dipilih dan dikirim manual." />
    {!secure && <p role="alert" className="mb-3 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
      Halaman ini belum HTTPS, jadi tombol bagikan bawaan HP tidak bisa dipakai. Salin caption dan simpan foto untuk kirim manual.
    </p>}
    <ol className="mb-4 grid gap-1 rounded-motif bg-card p-4 text-sm text-muted-foreground">
      <li>1. Centang foto (maksimal {MAX_SHARE_PHOTOS}).</li>
      <li>2. Tekan <strong className="text-foreground">Siapkan foto</strong>, lalu <strong className="text-foreground">Bagikan semua + caption</strong>.</li>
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
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground" role="status">
            {selected.length} dari {MAX_SHARE_PHOTOS} foto dipilih · {visible.length} motif ready berfoto
          </p>
          {selected.length > 0 && (
            <Button type="button" variant="secondary" className="h-11 rounded-full px-3 text-xs font-semibold"
              onClick={() => sharePanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              Lihat caption &amp; bagikan ↓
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
                    className="app-control flex w-full items-center gap-3 rounded-motif bg-card p-2.5 text-left"
                    onClick={() => setOpenedModels((current) => ({ ...current, [group.productId]: !open }))}>
                    <span className="h-14 w-11 shrink-0 overflow-hidden rounded-photo bg-secondary">
                      <CatalogPhoto photo={{ src: group.cover, alt: "" }} placeholder="Foto" className="h-full w-full" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold wrap-anywhere">{group.productName}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                        {group.items.length} motif · {group.ready} ready
                        {chosenInModel > 0 && <span className="ml-2 font-medium text-info">{chosenInModel} dipilih</span>}
                      </span>
                    </span>
                    <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
                  </button>
                  <div className="app-collapse" data-open={open ? "true" : "false"} aria-hidden={!open} inert={!open}>
                    <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={`Foto ${group.productName}`}>
                      {group.items.map((item) => {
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
                            <span className="mt-2 block text-sm font-semibold wrap-anywhere">{item.motifName}</span>
                            <span className="block text-sm font-semibold">
                              {prices.length === 1 ? formatRupiah(prices[0]) : `${formatRupiah(Math.min(...prices))}–${formatRupiah(Math.max(...prices))}`}
                            </span>
                            <span className="block text-xs text-ready">{item.ready} ready · {item.sizes.map((size) => size.size).join(", ")}</span>
                          </button>
                        </li>;
                      })}
                    </ul>
                  </div>
                </li>;
              })}
            </ul>}

        {selected.length > 0 && <section ref={sharePanelRef} className="mt-5 grid gap-3" aria-label="Caption dan bagikan">
          <div className="grid gap-2 sm:grid-cols-2">
            {!files
              ? <Button type="button" className="h-[54px] rounded-motif text-base font-semibold"
                  disabled={preparing} onClick={() => { void prepare(); }}>
                  {preparing ? "Menyiapkan foto…" : `Siapkan ${selected.length} foto`}
                </Button>
              : <Button type="button" className="h-[54px] gap-2 rounded-motif text-base font-semibold"
                  disabled={sharing || !secure || plan === "fallback"} onClick={share}>
                  <Share2 aria-hidden="true" className="size-5" />
                  {sharing ? "Membuka bagikan…"
                    : plan === "files-with-caption"
                      ? `Bagikan semua (${selected.length} foto) + caption`
                      : plan === "caption-only"
                        ? "Bagikan teks saja (tanpa foto)"
                        : `Bagikan semua (${selected.length} foto)`}
                </Button>}
            <Button type="button" variant="secondary" className="h-[54px] gap-2 rounded-motif text-base"
              disabled={!caption} onClick={() => { void copyText(caption, "Caption"); }}>
              <Copy aria-hidden="true" className="size-5" /> Salin caption
            </Button>
            {files && <Button type="button" variant="secondary" className="h-[54px] gap-2 rounded-motif text-base"
              onClick={savePhotos}>
              <Download aria-hidden="true" className="size-5" /> Simpan foto
            </Button>}
          </div>
          {staleCaption && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau pilihan motif berubah sejak caption diedit. Caption direset mengikuti data terbaru; periksa kembali sebelum membagikan.
          </p>}
          {stalePrepared && <p role="alert" className="rounded-search bg-keep/15 p-3 text-sm text-keep">
            Data stok, harga, atau foto berubah sejak disiapkan. Tekan Siapkan foto ulang sebelum membagikan.
          </p>}
          {plan === "fallback" && secure && <p className="rounded-search bg-secondary p-3 text-sm text-muted-foreground">
            HP ini tidak mendukung bagikan foto langsung. Simpan foto dan salin caption, lalu kirim manual dari WhatsApp.
          </p>}
          <div className="flex flex-wrap gap-2" role="group" aria-label="Mode caption">
            <Button type="button" variant={captionMode === "per-photo" ? "default" : "secondary"}
              className="h-11 rounded-full px-4 text-sm"
              aria-pressed={captionMode === "per-photo"}
              onClick={() => setCaptionMode("per-photo")}>
              Caption per foto
            </Button>
            <Button type="button" variant={captionMode === "combined" ? "default" : "secondary"}
              className="h-11 rounded-full px-4 text-sm"
              aria-pressed={captionMode === "combined"}
              onClick={() => setCaptionMode("combined")}>
              Teks harga penutup
            </Button>
          </div>
          {captionMode === "combined" ? (
            <label className="grid gap-1.5 text-sm text-muted-foreground">
              Teks penutup terpisah (nama model &amp; harga)
              <textarea value={caption} rows={Math.min(8, caption.split("\n").length + 1)}
                onChange={(event) => setCaptionDraft({ key: selectionKey, text: event.currentTarget.value })}
                className="min-h-11 w-full min-w-0 rounded-search bg-secondary px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
            </label>
          ) : (
            <div className="grid gap-3">
              <ul className="grid gap-3" aria-label="Caption per foto">
                {selected.map((item, index) => {
                  const text = photoCaptionFor(item);
                  return <li key={item.motifId} className="grid gap-2 rounded-motif bg-card p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">
                        {index + 1}. {item.productName} — {item.motifName}
                      </p>
                      <Button type="button" variant="secondary" className="h-11 shrink-0 gap-1.5 rounded-full px-3 text-sm"
                        onClick={() => { void copyText(text, `Caption foto ${index + 1}`); }}>
                        <Copy aria-hidden="true" className="size-4" /> Salin
                      </Button>
                    </div>
                    <input value={text}
                      aria-label={`Caption foto ${index + 1} ${item.productName} ${item.motifName}`}
                      onChange={(event) => setPerPhotoDrafts({
                        key: selectionKey,
                        texts: { ...(perPhotoOverrides ?? {}), [item.motifId]: event.currentTarget.value },
                      })}
                      className="min-h-11 w-full min-w-0 rounded-search bg-secondary px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
                    {files?.[index] && (
                      <Button type="button" className="h-11 gap-2 rounded-full px-4 text-sm font-semibold"
                        disabled={sharing || !secure}
                        onClick={() => shareSinglePhoto(index, text)}>
                        <Share2 aria-hidden="true" className="size-4" /> Bagikan foto {index + 1} + caption
                      </Button>
                    )}
                  </li>;
                })}
              </ul>
              <div className="grid gap-2 rounded-motif bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">Teks penutup (kirim terpisah di akhir)</p>
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" className="h-11 shrink-0 gap-1.5 rounded-full px-3 text-sm"
                      onClick={() => { void copyText(caption, "Teks penutup"); }}>
                      <Copy aria-hidden="true" className="size-4" /> Salin
                    </Button>
                    {secure && typeof navigator.share === "function" && (
                      <Button type="button" className="h-11 shrink-0 gap-1.5 rounded-full px-3 text-sm font-semibold"
                        disabled={sharing || !caption}
                        onClick={shareClosingText}>
                        <Share2 aria-hidden="true" className="size-4" /> Bagikan teks
                      </Button>
                    )}
                  </div>
                </div>
                <textarea value={caption} rows={Math.min(6, caption.split("\n").length + 1)}
                  aria-label="Teks penutup model dan harga"
                  onChange={(event) => setCaptionDraft({ key: selectionKey, text: event.currentTarget.value })}
                  className="min-h-11 w-full min-w-0 rounded-search bg-secondary px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
              </div>
            </div>
          )}
        </section>}
      </>}
    <div className="mt-3 grid gap-2">
      <Feedback error={error} pending={preparing} pendingLabel="Menyiapkan foto…" />
      {notice && <p role="status" className="rounded-search bg-card p-3 text-sm text-ready">{notice}</p>}
    </div>
  </AppLayout>;
}
