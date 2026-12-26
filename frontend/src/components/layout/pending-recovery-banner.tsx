import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { customerKey } from "@/api/customers";
import { dashboardKey } from "@/api/dashboard";
import { financeKey } from "@/api/finance";
import { executePendingUndo } from "@/api/inventory-undo";
import { isUncertainMutationError } from "@/api/inventory";
import { ordersKey } from "@/api/orders";
import { paymentAccountsKey } from "@/api/payments";
import { productsQueryKey } from "@/api/products";
import { partnerStoresKey, synergyKey } from "@/api/synergy";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/confirm";
import {
  isPendingUndoActive, listPendingUndos, subscribePendingUndos, type PendingUndoRecord,
} from "@/lib/pending-undo";
import { emitToast } from "@/lib/toast";
import {
  changePendingStorage, fetchDbInstanceId, isPendingActive, listPendingMutations, reconcileOperation,
  removePendingMutation, setCurrentDbInstanceId, subscribePendingMutations,
  updatePendingMutation, type PendingMutationRecord,
} from "@/lib/uncertain-storage";

// Banner pemulihan global dengan keputusan terminal atomik dari server
// (POST /api/operations/reconcile — EXT006-A/B/C/PRIV/UX).
// Tidak pernah membuka kunci berdasarkan timeout atau raw not_found.
export function PendingRecoveryBanner() {
  const queryClient = useQueryClient();
  const [records, setRecords] = useState<PendingMutationRecord[]>(() =>
    listPendingMutations().filter((entry) => !isPendingActive(entry.opId)));
  const [undoRecords, setUndoRecords] = useState<PendingUndoRecord[]>(() =>
    listPendingUndos().filter((entry) => !isPendingUndoActive(entry.id)));
  const [busyKey, setBusyKey] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const sync = () => {
      setRecords(listPendingMutations().filter((entry) => !isPendingActive(entry.opId)));
      setUndoRecords(listPendingUndos().filter((entry) => !isPendingUndoActive(entry.id)));
    };
    sync();
    const unsubscribe = subscribePendingMutations(sync);
    const unsubscribeUndo = subscribePendingUndos(sync);
    const controller = new AbortController();
    fetchDbInstanceId(controller.signal)
      .then((res) => {
        if (res.db_instance_id) setCurrentDbInstanceId(res.db_instance_id);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      unsubscribe();
      unsubscribeUndo();
    };
  }, []);

  if (records.length === 0 && undoRecords.length === 0) return null;

  async function refreshAll() {
    await Promise.all([
      ordersKey, productsQueryKey, dashboardKey, ["stock-history"], [...customerKey, "list"],
      synergyKey, partnerStoresKey, financeKey, paymentAccountsKey,
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey: queryKey as never })));
  }

  async function reconcile(record: PendingMutationRecord) {
    setBusyKey(record.opId);
    setErrors((current) => {
      const next = { ...current };
      delete next[record.opId];
      return next;
    });
    try {
      const result = await reconcileOperation(record.scope, record.opId, record.dbInstanceId || undefined);
      setCurrentDbInstanceId(result.db_instance_id);
      if (result.status === "db_mismatch") {
        await changePendingStorage(() => updatePendingMutation(record.opId, { dbMismatch: true, uncertain: true }));
        setErrors((current) => ({
          ...current,
          [record.opId]: "Database server berbeda atau di-reset sejak transaksi tertunda. Periksa riwayat sebelum menghapus pengingat ini.",
        }));
        return;
      }
      if (result.status === "committed") {
        const removed = await changePendingStorage(() => removePendingMutation(record.scope, record.opId, "committed", undefined, result.order_id));
        if (!removed.ok) throw new Error(removed.error);
        await refreshAll();
        emitToast({
          title: "Transaksi sebelumnya terkonfirmasi",
          detail: `${record.kindLabel} sudah tersimpan di server.`,
        });
        return;
      }
      // status === "aborted": server telah memasang cancellation fence atomik;
      // request lama yang terlambat tiba dijamin ditolak 409 tanpa efek ganda.
      const removed = await changePendingStorage(() => removePendingMutation(record.scope, record.opId, "aborted"));
      if (!removed.ok) throw new Error(removed.error);
      await refreshAll();
      emitToast({
        title: "Transaksi sebelumnya dibatalkan",
        detail: `${record.kindLabel} belum tercatat dan telah diblokir agar tidak duplikat. Silakan periksa isian lalu kirim ulang bila diperlukan.`,
      });
    } catch (error) {
      setErrors((current) => ({
        ...current,
        [record.opId]: error instanceof Error ? error.message : "Status server belum dapat diperiksa.",
      }));
    } finally {
      setBusyKey(undefined);
    }
  }

  async function clearManualReview(record: PendingMutationRecord) {
    if (!record.dbMismatch && !record.legacyUnmapped) return;
    const approved = await confirmAction(
      `Pastikan "${record.kindLabel}" sudah diperiksa manual di riwayat pesanan, Sinergi, atau Buku Kas sebelum menghapus pengingat ini.`,
      {
        title: "Hapus pengingat transaksi?",
        confirmLabel: "Sudah dicek, hapus",
        cancelLabel: "Kembali",
      },
    );
    if (!approved) return;
    try {
      const removed = await changePendingStorage(() => removePendingMutation(record.scope, record.opId, "aborted"));
      if (!removed.ok) throw new Error(removed.error);
    } catch (error) {
      setErrors((current) => ({ ...current, [record.opId]: error instanceof Error ? error.message : "Pengingat belum dapat dihapus." }));
    }
  }

  async function retryUndo(record: PendingUndoRecord) {
    setBusyKey(record.id);
    setErrors((current) => {
      const next = { ...current };
      delete next[record.id];
      return next;
    });
    try {
      const outcome = await executePendingUndo(queryClient, record);
      emitToast({
        title: outcome.doneTitle,
        detail: outcome.doneDetail,
      });
    } catch (error) {
      if (isUncertainMutationError(error)) {
        setErrors((current) => ({
          ...current,
          [record.id]: "Koneksi masih belum pasti. Ulangi dengan kunci yang sama untuk memeriksa hasil di server.",
        }));
      } else {
        emitToast({
          title: "Pembatalan tidak diterapkan",
          detail: error instanceof Error ? error.message : "Data sudah berubah di server.",
          tone: "destructive",
          durationMs: 6500,
        });
      }
    } finally {
      setBusyKey(undefined);
    }
  }

  return (
    <section aria-label="Pemulihan transaksi belum terkonfirmasi" className="mb-4 grid gap-2">
      {undoRecords.map((record) => (
        <div key={record.id} role="alert" className="grid gap-2 rounded-motif border border-keep/40 bg-card p-3 text-sm">
          <p className="font-semibold text-keep">Pembatalan input belum terkonfirmasi</p>
          <p className="text-muted-foreground">
            {record.label} ({new Date(record.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB).{" "}
            Respons sebelumnya terputus. Ulangi pembatalan dengan kunci yang sama agar server memastikan hasil tanpa efek ganda.
          </p>
          {(errors[record.id] ?? record.lastError) && (
            <p className="text-destructive">{errors[record.id] ?? record.lastError}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="h-11 rounded-full px-4" disabled={busyKey === record.id}
              onClick={() => { void retryUndo(record); }}>
              {busyKey === record.id ? "Memeriksa…" : "Ulangi pembatalan"}
            </Button>
          </div>
        </div>
      ))}
      {records.map((record) => (
        <div key={record.opId} role="alert" className="grid gap-2 rounded-motif border border-keep/40 bg-card p-3 text-sm">
          <p className="font-semibold text-keep">
            {record.dbMismatch
              ? "Database server berubah"
              : record.legacyUnmapped
                ? "Perlu tinjauan manual (format lama)"
                : "Transaksi belum terkonfirmasi"}
          </p>
          <p className="text-muted-foreground">
            {record.kindLabel} ({new Date(record.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB).{" "}
            {record.dbMismatch
              ? "Database server berbeda sejak permintaan dikirim. Periksa riwayat transaksi terlebih dulu sebelum membuka kunci."
              : record.legacyUnmapped
                ? "Penanda transaksi lama ini tidak dapat dipetakan otomatis ke server. Periksa riwayat transaksi secara manual terlebih dulu."
                : "Pencatatan baru dikunci sementara agar tidak terjadi duplikasi. Tekan Periksa status server untuk mengonfirmasi atau membatalkan operasi tertunda secara atomik."}
          </p>
          {errors[record.opId] && <p className="text-destructive">{errors[record.opId]}</p>}
          <div className="flex flex-wrap gap-2">
            {!record.dbMismatch && !record.legacyUnmapped && (
              <Button type="button" className="h-11 rounded-full px-4" disabled={busyKey === record.opId}
                onClick={() => { void reconcile(record); }}>
                {busyKey === record.opId ? "Memeriksa…" : "Periksa status server"}
              </Button>
            )}
            {(record.dbMismatch || record.legacyUnmapped) && (
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                onClick={() => { void clearManualReview(record); }}>
                Hapus pengingat
              </Button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
