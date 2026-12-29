import assert from "node:assert/strict";
import test from "node:test";
import type { FinanceEntry } from "./src/api/finance.ts";
import { entriesByDay, financeDayLabel, financeTime, signedRupiah } from "./src/components/finance/finance-days.ts";

const entry = (id: number, iso: string, is_historical = false): FinanceEntry => ({
  id, direction: "in", category: "customer_payment", amount: 1000, account_id: 1, account_label: "Kas tunai",
  method: "cash", occurred_at: Date.parse(iso) / 1000, source_kind: "order_payment", source_id: id,
  is_historical, is_corrected: false, created_at: 0,
});

test("catatan kas dikelompokkan menurut hari WIB, histori estimasi terpisah", () => {
  const groups = entriesByDay([
    entry(3, "2026-12-28T00:00:00+07:00"),
    entry(2, "2026-12-27T23:59:59+07:00"),
    entry(1, "2026-12-27T12:00:00+07:00", true),
  ]);
  assert.deepEqual([...groups].map(([key, items]) => [key, items.map((item) => item.id)]),
    [["2026-12-28", [3]], ["2026-12-27", [2]], ["historical", [1]]]);
});

test("judul hari ringkas dengan penanda Hari ini dan Kemarin", () => {
  assert.deepEqual(financeDayLabel("2026-12-28", "2026-12-28"), { title: "Hari ini", detail: "28 Des" });
  assert.deepEqual(financeDayLabel("2026-12-27", "2026-12-28"), { title: "Kemarin", detail: "27 Des" });
  assert.deepEqual(financeDayLabel("2026-12-26", "2026-12-28"), { title: "Sab, 26 Des", detail: "" });
  // Pergantian tahun: tahun ditulis agar periode Semua tidak ambigu.
  assert.deepEqual(financeDayLabel("2025-12-31", "2026-01-01"), { title: "Kemarin", detail: "31 Des 2025" });
  assert.deepEqual(financeDayLabel("2025-12-26", "2026-12-28"), { title: "Jum, 26 Des 2025", detail: "" });
  assert.deepEqual(financeDayLabel("historical", "2026-12-28"), { title: "Tanggal perkiraan", detail: "histori lama" });
});

test("selisih bertanda dan jam selalu WIB", () => {
  assert.equal(signedRupiah(450000), "+Rp450.000");
  assert.equal(signedRupiah(-50000), "-Rp50.000");
  assert.equal(signedRupiah(0), "Rp0");
  assert.equal(financeTime(Date.parse("2026-12-28T07:20:00Z") / 1000), "14.20");
});
