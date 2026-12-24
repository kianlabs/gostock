import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  createPaymentAccount, fetchPaymentAccounts, paymentAccountsKey, updatePaymentAccount,
  type PaymentAccount,
} from "@/api/payments";
import { CatalogState } from "@/components/catalog/catalog-ui";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { AppLayout } from "@/components/layout/app-layout";
import { actionClass, Field, fieldClass, ScreenHeader } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { emitToast } from "@/lib/toast";

export function PaymentAccountsScreen() {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: paymentAccountsKey,
    queryFn: ({ signal }) => fetchPaymentAccounts(false, signal),
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<PaymentAccount>();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: paymentAccountsKey });
  const toggle = useMutation({
    mutationFn: (account: PaymentAccount) => updatePaymentAccount(account.id, { active: !account.active }),
    onSuccess: async (account) => {
      await invalidate();
      emitToast({ title: account.active ? "Penerima diaktifkan" : "Penerima dinonaktifkan", detail: account.label });
    },
  });
  return <AppLayout footer={null} enterFrom="right">
    <ScreenHeader title="Rekening pembayaran" back="#/pesanan"
      subtitle="Kas dan rekening penerima, tanpa nomor rekening"
      action={<Button className="h-11 rounded-motif px-3 font-semibold" onClick={() => setAdding(true)}>
        <Plus aria-hidden="true" /> Tambah
      </Button>} />
    <p className="mb-4 text-sm text-muted-foreground">
      Rekening Mamah dapat ditambahkan di sini. Bank dan pemilik boleh dikosongkan bila belum diketahui.
      Penerima nonaktif tidak bisa dipakai transaksi baru, historinya tetap tersimpan.
    </p>
    {accounts.isPending ? <CatalogState status={{ kind: "loading" }} />
      : accounts.isError ? <CatalogState status={{ kind: "error", message: "Rekening gagal dimuat.", onRetry: () => { void accounts.refetch(); } }} />
      : <ul className="grid divide-y rounded-motif bg-card px-3">
        {accounts.data.accounts.map((account) => (
          <li key={account.id} className={`grid gap-2 py-3 ${account.active ? "" : "opacity-60"}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold wrap-anywhere">{account.label}</p>
                <p className="text-xs text-muted-foreground">
                  {account.kind === "cash" ? "Kas tunai" : account.kind === "unknown" ? "Histori lama saja" : "Rekening bank"}
                  {account.bank_name ? ` · ${account.bank_name}` : ""}
                  {account.holder_name ? ` · ${account.holder_name}` : ""}
                  {" · "}{account.active ? "Aktif" : "Nonaktif"}
                </p>
              </div>
              {account.kind !== "unknown" && (
                <div className="flex gap-1">
                  <Button type="button" variant="secondary" className="min-h-11 rounded-full px-3 text-xs" onClick={() => setEditing(account)}>Edit</Button>
                  {!account.is_system && (
                    <Button type="button" variant="secondary" className="min-h-11 rounded-full px-3 text-xs"
                      disabled={toggle.isPending} onClick={() => toggle.mutate(account)}>
                      {account.active ? "Nonaktifkan" : "Aktifkan"}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>}
    {toggle.isError && <p role="alert" className="mt-3 text-sm text-destructive">{toggle.error.message}</p>}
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
  const save = useMutation({
    mutationFn: () => account
      ? updatePaymentAccount(account.id, { label, bank_name: bank, holder_name: holder, kind })
      : createPaymentAccount({ label, bank_name: bank, holder_name: holder, kind }),
    onSuccess: async (saved) => {
      emitToast({ title: account ? "Penerima diperbarui" : "Penerima ditambahkan", detail: saved.label });
      await onSaved();
    },
  });
  const invalid = !label.trim() || label.trim().length > 80;
  return <InventorySheet title={account ? "Edit penerima" : "Tambah penerima"} onClose={onClose}>
    <div className="mt-3 grid gap-3">
      <Field label="Nama penerima">
        <input className={fieldClass} maxLength={80} value={label} placeholder="Contoh: Rekening Mamah"
          onChange={(e) => setLabel(e.currentTarget.value)} />
      </Field>
      <Field label="Jenis">
        <select className={fieldClass} value={kind} disabled={!!account} onChange={(e) => setKind(e.currentTarget.value as "bank" | "cash")}>
          <option value="bank">Rekening bank</option>
          <option value="cash">Kas tunai</option>
        </select>
      </Field>
      {kind === "bank" && <>
        <Field label="Bank (boleh kosong bila belum tahu)">
          <input className={fieldClass} maxLength={80} value={bank} onChange={(e) => setBank(e.currentTarget.value)} />
        </Field>
        <Field label="Nama pemilik (boleh kosong)">
          <input className={fieldClass} maxLength={80} value={holder} onChange={(e) => setHolder(e.currentTarget.value)} />
        </Field>
      </>}
      <p className="text-xs text-muted-foreground">Nomor rekening tidak dicatat.</p>
      {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" className={actionClass} onClick={onClose} disabled={save.isPending}>Batal</Button>
        <Button className={actionClass} disabled={invalid || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Menyimpan…" : "Simpan"}
        </Button>
      </div>
    </div>
  </InventorySheet>;
}
