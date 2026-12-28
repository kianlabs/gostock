// Titik ribuan ditambahkan saat mengetik. Hasilnya selalu cocok dengan parseRupiahAmount.
export function formatAmountInput(raw: string): string {
  // Tempelan "50.000,00" berarti lima puluh ribu, bukan lima juta.
  const digits = raw.replace(/,\d{0,2}$/, "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  return digits.replace(/\B(?=(\d{3})+$)/g, ".");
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
