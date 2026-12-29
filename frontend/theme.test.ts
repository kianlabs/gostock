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

test("theme-init.js eksternal CSP-safe menerapkan tema tersimpan sebelum render", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.ok(html.includes('<script src="/assets/theme-init.js"></script>'));
  assert.ok(!/<script>/.test(html), "index.html tidak boleh memiliki inline <script> karena CSP script-src 'self'");
  const initJs = readFileSync(new URL("./public/assets/theme-init.js", import.meta.url), "utf8");
  assert.ok(initJs.includes(THEME_STORAGE_KEY));
  assert.ok(initJs.includes("#F7F6F3"));
  assert.ok(initJs.includes("#101010"));
  const mainTsx = readFileSync(new URL("./src/main.tsx", import.meta.url), "utf8");
  assert.ok(mainTsx.includes("applyThemeToDocument(getTheme())"));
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
