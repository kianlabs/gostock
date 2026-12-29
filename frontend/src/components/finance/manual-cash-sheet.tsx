import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  createManualFinance, currentWibTime, resolveManualOccurredAt, todayWibDate,
} from "@/api/finance";
import { fetchPaymentAccounts, paymentAccountsKey } from "@/api/payments";
import { formatRupiah } from "@/components/catalog/catalog-format";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { Field, fieldClass } from "@/components/layout/mvp-ui";
import { UncertainFeedback } from "@/components/layout/uncertain-feedback";
import { parseRupiahAmount } from "@/components/orders/payment-entry-data";
import { Button } from "@/components/ui/button";
import { selectOnFocus } from "@/lib/select-on-focus";
import { useDraftGuard } from "@/lib/use-draft-guard";
import type { UncertainMutation } from "@/lib/use-uncertain-mutation";
import { editAmount, type AmountDraft } from "./amount-input";

export type ManualCashKind = "in" | "out";
export type ManualCashPayload = Parameters<typeof createManualFinance>[0];

const initialAccountId = 1;

const copy = {
  in: { title: "Catat uang masuk", account: "Masuk ke", save: "Simpan uang masuk", note: "Contoh: Pembayaran WA Mamah" },
  out: { title: "Catat uang keluar", account: "Sumber dana", save: "Simpan pengeluaran", note: "Opsional" },
} as const;

const expenseCategories = [
  { id: "salary", label: "Ambil gaji" },
  { id: "opp_plastic", label: "Plastik OPP" },
  { id: "tape", label: "Lakban" },
  { id: "packing", label: "Packing" },
  { id: "other_operational", label: "Lainnya" },
];

// Lebar mengikuti isi supaya "Rp" dan angkanya tetap di tengah; titik lebih sempit dari digit.
function amountWidth(value: string): number {
  const dots = value.split(".").length - 1;
  return Math.max(value.length - dots, 1) + dots * 0.4 + 0.1;
}

// Mutasi dimiliki layar induk agar hasil yang belum pasti tetap terlihat setelah panel ditutup.
export function ManualCashSheet({ kind, mutation, onClose }: {
  kind: ManualCashKind;
  mutation: UncertainMutation<ManualCashPayload, unknown>;
  onClose: () => void;
}) {
  const text = copy[kind];
  const accounts = useQuery({
    queryKey: paymentAccountsKey,
    queryFn: ({ signal }) => fetchPaymentAccounts(false, signal),
  });
  const [amount, setAmount] = useState<AmountDraft>({ value: "", caret: 0, invalid: false });
  // Selama IME menyusun teks, jangan ubah nilai atau posisi kursor milik keyboard.
  const [composition, setComposition] = useState<string | null>(null);
  const displayAmount = composition ?? amount.value;
  // Pengeluaran wajib dipilih sendiri agar tidak tercatat sebagai gaji karena lupa mengganti.
  const [category, setCategory] = useState(kind === "in" ? "mama_order_payment" : "");
  const [accountId, setAccountId] = useState(initialAccountId);
  const [useCurrentTime, setUseCurrentTime] = useState(true);
  const [date, setDate] = useState(() => todayWibDate());
  const [time, setTime] = useState(() => currentWibTime());
  const [note, setNote] = useState("");
  const pastedText = useRef<string | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const keyboardInset = useKeyboardInset();

  const { locked } = mutation;
  // Saat hasil belum pasti, permintaan asli dijaga layar induk sehingga panel boleh ditutup.
  const draft = useDraftGuard(!locked && (displayAmount !== "" || note.trim() !== ""
    || accountId !== initialAccountId || !useCurrentTime || (kind === "out" && category !== "")));

  useEffect(() => { amountRef.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const input = amountRef.current;
    if (composition === null && input && document.activeElement === input) input.setSelectionRange(amount.caret, amount.caret);
  }, [amount, composition]);

  const activeAccounts = (accounts.data?.accounts ?? []).filter((account) => account.active);
  const parsedAmount = composition !== null || amount.invalid ? undefined : parseRupiahAmount(amount.value);
  const timeValid = useCurrentTime || resolveManualOccurredAt(date, time, false) !== undefined;
  const ready = parsedAmount !== undefined && category !== "" && timeValid
    && activeAccounts.some((account) => account.id === accountId);

  function submit() {
    if (!ready || locked || parsedAmount === undefined) return;
    const occurredAt = resolveManualOccurredAt(date, time, useCurrentTime, new Date());
    if (occurredAt === undefined) return;
    mutation.send({ category, amount: parsedAmount, account_id: accountId, occurred_at: occurredAt, note: note.trim() });
  }

  return <InventorySheet title={text.title} onClose={onClose} beforeClose={draft.confirmDiscard} dismissible={!mutation.busy}>
    <form className="grid gap-4" aria-busy={mutation.busy} onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <div className="flex items-baseline justify-center gap-1.5 pt-2">
        <span aria-hidden="true" className="text-xl font-semibold text-muted-foreground">Rp</span>
        <input ref={amountRef} aria-label="Nominal (Rp)" inputMode="numeric" autoComplete="off" placeholder="0"
          disabled={locked} aria-invalid={amount.invalid} value={displayAmount} {...selectOnFocus}
          style={{ width: `${amountWidth(displayAmount)}ch` }}
          className="max-w-[80%] min-w-0 rounded-search bg-transparent text-[clamp(28px,10vw,40px)] leading-tight font-semibold tracking-[-0.02em] tabular-nums placeholder:text-muted-foreground/50 focus-visible:outline-none disabled:opacity-45"
          onCompositionStart={(event) => setComposition(event.currentTarget.value)}
          onCompositionEnd={(event) => {
            const input = event.currentTarget;
            setComposition(null);
            if (input.value !== amount.value) {
              setAmount(editAmount(amount, input.value, input.selectionStart ?? input.value.length, event.data, false));
            }
          }}
          onPaste={(event) => { pastedText.current = event.clipboardData.getData("text/plain"); }}
          onChange={(event) => {
            const input = event.currentTarget;
            const { inputType, data, isComposing } = event.nativeEvent as InputEvent;
            if (isComposing || composition !== null) {
              setComposition(input.value);
              return;
            }
            const inserted = inputType === "insertFromPaste" ? pastedText.current ?? data : data;
            pastedText.current = null;
            setAmount(editAmount(amount, input.value, input.selectionStart ?? input.value.length, inserted, inputType?.startsWith("delete")));
          }} />
      </div>

      {composition === null && amount.manualGrouping && !amount.invalid && /\.\d{0,2}$/.test(amount.value) && (
        <p role="status" className="text-center text-sm text-muted-foreground">Lengkapi tiga angka setelah titik ribuan.</p>
      )}
      {composition === null && amount.invalid && <div className="text-center text-sm">
        <p role="alert" className="text-destructive">Masukkan rupiah bulat tanpa desimal. Titik ribuan ditambahkan otomatis.</p>
        {parseRupiahAmount(amount.value) !== undefined && <button type="button" disabled={locked} className="min-h-11 px-2 font-semibold text-info"
          onClick={() => {
            setAmount({ ...amount, invalid: false });
            amountRef.current?.focus({ preventScroll: true });
          }}>Pakai nominal sebelumnya</button>}
      </div>}

      {kind === "out"
        ? <ChoiceChips legend="Kategori" options={expenseCategories} value={category} disabled={locked} onChange={setCategory} />
        : <div className="text-sm"><p className="text-muted-foreground">Kategori</p><p className="mt-1 text-foreground">Pembayaran pesanan Mamah</p></div>}

      {accounts.isError && activeAccounts.length === 0
        ? <div role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
          Rekening gagal dimuat.
          <Button type="button" variant="secondary" className="h-11 rounded-full px-4" onClick={() => { void accounts.refetch(); }}>Coba lagi</Button>
        </div>
        : <ChoiceChips legend={text.account} value={String(accountId)} disabled={locked}
          options={activeAccounts.map((account) => ({ id: String(account.id), label: account.label }))}
          onChange={(id) => setAccountId(Number(id))} />}

      <div className="grid gap-2">
        <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">Waktu{useCurrentTime ? "" : " (WIB)"}</span>
          <button type="button" disabled={locked} className="app-control min-h-11 rounded-search px-1 text-foreground"
            onClick={() => {
              if (useCurrentTime) {
                setDate(todayWibDate());
                setTime(currentWibTime());
              }
              setUseCurrentTime((value) => !value);
            }}>
            {useCurrentTime && "Sekarang "}<span className="font-semibold text-info">{useCurrentTime ? "Ubah" : "Pakai sekarang"}</span>
          </button>
        </div>
        {!useCurrentTime && <div className="grid grid-cols-2 gap-2">
          <input type="date" aria-label="Tanggal (WIB)" className={fieldClass} disabled={locked} value={date}
            onChange={(event) => setDate(event.currentTarget.value)} />
          <input type="time" aria-label="Jam (WIB)" className={fieldClass} disabled={locked} value={time}
            onChange={(event) => setTime(event.currentTarget.value)} />
        </div>}
      </div>

      <Field label="Catatan">
        <input className={fieldClass} disabled={locked} maxLength={300} value={note} placeholder={text.note}
          onChange={(event) => setNote(event.currentTarget.value)} />
      </Field>

      <UncertainFeedback error={mutation.error} busy={mutation.busy} retryOnly={mutation.retryOnly} onRetry={mutation.retry} />
      <div className="grid gap-2">
        {parsedAmount !== undefined && category === "" && <p role="status" className="text-center text-xs text-muted-foreground">Pilih kategori dulu.</p>}
        <Button type="submit" className="h-12 rounded-full px-4 font-semibold tabular-nums" disabled={!ready || locked}>
          {text.save}{parsedAmount === undefined ? "" : ` ${formatRupiah(parsedAmount)}`}
        </Button>
      </div>
    </form>
    <div aria-hidden="true" style={{ height: keyboardInset }} />
  </InventorySheet>;
}

function ChoiceChips({ legend, options, value, disabled, onChange }: {
  legend: string;
  options: { id: string; label: string }[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  return <fieldset disabled={disabled} className="min-w-0 text-sm disabled:opacity-45">
    <legend className="mb-1.5 text-muted-foreground">{legend}</legend>
    <div className="flex flex-wrap gap-2">
      {options.map((option) => <label key={option.id}
        className="app-control relative inline-flex min-h-11 max-w-full cursor-pointer items-center rounded-full border border-border/80 bg-secondary px-3.5 text-[13px] text-foreground has-checked:border-primary has-checked:bg-primary has-checked:font-semibold has-checked:text-primary-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
        <input type="radio" name={legend} className="absolute inset-0 cursor-pointer opacity-0" value={option.id}
          checked={value === option.id} onChange={() => onChange(option.id)} />
        <span className="wrap-anywhere">{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}

// Safari iOS menaruh keyboard di atas panel tanpa mengecilkan layar. Ruang tambahan
// setinggi keyboard membuat tombol simpan tetap bisa digulir ke area yang terlihat.
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      // Saat halaman diperbesar, selisih tinggi bukan berasal dari keyboard.
      const hidden = viewport.scale > 1.01 ? 0 : window.innerHeight - viewport.height - viewport.offsetTop;
      setInset(hidden > 80 ? Math.round(hidden) : 0);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
}
