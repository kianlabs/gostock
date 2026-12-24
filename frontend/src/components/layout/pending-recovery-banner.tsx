import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { customerKey } from "@/api/customers";
import { dashboardKey } from "@/api/dashboard";
import { financeKey } from "@/api/finance";
import { ordersKey } from "@/api/orders";
import { paymentAccountsKey } from "@/api/payments";
import { productsQueryKey } from "@/api/products";
import { partnerStoresKey, synergyKey } from "@/api/synergy";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";
import {
  fetchDbInstanceId, fetchOperationStatus, isPendingActive,
  listPendingMutations, removePendingMutation, setCurrentDbInstanceId,
  subscribePendingMutations, updatePendingMutation,
  type PendingMutationRecord,
} from "@/lib/uncertain-storage";

// Banner pemulihan global berbasis rekonsiliasi status server terautentikasi
// (EXT006 / EXT006-PRIV / EXT006-UX). Tidak pernah menyimpan payload pribadi
// di localStorage dan tidak menyediakan tombol dismiss manual sebelum server
// mengonfirmasi status operasi.
export function PendingRecoveryBanner() {
  const queryClient = useQueryClient();
  const [records, setRecords] = useState<PendingMutationRecord[]>(() =>
    listPendingMutations().filter((entry) => !isPendingActive(entry.opId)));
  const [busyKey, setBusyKey] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const sync = () => {
      setRecords(listPendingMutations().filter((entry) => !isPendingActive(entry.opId)));
    };
    sync();
    const unsubscribe = subscribePendingMutations(sync);
    const controller = new AbortController();
    fetchDbInstanceId(controller.signal)
      .then((res) => {
        if (res.db_instance_id) setCurrentDbInstanceId(res.db_instance_id);
      })
      .catch(() => {
        // Akan terisi ulang saat periksa status server atau muat ulang.
      });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, []);

  if (records.length === 0) return null;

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
      const result = await fetchOperationStatus(record.scope, record.opId);
      setCurrentDbInstanceId(result.db_instance_id);
      if (record.dbInstanceId && record.dbInstanceId !== result.db_instance_id) {
        updatePendingMutation(record.opId, { dbMismatch: true, uncertain: true, verifiedNotFound: false });
        setErrors((current) => ({
          ...current,
          [record.opId]: "Database server berbeda atau di-reset sejak transaksi tertunda. Periksa riwayat sebelum menghapus pengingat ini.",
        }));
        return;
      }
      if (result.status === "committed") {
        removePendingMutation(record.scope, record.opId);
        await refreshAll();
        emitToast({
          title: "Transaksi sebelumnya terkonfirmasi",
          detail: `${record.kindLabel} sudah tersimpan di server.`,
        });
        return;
      }
      updatePendingMutation(record.opId, { verifiedNotFound: true, uncertain: false });
    } catch (error) {
      setErrors((current) => ({
        ...current,
        [record.opId]: error instanceof Error ? error.message : "Status server belum dapat diperiksa.",
      }));
    } finally {
      setBusyKey(undefined);
    }
  }

  function clearVerified(record: PendingMutationRecord) {
    if (!record.verifiedNotFound && !record.dbMismatch) return;
    removePendingMutation(record.scope, record.opId);
  }

  return (
    <section aria-label="Pemulihan transaksi belum terkonfirmasi" className="mb-4 grid gap-2">
      {records.map((record) => (
        <div key={record.opId} role="alert" className="grid gap-2 rounded-motif border border-keep/40 bg-card p-3 text-sm">
          <p className="font-semibold text-keep">
            {record.dbMismatch
              ? "Database server berubah"
              : record.verifiedNotFound
                ? "Transaksi sebelumnya belum tercatat"
                : "Transaksi belum terkonfirmasi"}
          </p>
          <p className="text-muted-foreground">
            {record.kindLabel} ({new Date(record.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB).{" "}
            {record.dbMismatch
              ? "Database server berbeda sejak permintaan dikirim. Periksa riwayat transaksi terlebih dulu sebelum membuka kunci."
              : record.verifiedNotFound
                ? "Server mengonfirmasi permintaan ini belum tersimpan. Anda aman untuk membuka kunci dan mencatat ulang."
                : "Pencatatan baru dikunci sementara agar tidak terjadi duplikasi. Tekan Periksa status server untuk memverifikasi apakah transaksi sudah tersimpan."}
          </p>
          {errors[record.opId] && <p className="text-destructive">{errors[record.opId]}</p>}
          <div className="flex flex-wrap gap-2">
            {!record.verifiedNotFound && !record.dbMismatch && (
              <Button type="button" className="h-11 rounded-full px-4" disabled={busyKey === record.opId}
                onClick={() => { void reconcile(record); }}>
                {busyKey === record.opId ? "Memeriksa…" : "Periksa status server"}
              </Button>
            )}
            {(record.verifiedNotFound || record.dbMismatch) && (
              <Button type="button" variant="secondary" className="h-11 rounded-full px-4"
                onClick={() => clearVerified(record)}>
                {record.dbMismatch ? "Hapus pengingat" : "Buka kunci & catat ulang"}
              </Button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
