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

type AmountDraft = { value: string; caret: number; invalid: boolean };

export function editAmount(previous: AmountDraft, raw: string, caret: number, inserted: string | null, deleting: boolean): AmountDraft {
  const digitsOnly = /^\d+$/.test(inserted ?? "");
  const value = formatAmountInput(raw, deleting || digitsOnly || inserted === ".");
  // Setelah koma ditolak, jangan sambungkan digit pecahan ke nominal lama.
  // Pengguna bisa mengganti seluruh isi, menghapus, atau memakai nilai sebelumnya.
  const continuingInvalid = previous.invalid && previous.value && !deleting && raw !== inserted;
  if (raw && (!value || continuingInvalid)) return { ...previous, invalid: true };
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
