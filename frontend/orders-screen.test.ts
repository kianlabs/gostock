import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("banner gagal diperbarui tetap tampil saat daftar pesanan kosong", () => {
  const screen = readFileSync(
    new URL("./src/components/orders/orders-screen.tsx", import.meta.url),
    "utf8",
  );
  // Cabang kosong harus merender refetchBanner sebelum state kosong,
  // bukan mengembalikan state kosong saja.
  assert.match(
    screen,
    /if \(!orders\.length\) return <>\{refetchBanner\}<CatalogState status=\{\{ kind: "empty"/,
  );
});
