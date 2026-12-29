// Saat menyisipkan atau menghapus digit, posisi titik lama bisa bergeser.
// Untuk tempelan utuh, periksa kelompok ribuan sebelum membuang pemisah.
export function formatAmountInput(raw: string, editingDigits = false): string {
  const value = raw.trim().replace(/^Rp\s*/i, "");
  const grouped = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,0{1,2})?$/.test(value);
  const commaThousands = /^\d{1,3}(?:,\d{3})+$/.test(value);
  if (!grouped && !commaThousands && !(editingDigits && /^[\d.]+$/.test(value))) return "";
  const digits = value.replace(/,0{1,2}$/, "").replace(/[.,]/g, "").replace(/^0+(?=\d)/, "");
  return digits.replace(/\B(?=(\d{3})+$)/g, ".");
}

export type AmountDraft = { value: string; caret: number; invalid: boolean; manualGrouping?: boolean };

export function editAmount(previous: AmountDraft, raw: string, caret: number, inserted: string | null, deleting: boolean): AmountDraft {
  // Input satu baris membuang akhir baris clipboard. Jangan gabungkan dua nominal.
  const text = inserted?.replace(/[\r\n]+$/, "");
  if (/[\r\n]/.test(text ?? "")) return { ...previous, invalid: true };
  if (!raw) return { value: "", caret: 0, invalid: false };
  if (previous.invalid && deleting && raw.length === previous.value.length - 1) {
    return { ...previous, invalid: false };
  }

  // Titik yang diketik sendiri harus diikuti tepat tiga digit. Jangan hapus
  // titik desimal lalu menyambungkan pecahan ke angka yang sudah diformat.
  const digitsOnly = /^\d+$/.test(text ?? "");
  const manual = previous.manualGrouping || (text === "." && /^\d{1,3}$/.test(previous.value));
  if (manual && !previous.invalid && raw !== text && (digitsOnly || text === "." || deleting)
    && /^\d{1,3}(?:\.\d{3})*\.\d{0,3}$/.test(raw)) {
    return { value: raw, caret, invalid: false, manualGrouping: true };
  }
  const value = formatAmountInput(raw, deleting || digitsOnly);
  // Pertahankan awalan yang ditolak agar "-50000" tidak menjadi 50000.
  // Backspace menghapus awalan, seleksi penuh bisa langsung diganti.
  if (!previous.value && !value && raw.length === 1) {
    return { value: raw, caret: 1, invalid: true };
  }
  // Setelah koma ditolak, jangan sambungkan digit pecahan ke nominal lama.
  // Pengguna bisa mengganti seluruh isi, menghapus, atau memakai nilai sebelumnya.
  const continuingInvalid = previous.invalid && previous.value && !deleting && raw !== text;
  if (!value || continuingInvalid) return { ...previous, invalid: true };
  return { value, caret: caretAfterFormat(raw, caret, value), invalid: false };
}

// Posisi kursor dihitung dari jumlah digit di kanannya, karena titik bisa bertambah di kiri.
export function caretAfterFormat(raw: string, caret: number, formatted: string): number {
  let digitsRight = raw.slice(caret).replace(/\D/g, "").length;
  let position = formatted.length;
  while (position > 0 && digitsRight > 0) {
    position -= 1;
    if (formatted[position] !== ".") digitsRight -= 1;
  }
  // Berhenti di kiri titik agar tombol hapus mengenai angka.
  return formatted[position - 1] === "." ? position - 1 : position;
}
