import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { customerKey } from "@/api/customers";
import { dashboardKey } from "@/api/dashboard";
import { financeKey } from "@/api/finance";
import { isUncertainMutationError } from "@/api/inventory";
import { ordersKey } from "@/api/orders";
import { paymentAccountsKey } from "@/api/payments";
import { productsQueryKey } from "@/api/products";
import { partnerStoresKey, synergyKey } from "@/api/synergy";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/confirm";
import { emitToast } from "@/lib/toast";
import {
  isPendingActive, listPendingMutations, markPendingActive, markPendingUncertain,
  removePendingMutation, replayPendingMutation, subscribePendingMutations,
  type PendingMutationRecord,
} from "@/lib/uncertain-storage";

// Banner pemulihan global untuk transaksi idempoten yang belum terkonfirmasi
// setelah halaman dimuat ulang atau tab sempat tertutup (EXT-006).
export function PendingRecoveryBanner() {
  const queryClient = useQueryClient();
  const [records, setRecords] = useState<PendingMutationRecord[]>(() =>
    listPendingMutations().filter((entry) => !isPendingActive(entry.key)));
  const [busyKey, setBusyKey] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const sync = () => {
      setRecords(listPendingMutations().filter((entry) => !isPendingActive(entry.key)));
    };
    sync();
    return subscribePendingMutations(sync);
  }, []);

  if (records.length === 0) return null;

  async function refreshAll() {
    await Promise.all([
      ordersKey, productsQueryKey, dashboardKey, ["stock-history"], [...customerKey, "list"],
      synergyKey, partnerStoresKey, financeKey, paymentAccountsKey,
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey: queryKey as never })));
  }

  async function retry(record: PendingMutationRecord) {
    setBusyKey(record.key);
    setErrors((current) => {
      const next = { ...current };
      delete next[record.key];
      return next;
    });
    markPendingActive(record.key, true);
    try {
      await replayPendingMutation(record);
      removePendingMutation(record.scope, record.key);
      await refreshAll();
      emitToast({ title: "Transaksi terkonfirmasi", detail: record.label });
    } catch (error) {
      if (isUncertainMutationError(error)) {
        markPendingUncertain(record.key);
        setErrors((current) => ({
          ...current,
          [record.key]: error instanceof Error ? error.message : "Hasil masih belum terkonfirmasi.",
        }));
      } else {
        removePendingMutation(record.scope, record.key);
        await refreshAll();
        emitToast({
          title: "Transaksi sebelumnya ditolak",
          detail: error instanceof Error ? error.message : record.label,
        });
      }
    } finally {
      markPendingActive(record.key, false);
      setBusyKey(undefined);
    }
  }

  async function dismiss(record: PendingMutationRecord) {
    const approved = await confirmAction(
      `Pastikan "${record.label}" sudah diperiksa di daftar pesanan, Sinergi, atau Buku Kas sebelum menghapus pengingat ini.`,
      {
        title: "Hapus pengingat transaksi?",
        confirmLabel: "Sudah dicek, hapus",
        cancelLabel: "Kembali",
      },
    );
    if (!approved) return;
    removePendingMutation(record.scope, record.key);
  }

  return (
    <section aria-label="Pemulihan transaksi belum terkonfirmasi" className="mb-4 grid gap-2">
      {records.map((record) => (
        <div key={record.key} role="alert" className="grid gap-2 rounded-motif border border-keep/40 bg-card p-3 text-sm">
          <p className="font-semibold text-keep">Transaksi belum terkonfirmasi</p>
          <p className="text-muted-foreground">
            {record.label} ({new Date(record.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB).
            Jangan catat ulang dulu; tekan Kirim ulang agar permintaan yang sama diperiksa server dengan kunci idempotensi asli.
          </p>
          {errors[record.key] && <p className="text-destructive">{errors[record.key]}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="h-11 rounded-full px-4" disabled={busyKey === record.key}
              onClick={() => { void retry(record); }}>
              {busyKey === record.key ? "Memeriksa…" : "Kirim ulang"}
            </Button>
            <Button type="button" variant="secondary" className="h-11 rounded-full px-4" disabled={busyKey === record.key}
              onClick={() => { void dismiss(record); }}>
              Sudah dicek
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}
