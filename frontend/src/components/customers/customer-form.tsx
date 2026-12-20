import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { customerKey, saveCustomer, type Customer, type CustomerInput } from "@/api/customers";
import { isInventoryConflict } from "@/api/inventory";
import { Button } from "@/components/ui/button";
import { ActionBar, actionClass, Feedback, Field, fieldClass } from "@/components/layout/mvp-ui";

export function CustomerForm({ customer, onSaved, fixedSubmit = false }: {
  customer?: Customer;
  onSaved: (customer: Customer) => void;
  fixedSubmit?: boolean;
}) {
  const [baseline, setBaseline] = useState(customer);
  const [draft, setDraft] = useState<CustomerInput>(customer ?? { name: "", phone: "", address: "", notes: "" });
  const [phoneHint, setPhoneHint] = useState<string>();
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
      onSaved(saved);
    },
    onSettled: () => { sending.current = false; },
  });
  const update = (field: keyof CustomerInput, value: string) => {
    if (field === "phone") setPhoneHint(undefined);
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
  return <form className="grid gap-4" onSubmit={(event) => {
    event.preventDefault();
    if (sending.current || changed) return;
    const digits = draft.phone.replace(/[^\d]/g, "");
    if (digits.length < 8 || digits.length > 15 || !/^\+?[\d\s().-]+$/.test(draft.phone.trim())) {
      setPhoneHint("Masukkan nomor WhatsApp yang valid, misalnya 08… atau +62…");
      return;
    }
    sending.current = true;
    mutation.mutate(draft);
  }}>
    <fieldset className="grid min-w-0 gap-4" disabled={mutation.isPending}>
      <Field label="Nama pelanggan"><input autoComplete="name" className={fieldClass} maxLength={120} value={draft.name} required
        onChange={(event) => update("name", event.currentTarget.value)} /></Field>
      <Field label="Nomor WhatsApp"><input type="tel" autoComplete="tel" className={fieldClass} maxLength={40} value={draft.phone} required aria-invalid={!!phoneHint || undefined}
        placeholder="08… atau +62…" onChange={(event) => update("phone", event.currentTarget.value)} /></Field>
      {phoneHint && <p role="alert" className="text-sm text-destructive">{phoneHint}</p>}
      <Field label="Alamat (opsional)"><textarea autoComplete="street-address" className={fieldClass} rows={2} maxLength={500} value={draft.address}
        onChange={(event) => update("address", event.currentTarget.value)} /></Field>
      <Field label="Catatan (opsional)"><textarea className={fieldClass} rows={2} maxLength={500} value={draft.notes}
        onChange={(event) => update("notes", event.currentTarget.value)} /></Field>
    </fieldset>
    <Feedback error={mutation.error} />
    {fixedSubmit ? <ActionBar>{submit}</ActionBar> : submit}
  </form>;
}
