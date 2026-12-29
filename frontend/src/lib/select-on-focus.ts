import type { FocusEvent, MouseEvent } from "react";

let justFocused: HTMLInputElement | undefined;

// Angka lama dipilih agar langsung tertimpa ketikan baru. Safari membatalkan
// pilihan itu saat sentuhan dilepas, jadi 5 lalu 8 menjadi 85. Karena itu
// sentuhan pertama memilih ulang; sentuhan berikutnya tetap bisa memindah kursor.
export const selectOnFocus = {
  onFocus(event: FocusEvent<HTMLInputElement>) {
    justFocused = event.currentTarget;
    justFocused.select();
  },
  onMouseUp(event: MouseEvent<HTMLInputElement>) {
    if (justFocused !== event.currentTarget) return;
    justFocused = undefined;
    event.preventDefault();
    event.currentTarget.select();
  },
};
