import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  createPaymentAccount, fetchPaymentAccounts, paymentAccountsKey, updatePaymentAccount,
  type PaymentAccount,
} from "@/api/payments";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, StatusDot } from "@/components/layout/inset-ui";
import { actionClass, Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { getSectionReturnHash } from "@/lib/navigation";
import { emitToast } from "@/lib/toast";
import { UNCERTAIN_MESSAGE, useUncertainMutation } from "@/lib/use-uncertain-mutation";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { useDraftGuard } from "@/lib/use-draft-guard";

export function PaymentAccountsScreen() {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: paymentAccountsKey,
    queryFn: ({ signal }) => fetchPaymentAccounts(false, signal),
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<PaymentAccount>();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: paymentAccountsKey });
  const toggle = useUncertainMutation({
    mutationFn: ({ payload }: { payload: { id: number; active: boolean }; key: string }) =>
      updatePaymentAccount(payload.id, { active: payload.active }),
    invalidate: [paymentAccountsKey],
    onSuccess: (account) => {
      emitToast({ title: account.active ? "Penerima diaktifkan" : "Penerima dinonaktifkan", detail: account.label });
    },
  });
  useDraftGuard(toggle.locked, UNCERTAIN_MESSAGE);
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title="Rekening pembayaran" back={getSectionReturnHash("rekening", "#/menu")}
      subtitle="Kas dan rekening penerima, tanpa nomor rekening"
      action={<Button className="h-11 rounded-full px-4 text-[13.5px] font-semibold" onClick={() => setAdding(true)}>
        <Plus aria-hidden="true" className="size-4" /> Tambah
      </Button>} />
    <p className="mb-4 px-1 text-[13px] text-muted-foreground">
      Rekening Mamah dapat ditambahkan di sini. Bank dan pemilik boleh dikosongkan bila belum diketahui.
      Penerima nonaktif tidak bisa dipakai transaksi baru, historinya tetap tersimpan.
    </p>
    {accounts.isPending ? <CatalogState status={{ kind: "loading" }} />
      : accounts.isError ? <CatalogState status={{ kind: "error", message: "Rekening gagal dimuat.", onRetry: () => { void accounts.refetch(); } }} />
      : <InsetGroup as="ul" ariaLabel="Daftar rekening pembayaran">
        {accounts.data.accounts.map((account) => (
          <li key={account.id} className={`grid gap-2 px-4 py-3.5 ${account.active ? "" : "opacity-60"}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-foreground wrap-anywhere">{account.label}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span>
                    {account.kind === "cash" ? "Kas tunai" : account.kind === "unknown" ? "Histori lama saja" : "Rekening bank"}
                    {account.bank_name ? ` · ${account.bank_name}` : ""}
                    {account.holder_name ? ` · ${account.holder_name}` : ""}
                  </span>
                  <StatusDot tone={account.active ? "ready" : "muted"}>{account.active ? "Aktif" : "Nonaktif"}</StatusDot>
                </p>
              </div>
              {account.kind !== "unknown" && (
                <div className="flex gap-1.5">
                  <Button type="button" variant="secondary" className="h-11 rounded-full px-3.5 text-xs font-medium" disabled={toggle.locked} onClick={() => setEditing(account)}>Edit</Button>
                  {!account.is_system && (
                    <Button type="button" variant="secondary" className="h-11 rounded-full px-3.5 text-xs font-medium"
                      disabled={toggle.locked} onClick={() => toggle.send({ id: account.id, active: !account.active })}>
                      {account.active ? "Nonaktifkan" : "Aktifkan"}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </InsetGroup>}
    <div className="mt-3">
      <UncertainFeedback error={toggle.error} busy={toggle.busy}
        retryOnly={toggle.retryOnly} onRetry={toggle.retry} />
    </div>
    {(adding || editing) && (
      <AccountSheet account={editing} onClose={() => { setAdding(false); setEditing(undefined); }}
        onSaved={async () => { await invalidate(); setAdding(false); setEditing(undefined); }} />
    )}
  </AppLayout>;
}

function AccountSheet({ account, onClose, onSaved }: {
  account?: PaymentAccount;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [label, setLabel] = useState(account?.label ?? "");
  const [bank, setBank] = useState(account?.bank_name ?? "");
  const [holder, setHolder] = useState(account?.holder_name ?? "");
  const [kind, setKind] = useState<"bank" | "cash">(account?.kind === "cash" ? "cash" : "bank");
  const save = useUncertainMutation({
    mutationFn: ({ payload, key }: {
      payload: { label: string; bank_name: string; holder_name: string; kind: "bank" | "cash" };
      key: string;
    }) => account
      ? updatePaymentAccount(account.id, payload)
      : createPaymentAccount(payload, key),
    persist: () => account ? undefined : {
      scope: "payments:account:create",
      kindLabel: "Penambahan rekening penerima",
    },
    onSuccess: async (saved) => {
      emitToast({ title: account ? "Penerima diperbarui" : "Penerima ditambahkan", detail: saved.label });
      await onSaved();
    },
    onRecoveredCommit: async () => {
      await onSaved();
    },
  });
  useDraftGuard(save.locked, UNCERTAIN_MESSAGE);
  const invalid = !label.trim() || label.trim().length > 80;
  return <InventorySheet title={account ? "Edit penerima" : "Tambah penerima"} onClose={onClose} dismissible={!save.locked}>
    <div className="mt-3 grid gap-3">
      <Field label="Nama penerima">
        <input className={fieldClass} disabled={save.locked} maxLength={80} value={label} placeholder="Contoh: Rekening Mamah"
          onChange={(e) => setLabel(e.currentTarget.value)} />
      </Field>
      <Field label="Jenis">
        <select className={fieldClass} value={kind} disabled={!!account || save.locked} onChange={(e) => setKind(e.currentTarget.value as "bank" | "cash")}>
          <option value="bank">Rekening bank</option>
          <option value="cash">Kas tunai</option>
        </select>
      </Field>
      {kind === "bank" && <>
        <Field label="Bank (boleh kosong bila belum tahu)">
          <input className={fieldClass} disabled={save.locked} maxLength={80} value={bank} onChange={(e) => setBank(e.currentTarget.value)} />
        </Field>
        <Field label="Nama pemilik (boleh kosong)">
          <input className={fieldClass} disabled={save.locked} maxLength={80} value={holder} onChange={(e) => setHolder(e.currentTarget.value)} />
        </Field>
      </>}
      <p className="text-xs text-muted-foreground">Nomor rekening tidak dicatat.</p>
      <UncertainFeedback error={save.error} busy={save.busy}
        retryOnly={save.retryOnly} onRetry={save.retry} />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" className={actionClass} onClick={onClose} disabled={save.locked}>Batal</Button>
        <Button className={actionClass} disabled={invalid || save.locked}
          onClick={() => save.send({ label, bank_name: bank, holder_name: holder, kind })}>
          {save.busy ? "Menyimpan…" : "Simpan"}
        </Button>
      </div>
    </div>
  </InventorySheet>;
}
