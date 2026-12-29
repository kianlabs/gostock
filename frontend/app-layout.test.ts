import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const layout = readFileSync(
  new URL("./src/components/layout/app-layout.tsx", import.meta.url),
  "utf8",
);
const css = readFileSync(
  new URL("./src/components/layout/app-layout.css", import.meta.url),
  "utf8",
);
const nav = readFileSync(
  new URL("./src/components/layout/bottom-nav.tsx", import.meta.url),
  "utf8",
);

test("nav bawah sticky di aliran layout, bukan fixed melayang", () => {
  // Nav fixed di iPhone bisa melayang di tengah layar dan menimpa
  // item terakhir daftar; sticky menjaga nav tetap di bawah konten.
  assert.match(nav, /className="app-bottom app-bottom-nav"/);
  assert.match(css, /\.app-bottom-nav \{\s+position: sticky;/);
  assert.match(css, /bottom: max\(18px, env\(safe-area-inset-bottom, 0px\)\);/);
});

test("konten bisa digeser sampai item terakhir di atas nav", () => {
  // Wrapper kolom setinggi viewport dan main flex-1 membuat nav
  // selalu di bawah, termasuk saat daftar pendek.
  assert.match(layout, /flex min-h-dvh w-full max-w-md min-w-0 flex-1 flex-col/);
  assert.match(layout, /app-main mx-auto w-full max-w-md flex-1/);
  // Nav sticky cukup jarak pb-12; footer aksi fixed tetap ruang penuh
  // termasuk safe-area iPhone.
  assert.match(
    layout,
    /footer === undefined \? "pb-12" : "pb-\[calc\(112px\+env\(safe-area-inset-bottom,0px\)\)\]"/,
  );
});
