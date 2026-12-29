import type { PaymentEntryInput } from "@/api/payments";

export interface PaymentEntryDraft {
  account_id: number;
  amount: string;
  reference: string;
}

export function parseRupiahAmount(raw: string): number | undefined {
  const clean = raw.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(clean)) return undefined;
  const amount = Number(clean.replaceAll(".", ""));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : undefined;
}

export function paymentDraftTotal(rows: PaymentEntryDraft[]): number {
  return rows.reduce((sum, row) => sum + (parseRupiahAmount(row.amount) ?? 0), 0);
}

// target persis untuk pembayaran/cancel; refund sebagian memakai max.
export function paymentDraftError(
  rows: PaymentEntryDraft[],
  target: number,
  options: { exact?: boolean; requireReference?: boolean } = {},
): string | undefined {
  if (!rows.length) return "Pilih penerima pembayaran.";
  const seen = new Set<number>();
  for (const row of rows) {
    if (!row.account_id || seen.has(row.account_id)) return "Penerima tidak boleh kosong atau dobel.";
    seen.add(row.account_id);
    if (parseRupiahAmount(row.amount) === undefined) return "Nominal harus bilangan bulat Rupiah lebih dari Rp0.";
    if (options.requireReference && !row.reference.trim()) return "Referensi refund wajib diisi.";
    if (row.reference.trim().length > 100) return "Referensi maksimal 100 karakter.";
  }
  const total = paymentDraftTotal(rows);
  if (options.exact === false) {
    if (total > target) return "Nominal melebihi dana yang tersedia.";
  } else if (total !== target) {
    return "Total rincian harus sama dengan nominal yang harus dicatat.";
  }
  return undefined;
}

export function toPaymentEntries(rows: PaymentEntryDraft[]): PaymentEntryInput[] {
  return rows.map((row) => ({
    account_id: row.account_id,
    amount: parseRupiahAmount(row.amount) ?? 0,
    reference: row.reference.trim() || undefined,
  }));
}
