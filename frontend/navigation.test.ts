import assert from "node:assert/strict";
import test from "node:test";
import {
  activeTabFromHash,
  resolveCatalogEntryReturnHash,
  resolveOrderReturnHash,
  resolveSectionReturnHash,
} from "./src/lib/navigation.ts";

test("tab aktif mengikuti hash", () => {
  assert.equal(activeTabFromHash("#/beranda"), "home");
  assert.equal(activeTabFromHash("#/pesanan/12"), "orders");
  assert.equal(activeTabFromHash("#/menu"), "menu");
  assert.equal(activeTabFromHash("#/siapkan"), "menu");
  assert.equal(activeTabFromHash("#/sinergi"), "menu");
  assert.equal(activeTabFromHash("#/kas"), "menu");
  assert.equal(activeTabFromHash("#/bagikan"), "menu");
  assert.equal(activeTabFromHash("#/pelanggan/3/edit"), "menu");
  assert.equal(activeTabFromHash("#/stok/1/motif/2"), "stok");
  assert.equal(activeTabFromHash(""), "stok");
});

test("tombol kembali detail pesanan kembali ke halaman terakhir sebelum detail", () => {
  assert.equal(resolveOrderReturnHash("#/siapkan?sumber=sinergi", "#/pesanan/14"), "#/siapkan?sumber=sinergi");
  assert.equal(resolveOrderReturnHash("#/sinergi", "#/pesanan/14"), "#/sinergi");
  assert.equal(resolveOrderReturnHash("#/pelanggan/5", "#/pesanan/14"), "#/pelanggan/5");
  assert.equal(resolveOrderReturnHash("#/pesanan?status=keep", "#/pesanan/14"), "#/pesanan?status=keep");
  assert.equal(resolveOrderReturnHash("#/beranda", "#/pesanan/14"), "#/beranda");
  // Selesai catat pesanan baru tetap kembali ke daftar pesanan, bukan form catat.
  assert.equal(resolveOrderReturnHash("#/pesanan/catat", "#/pesanan/14"), "#/pesanan");
  // Masuk ke tambah barang lalu kembali ke detail tetap mempertahankan halaman asal sebelumnya.
  const duringAdd = resolveOrderReturnHash("#/pesanan/14", "#/pesanan/14/tambah", "#/siapkan");
  assert.equal(duringAdd, "#/siapkan");
  assert.equal(resolveOrderReturnHash("#/pesanan/14/tambah", "#/pesanan/14", duringAdd), "#/siapkan");
});

test("tombol kembali aksi cepat Produk, Restock, dan layar operasional kembali ke halaman terakhir", () => {
  assert.equal(resolveCatalogEntryReturnHash("#/beranda", "#/stok/tambah-model"), "#/beranda");
  assert.equal(resolveCatalogEntryReturnHash("#/beranda", "#/stok?aksi=restock"), "#/beranda");
  assert.equal(resolveCatalogEntryReturnHash("#/stok", "#/stok/tambah-model"), undefined);
  assert.equal(resolveCatalogEntryReturnHash("#/stok", "#/stok?aksi=restock"), undefined);
  assert.equal(resolveSectionReturnHash("siapkan", "#/menu", "#/siapkan"), "#/menu");
  assert.equal(resolveSectionReturnHash("sinergi", "#/pesanan/14", "#/sinergi?pesanan=14"), "#/pesanan/14");
  assert.equal(resolveSectionReturnHash("kas", "#/beranda", "#/kas"), "#/beranda");
});
