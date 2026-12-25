import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Beranda Business Minimal mempertahankan ringkasan stok, 8 Aksi Cepat 4x2, dan 5 Perlu Ditangani", () => {
  const src = readFileSync(new URL("./src/components/dashboard/dashboard-screen.tsx", import.meta.url), "utf8");
  // Branding gostock. & Dans Label
  assert.ok(src.includes("gostock."));
  assert.ok(src.includes("Dans Label"));
  // Ringkasan stok lengkap: Ready, Fisik, Keep, model & motif
  assert.ok(src.includes("data.ready"));
  assert.ok(src.includes("data.physical"));
  assert.ok(src.includes("data.keep"));
  assert.ok(src.includes("data.models"));
  assert.ok(src.includes("data.motifs"));
  // 8 Aksi Cepat dalam grid 4 kolom (4x2)
  assert.ok(src.includes("grid-cols-4"));
  for (const href of [
    "#/pesanan/catat",
    "#/sinergi?tab=entry",
    "#/siapkan",
    "#/kas",
    "#/stok?aksi=restock",
    "#/stok/tambah-model",
    "#/bagikan",
    "#/pelanggan",
  ]) {
    assert.ok(src.includes(href), `Dashboard quick action missing ${href}`);
  }
  // Seluruh 5 indikator Perlu Ditangani
  for (const href of [
    "#/pesanan?status=active",
    "#/pesanan?payment=unpaid",
    "#/pesanan?payment=refund_due",
    "#/pesanan?status=prepared",
    "#/pesanan?status=expiring",
  ]) {
    assert.ok(src.includes(href), `Perlu ditangani missing ${href}`);
  }
  // Tidak ada analitik omzet/growth fiktif
  assert.doesNotMatch(src, /omzet|growth|best seller|market summary/i);
});
