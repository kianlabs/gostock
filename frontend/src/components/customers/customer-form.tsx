import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { customerKey, saveCustomer, type Customer, type CustomerInput } from "@/api/customers";
import { isInventoryConflict } from "@/api/inventory";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { Button } from "@/components/ui/button";
import { ActionBar, actionClass, Feedback, Field, fieldClass } from "@/components/layout/mvp-ui";
import { confirmDiscardDraft, useDraftGuard } from "@/lib/use-draft-guard";

const emptyCustomer: CustomerInput = { name: "", phone: "", address: "", notes: "" };

export function CustomerForm({ customer, onSaved, onCancel, fixedSubmit = false }: {
  customer?: Customer;
  onSaved: (customer: Customer) => void;
  onCancel?: () => void;
  fixedSubmit?: boolean;
}) {
  const [baseline, setBaseline] = useState(customer);
  const [validationError, setValidationError] = useState<string>();
  const [draft, setDraft] = useState<CustomerInput>(customer ?? emptyCustomer);
  const original = baseline ?? emptyCustomer;
  const dirty = draft.name !== original.name || draft.phone !== original.phone ||
    draft.address !== original.address || draft.notes !== original.notes;
  const releaseDraft = useDraftGuard(dirty);
  const query = useQueryClient();
  const sending = useRef(false);
  const mutation = useMutation({
    networkMode: "always",
    mutationFn: (input: CustomerInput) => saveCustomer(input, baseline),
    onError: async (error) => {
      if (baseline && isInventoryConflict(error)) await query.invalidateQueries({ queryKey: [...customerKey, baseline.id] });
    },
    onSuccess: (saved) => {
      query.setQueryData([...customerKey, saved.id], saved);
      void query.invalidateQueries({ queryKey: customerKey });
    },
    onSettled: () => { sending.current = false; },
  });
  const update = (field: keyof CustomerInput, value: string) => {
    setDraft((previous) => ({ ...previous, [field]: value }));
  };

  const changed = isInventoryConflict(mutation.error) && customer && baseline &&
    (customer.name !== baseline.name || customer.phone !== baseline.phone ||
      customer.address !== baseline.address || customer.notes !== baseline.notes);
  const submit = changed ? <Button type="button" className={`w-full ${actionClass}`} onClick={(event) => {
    event.preventDefault();
    setBaseline(customer);
    setDraft(customer);
    mutation.reset();
  }}>Ganti isian dengan data terbaru</Button> : <Button type="submit" className={`w-full ${actionClass}`} disabled={mutation.isPending}>
    {mutation.isPending ? "Menyimpan…" : "Simpan pelanggan"}
  </Button>;
  const form = <form className="grid gap-4" noValidate onSubmit={(event) => {
    event.preventDefault();
    if (sending.current || changed) return;
    const digits = draft.phone.replace(/[^0-9]/g, "");
    const normalized = digits.startsWith("00") ? digits.slice(2)
      : digits.startsWith("0") ? `62${digits.slice(1)}`
      : digits.startsWith("8") && !draft.phone.trim().startsWith("+") ? `62${digits}` : digits;
    if (!draft.name.trim()) { setValidationError("Nama pelanggan wajib diisi."); return; }
    if (!/^[+0-9][0-9 .()-]*$/.test(draft.phone.trim()) || normalized.length < 10 || normalized.length > 15 || normalized.startsWith("620")) {
      setValidationError("Masukkan nomor WhatsApp yang valid, misalnya 08… atau +62…");
      return;
    }
    setValidationError(undefined);
    sending.current = true;
    mutation.mutate(draft, { onSuccess: (saved) => {
      releaseDraft();
      onSaved(saved);
    } });
  }}>
    <fieldset className="grid min-w-0 gap-4" disabled={mutation.isPending}>
      <Field label="Nama pelanggan"><input autoComplete="name" className={fieldClass} maxLength={120} value={draft.name} aria-invalid={!!validationError && !draft.name.trim() || undefined}
        onChange={(event) => update("name", event.currentTarget.value)} /></Field>
      <Field label="Nomor WhatsApp"><input type="tel" autoComplete="tel" className={fieldClass} maxLength={40} value={draft.phone} aria-invalid={!!validationError && !!draft.name.trim() || undefined}
        placeholder="08… atau +62…" onChange={(event) => update("phone", event.currentTarget.value)} /></Field>
      <Field label="Alamat (opsional)"><textarea autoComplete="street-address" className={fieldClass} rows={2} maxLength={500} value={draft.address}
        onChange={(event) => update("address", event.currentTarget.value)} /></Field>
      <Field label="Catatan (opsional)"><textarea className={fieldClass} rows={2} maxLength={500} value={draft.notes}
        onChange={(event) => update("notes", event.currentTarget.value)} /></Field>
    </fieldset>
    {validationError && <p role="alert" className="text-sm text-destructive">{validationError}</p>}
    <Feedback error={mutation.error} />
    {fixedSubmit ? <ActionBar>{submit}</ActionBar> : submit}
  </form>;
  if (!onCancel) return form;
  return <InventorySheet title="Tambah pelanggan" dismissible={!mutation.isPending} onClose={onCancel}
    beforeClose={confirmDiscardDraft}>
    <div className="mt-3">{form}</div>
  </InventorySheet>;
}
