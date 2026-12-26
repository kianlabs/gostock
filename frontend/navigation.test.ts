import assert from "node:assert/strict";
import test from "node:test";
import {
  activeTabFromHash,
  getBackHash,
  getCatalogEntryReturnHash,
  getOrderReturnHash,
  getSectionReturnHash,
  recordNavigation,
  replaceCurrentNavigation,
  resetNavigationForTests,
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
  assert.equal(activeTabFromHash("#/rekap"), "menu");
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
  assert.equal(resolveOrderReturnHash("#/pesanan/catat", "#/pesanan/14"), "#/pesanan");
  const duringAdd = resolveOrderReturnHash("#/pesanan/14", "#/pesanan/14/tambah", "#/siapkan");
  assert.equal(duringAdd, "#/siapkan");
  assert.equal(resolveOrderReturnHash("#/pesanan/14/tambah", "#/pesanan/14", duringAdd), "#/siapkan");
});

test("tombol kembali seluruh 8 Aksi Cepat Beranda kembali ke Beranda", () => {
  const quickActions: { href: string; read: () => string | undefined }[] = [
    { href: "#/pesanan/catat", read: () => getBackHash("#/pesanan") },
    { href: "#/sinergi?tab=entry", read: () => getSectionReturnHash("sinergi", "#/beranda") },
    { href: "#/siapkan", read: () => getSectionReturnHash("siapkan", "#/beranda") },
    { href: "#/kas", read: () => getSectionReturnHash("kas", "#/beranda") },
    { href: "#/stok?aksi=restock", read: () => getCatalogEntryReturnHash() },
    { href: "#/stok/tambah-model", read: () => getCatalogEntryReturnHash() },
    { href: "#/bagikan", read: () => getSectionReturnHash("bagikan", "#/beranda") },
    { href: "#/pelanggan", read: () => getBackHash("#/menu") },
  ];
  for (const { href, read } of quickActions) {
    resetNavigationForTests("#/beranda");
    recordNavigation(href);
    assert.equal(read(), "#/beranda", `Aksi cepat ${href} harus kembali ke #/beranda`);
  }
});

test("tombol kembali seluruh layar Menu kembali ke Menu dan mendukung rantai bertingkat bebas ping-pong", () => {
  for (const [href, section] of [
    ["#/sinergi", "sinergi"],
    ["#/siapkan", "siapkan"],
    ["#/kas", "kas"],
    ["#/bagikan", "bagikan"],
    ["#/pelanggan", "pelanggan"],
    ["#/rekening", "rekening"],
  ] as const) {
    resetNavigationForTests("#/menu");
    recordNavigation(href);
    assert.equal(getSectionReturnHash(section, "#/beranda"), "#/menu", `Menu -> ${href} harus kembali ke #/menu`);
  }

  // Rantai bertingkat: Menu -> Siapkan (ganti filter) -> Detail #14 -> Pelanggan #5 -> Edit -> Kembali berurutan tanpa ping-pong
  resetNavigationForTests("#/menu");
  recordNavigation("#/siapkan");
  replaceCurrentNavigation("#/siapkan?sumber=sinergi");
  recordNavigation("#/pesanan/14");
  assert.equal(getOrderReturnHash(), "#/siapkan?sumber=sinergi");

  recordNavigation("#/pelanggan/5");
  assert.equal(getBackHash("#/pelanggan"), "#/pesanan/14");

  recordNavigation("#/pelanggan/5/edit");
  recordNavigation("#/pelanggan/5"); // Simpan/kembali dari edit
  assert.equal(getBackHash("#/pelanggan"), "#/pesanan/14");

  recordNavigation("#/pesanan/14"); // Kembali dari detail pelanggan ke detail pesanan
  assert.equal(getOrderReturnHash(), "#/siapkan?sumber=sinergi");

  recordNavigation("#/siapkan?sumber=sinergi"); // Kembali dari detail pesanan ke siapkan
  assert.equal(getSectionReturnHash("siapkan", "#/beranda"), "#/menu");
});

test("catat pesanan dari detail motif atau pelanggan kembali ke layar asal; setelah simpan tidak kembali ke form catat", () => {
  // Dari Detail Motif -> Catat pesanan -> Kembali
  resetNavigationForTests("#/stok");
  recordNavigation("#/stok/1");
  recordNavigation("#/stok/1/motif/2");
  recordNavigation("#/pesanan/catat?model=1&motif=2");
  assert.equal(getBackHash("#/pesanan"), "#/stok/1/motif/2");

  // Dari Beranda -> Catat pesanan -> Simpan (#/pesanan/25) -> Kembali langsung ke Beranda (bukan #/pesanan/catat)
  resetNavigationForTests("#/beranda");
  recordNavigation("#/pesanan/catat");
  recordNavigation("#/pesanan/25");
  assert.equal(getOrderReturnHash(), "#/beranda");

  // Dari Pesanan?status=keep -> Catat pesanan -> Simpan (#/pesanan/25) -> Kembali ke Pesanan?status=keep
  resetNavigationForTests("#/pesanan");
  replaceCurrentNavigation("#/pesanan?status=keep");
  recordNavigation("#/pesanan/catat");
  recordNavigation("#/pesanan/25");
  assert.equal(getOrderReturnHash(), "#/pesanan?status=keep");

  // Dari Stok -> Tambah model / Restock tetap memakai back internal katalog (undefined)
  resetNavigationForTests("#/stok");
  recordNavigation("#/stok/tambah-model");
  assert.equal(getCatalogEntryReturnHash(), undefined);
  assert.equal(resolveCatalogEntryReturnHash("#/beranda", "#/stok/tambah-model"), "#/beranda");
  assert.equal(resolveSectionReturnHash("sinergi", "#/pesanan/14", "#/sinergi?pesanan=14"), "#/pesanan/14");
});
