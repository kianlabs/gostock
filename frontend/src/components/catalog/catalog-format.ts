export const catalogNumber = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

export function formatRupiah(amount: number) {
  return `Rp${catalogNumber.format(amount)}`;
}
