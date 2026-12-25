import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseTheme, THEME_STORAGE_KEY } from "./src/lib/theme.ts";

test("parseTheme default ke dark dan hanya menerima light secara eksplisit", () => {
  assert.equal(parseTheme("light"), "light");
  assert.equal(parseTheme("dark"), "dark");
  assert.equal(parseTheme(null), "dark");
  assert.equal(parseTheme("invalid"), "dark");
});

test("index.html menerapkan tema tersimpan sebelum render untuk mencegah FOUC", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.ok(html.includes(THEME_STORAGE_KEY));
  assert.ok(html.includes("#F7F6F3"));
  assert.ok(html.includes("#101010"));
});

test("Menu screen memuat navigasi operasional, toggle tema, dan pengaturan keamanan", () => {
  const menu = readFileSync(new URL("./src/components/menu/menu-screen.tsx", import.meta.url), "utf8");
  for (const href of ["#/sinergi", "#/siapkan", "#/kas", "#/bagikan", "#/pelanggan", "#/rekening"]) {
    assert.ok(menu.includes(href), `Menu missing ${href}`);
  }
  assert.ok(menu.includes("useTheme"));
  assert.ok(menu.includes("Ganti PIN"));
  assert.ok(menu.includes("Kunci aplikasi"));
});
