import { useRef, useState } from "react";
import { apiRequest, generateRequestKey, isUncertainMutationError } from "@/api/inventory";
import { InsetGroup } from "@/components/layout/inset-ui";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/confirm";
import {
  missingStockLines, reserveMissingStock, settleMissingStock,
  type MissingStockLine, type MissingStockRequest, type ReconcileSession,
} from "@/lib/reconcile-store";
import { fetchDbInstanceId, getCurrentDbInstanceId, reconcileOperation, setCurrentDbInstanceId } from "@/lib/uncertain-storage";
import type { Product } from "@/types/product";
import { maxStockChanges, type StockResult } from "./stock-api";

interface Preview {
  product: Product;
  revision: number;
  lines: MissingStockLine[];
}

export function ReconcileMissingPanel({ session, products, refresh, apply }: {
  session: ReconcileSession;
  products: readonly Product[];
  refresh: () => Promise<Product[]>;
  apply: (operation: Promise<ReconcileSession | undefined>) => Promise<ReconcileSession | undefined>;
}) {
  const [productId, setProductId] = useState<number>();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const sending = useRef(false);
  const pending = session.missingPending;
  const completed = new Set(session.completedModels ?? []);
  const matchedProducts = new Set(session.items.filter((item) => item.matchedMotifId).map((item) => item.matchedProductId));
  const models = products.filter((product) => matchedProducts.has(product.id) && !completed.has(product.id));
  const matched = (id: number) => new Set(session.items.filter((item) => item.matchedProductId === id && item.matchedMotifId !== undefined).map((item) => item.matchedMotifId!));

  async function review() {
    if (sending.current || !productId || pending || completed.has(productId)) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    setPreview(undefined);
    setMessage(undefined);
    try {
      const product = (await refresh()).find((entry) => entry.id === productId);
      if (!product) throw new Error("Model tidak lagi tersedia.");
      const lines = missingStockLines(product, matched(productId));
      if (lines.length > maxStockChanges) throw new Error("Terlalu banyak ukuran dalam satu model. Koreksi melalui detail stok.");
      setPreview({ product, revision: session.revision, lines });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Stok terbaru gagal dimuat.");
    } finally { sending.current = false; setBusy(false); }
  }

  async function execute(request: MissingStockRequest, retry: boolean) {
    if (retry) {
      const { db_instance_id } = await fetchDbInstanceId();
      if (db_instance_id !== request.dbInstanceId) throw new Error("Database berubah. Periksa riwayat sebelum melanjutkan.");
    }
    try {
      await apiRequest<StockResult>(`/api/products/${request.productId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": request.key },
        body: request.body,
      });
    } catch (caught) {
      if (isUncertainMutationError(caught)) throw new Error("Koreksi model belum terkonfirmasi. Ulangi dengan tombol Coba lagi.", { cause: caught });
      if (retry) {
        const outcome = await reconcileOperation(`stock:${request.productId}`, request.key, request.dbInstanceId);
        if (outcome.status !== "committed") {
          if (outcome.status === "aborted") await apply(settleMissingStock(session.id, request.key, false));
          throw new Error("Koreksi belum tercatat. Periksa ulang stok sebelum mengirim lagi.", { cause: caught });
        }
      } else {
        await apply(settleMissingStock(session.id, request.key, false));
        throw caught;
      }
    }
    await apply(settleMissingStock(session.id, request.key, true));
    setPreview(undefined);
    setProductId(undefined);
    setMessage(`${request.productName}: ${request.readyRemoved} pcs ready dikoreksi menjadi habis. Keep tetap dipertahankan.`);
    try { await refresh(); }
    catch { setError("Koreksi sudah tersimpan. Daftar stok belum berhasil diperbarui."); }
  }

  async function confirm() {
    if (sending.current || !preview || !preview.lines.length || preview.revision !== session.revision || pending) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const { product, lines } = preview;
      const readyRemoved = lines.reduce((sum, line) => sum + line.ready, 0);
      const agreed = await confirmAction(
        `Pastikan foto WA mencakup SELURUH motif ready model "${product.name}". ${readyRemoved} pcs ready dari motif yang tidak muncul akan dikurangi. Barang Keep tetap disisakan. Model lain tidak berubah.`,
        { title: "Konfirmasi motif habis?", confirmLabel: "Ya, tandai habis", cancelLabel: "Batal" },
      );
      if (!agreed) return;
      const dbInstanceId = getCurrentDbInstanceId() || (await fetchDbInstanceId()).db_instance_id;
      if (!dbInstanceId) throw new Error("Identitas database tidak tersedia.");
      setCurrentDbInstanceId(dbInstanceId);
      const request: MissingStockRequest = {
        productId: product.id, productName: product.name, key: generateRequestKey(), dbInstanceId,
        body: JSON.stringify({ reason: "koreksi", changes: lines.map((line) => line.change) }),
        count: lines.length, readyRemoved,
      };
      await apply(reserveMissingStock(session.id, preview.revision, request));
      setPreview(undefined);
      await execute(request, false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Koreksi model gagal diproses.");
      setPreview(undefined);
    } finally { sending.current = false; setBusy(false); }
  }

  async function retry() {
    if (sending.current || !pending) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try { await execute(pending, true); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Hasil koreksi belum pasti."); }
    finally { sending.current = false; setBusy(false); }
  }

  return <InsetGroup className="mt-4 p-4">
    <h2 className="text-sm font-semibold">Cocokkan semua stok per model</h2>
    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
      Pilih hanya model yang foto WA-nya lengkap. Motif yang tidak muncul dapat ditandai habis.
      Motif yang sudah cocok, model lain, dan barang Keep tidak ikut dikurangi.
    </p>
    {message && <p role="status" className="mt-2 text-sm text-ready">{message}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    {pending ? <div className="mt-3 rounded-search border border-keep/40 p-3">
      <p className="text-sm font-semibold">Koreksi {pending.productName} belum terkonfirmasi</p>
      <p className="mt-1 text-xs text-muted-foreground">{pending.readyRemoved} pcs ready · {pending.count} ukuran</p>
      <Button className="mt-3 h-11 w-full" disabled={busy} onClick={() => { void retry(); }}>Coba lagi koreksi model</Button>
    </div> : <>
      {completed.size > 0 && <p className="mt-2 text-xs text-ready">{completed.size} model sudah selesai.</p>}
      {models.length > 0 ? <>
        <label htmlFor="missing-model" className="mt-3 block text-xs font-medium">Model dengan foto lengkap</label>
        <select id="missing-model" className="mt-1 h-11 w-full rounded-search bg-secondary px-3 text-base"
          value={productId ?? ""} disabled={busy} onChange={(event) => {
            setProductId(Number(event.currentTarget.value) || undefined); setPreview(undefined); setError(undefined);
          }}>
          <option value="">Pilih model…</option>
          {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
        </select>
        <Button type="button" variant="secondary" className="mt-2 h-11 w-full" disabled={busy || !productId}
          onClick={() => { void review(); }}>{busy ? "Memeriksa…" : "Tinjau motif tidak muncul"}</Button>
      </> : <p className="mt-2 text-xs text-muted-foreground">Tidak ada model yang perlu ditinjau lagi.</p>}
      {preview && preview.revision !== session.revision && <p role="alert" className="mt-2 text-xs text-keep">Antrean berubah. Tinjau ulang sebelum menyimpan.</p>}
      {preview && preview.revision === session.revision && <div className="mt-3 border-t border-border pt-3">
        <p className="text-sm font-semibold">{preview.product.name}</p>
        {preview.lines.length ? <>
          <p className="mt-1 text-xs text-muted-foreground">
            {new Set(preview.lines.map((line) => line.motifId)).size} motif tidak muncul · {preview.lines.reduce((sum, line) => sum + line.ready, 0)} pcs ready
          </p>
          <ul className="mt-2 max-h-60 divide-y divide-border overflow-y-auto" aria-label="Motif tidak muncul di WA">
            {preview.lines.map((line) => <li key={line.change.variant_id} className="flex justify-between gap-2 py-2 text-xs">
              <span>{line.motifName} · {line.size}</span>
              <span className="text-right tabular-nums">{line.ready} ready → 0{line.change.expected_reserved > 0 ? ` · Keep ${line.change.expected_reserved} tetap` : ""}</span>
            </li>)}
          </ul>
          <Button className="mt-3 h-12 w-full" disabled={busy} onClick={() => { void confirm(); }}>Konfirmasi motif habis</Button>
        </> : <p className="mt-2 text-xs text-ready">Tidak ada motif ready lain untuk dihabiskan.</p>}
      </div>}
    </>}
  </InsetGroup>;
}
