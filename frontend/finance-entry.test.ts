import assert from "node:assert/strict";
import test from "node:test";
import { caretAfterFormat, editAmount, formatAmountInput } from "./src/components/finance/amount-input.ts";
import { financePeriodLabel, isCurrentPeriod, shiftFinancePeriod } from "./src/components/finance/finance-days.ts";
import { parseRupiahAmount } from "./src/components/orders/payment-entry-data.ts";

test("nominal diketik mendapat titik ribuan dan tetap terbaca parser", () => {
  const cases: [string, string][] = [
    ["", ""], ["5", "5"], ["5000", "5.000"], ["50.0000", ""], ["50.00", ""],
    ["Rp50.000,00 ", "50.000"], ["\u00a0Rp 50.000,00\u00a0", "50.000"],
    ["50.000,05", ""], ["50,000.00", ""], ["50.000,00 IDR", ""], ["-5000", ""],
    ["Rp 1.250.000", "1.250.000"], ["50.000,00", "50.000"], ["50,000", "50.000"], ["007", "7"], ["0", "0"], ["abc", ""],
  ];
  assert.equal(formatAmountInput("50.0000", true), "500.000");
  assert.equal(formatAmountInput("50.00", true), "5.000");
  for (const [raw, want] of cases) assert.equal(formatAmountInput(raw), want, raw);
  assert.equal(parseRupiahAmount(formatAmountInput("1250000")), 1_250_000);
  // Digit berlebih tidak boleh diam-diam berubah menjadi angka lain.
  assert.equal(parseRupiahAmount(formatAmountInput("9".repeat(17))), undefined);
});

test("input ditolak mempertahankan nominal dan memblokir lanjutan pecahan", () => {
  const draft = { value: "50.000", caret: 6, invalid: false };
  for (const invalid of [",", "x", ",50"]) {
    const rejected = editAmount(draft, draft.value + invalid, 6 + invalid.length, invalid, false);
    assert.deepEqual(rejected, { ...draft, invalid: true });
    assert.deepEqual(editAmount(rejected, "50.0005", 7, "5", false), rejected);
    assert.deepEqual(editAmount(rejected, "50.0000", 7, "0", false), rejected);
    assert.deepEqual(editAmount(rejected, "7000", 4, "7000", false), { value: "7.000", caret: 5, invalid: false });
    assert.deepEqual(editAmount(rejected, "", 0, null, true), { value: "", caret: 0, invalid: false });
  }
});

test("titik desimal tidak mengalikan nominal dan Backspace pertama membatalkan input salah", () => {
  const draft = { value: "50.000", caret: 6, invalid: false };
  for (const mark of [".", ","]) {
    const rejected = editAmount(draft, draft.value + mark, 7, mark, false);
    assert.deepEqual(rejected, { ...draft, invalid: true });
    assert.deepEqual(editAmount(rejected, "50.0005", 7, "5", false), rejected);
    assert.deepEqual(editAmount(rejected, "50.00", 5, null, true), draft);
    assert.equal(editAmount(draft, "50.00", 5, null, true).value, "5.000");
  }
});

test("tempelan pengganti dari WebKit menerima akhir baris tetapi menolak dua baris angka", () => {
  const draft = { value: "50.000", caret: 6, invalid: true };
  for (const ending of ["\n", "\r", "\r\n"]) {
    assert.deepEqual(editAmount(draft, "60000", 5, "60000" + ending, false),
      { value: "60.000", caret: 6, invalid: false });
  }
  assert.deepEqual(editAmount({ ...draft, invalid: false }, "60000", 5, "60\n000", false), draft);
});

test("sisipan digit di tengah dan akhir tetap dibedakan dari tempelan rusak", () => {
  const draft = { value: "5.000", caret: 5, invalid: false };
  assert.equal(editAmount(draft, "5.000000", 8, "000", false).value, "5.000.000");
  assert.equal(editAmount(draft, "5.01200", 5, "12", false).value, "501.200");
  assert.deepEqual(editAmount(draft, "5.000000", 8, "5.000000", false), { ...draft, invalid: true });
});

test("kursor tetap pada digit yang sama setelah titik ditambahkan", () => {
  // "1|000" lalu mengetik 2: "12|000" -> "12|.000"
  assert.equal(caretAfterFormat("12000", 2, "12.000"), 2);
  assert.equal(caretAfterFormat("5000", 4, "5.000"), 5);
  // Menghapus titik memindahkan kursor ke kiri titik, jadi hapus berikutnya mengenai angka.
  assert.equal(caretAfterFormat("50000", 2, "50.000"), 2);
  assert.equal(caretAfterFormat("50000", 0, "50.000"), 0);
});

test("panah periode berpindah hari, minggu, dan bulan tanpa melompati bulan pendek", () => {
  const today = "2026-12-28";
  assert.equal(shiftFinancePeriod("day", "2026-12-01", -1, today), "2026-11-30");
  assert.equal(shiftFinancePeriod("week", "2026-12-28", -1, today), "2026-12-21");
  assert.equal(shiftFinancePeriod("month", "2026-03-31", -1, today), "2026-02-01");
  assert.equal(shiftFinancePeriod("month", "2026-01-15", -1, today), "2025-12-01");
  // Kembali ke periode berjalan memakai hari ini agar pindah ke mode Hari tetap relevan.
  assert.equal(shiftFinancePeriod("month", "2026-11-01", 1, today), today);
  assert.equal(shiftFinancePeriod("week", "2026-12-21", 1, today), today);
});

test("periode berjalan menghentikan panah maju; minggu mulai Senin", () => {
  const today = "2026-12-28"; // Senin
  assert.equal(isCurrentPeriod("day", "2026-12-28", today), true);
  assert.equal(isCurrentPeriod("day", "2026-12-27", today), false);
  assert.equal(isCurrentPeriod("week", "2026-12-27", today), false);
  assert.equal(isCurrentPeriod("week", "2027-01-03", today), true);
  assert.equal(isCurrentPeriod("month", "2026-12-01", today), true);
  assert.equal(isCurrentPeriod("month", "2027-01-01", today), true); // masa depan ikut berhenti
  assert.equal(isCurrentPeriod("month", "2026-11-30", today), false);
});

test("label periode ringkas dan jelas di pergantian bulan serta tahun", () => {
  const today = "2026-12-28";
  assert.equal(financePeriodLabel("day", "2026-12-28", today), "Hari ini, 28 Des");
  assert.equal(financePeriodLabel("day", "2026-12-26", today), "Sab, 26 Des");
  assert.equal(financePeriodLabel("week", "2026-12-27", today), "21–27 Des 2026");
  assert.equal(financePeriodLabel("week", "2026-12-01", today), "30 Nov – 6 Des 2026");
  assert.equal(financePeriodLabel("week", "2026-12-28", today), "28 Des 2026 – 3 Jan 2027");
  assert.equal(financePeriodLabel("month", "2026-11-15", today), "November 2026");
});

test("awalan yang ditolak tidak boleh hilang lalu mengubah digit berikutnya menjadi uang masuk", () => {
  const empty = { value: "", caret: 0, invalid: false };
  for (const prefix of ["-", ".", ",", "−"]) {
    const rejected = editAmount(empty, prefix, 1, prefix, false);
    assert.equal(rejected.invalid, true);
    const next = editAmount(rejected, rejected.value + "5", 2, "5", false);
    assert.equal(next.invalid, true);
    assert.equal(parseRupiahAmount(next.value), undefined);
    assert.deepEqual(editAmount(next, "", 0, null, true), empty);
    assert.equal(editAmount(next, "50000", 5, "50000", false).value, "50.000");
  }
});
