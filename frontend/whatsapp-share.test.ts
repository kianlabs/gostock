import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  resizedDimensions, shareCandidates, shareCaption, shareFileName, sharePhotoCaption, sharePlan,
} from "./src/lib/whatsapp-share.ts";
import type { Product } from "./src/types/product.ts";

const products: Product[] = [{
  id: 1, name: "Gamis A", price: 100000,
  motifs: [
    { id: 11, name: "Motif 001", image_url: "/api/photos/abc", variants: [
      { id: 1, size: "M", price: 100000, stock: 5, reserved: 2, available: 3, uses_default_price: true },
      { id: 2, size: "L", price: 110000, stock: 2, reserved: 2, available: 0, uses_default_price: false },
    ] },
    { id: 12, name: "Motif 002", image_url: "/api/photos/def", variants: [
      { id: 3, size: "M", price: 100000, stock: 1, reserved: 1, available: 0, uses_default_price: true },
    ] },
    { id: 13, name: "Motif 003", image_url: "https://contoh.invalid/foto.jpg", variants: [
      { id: 4, size: "M", price: 100000, stock: 4, reserved: 0, available: 4, uses_default_price: true },
    ] },
    { id: 14, name: "Motif 004", image_url: "", variants: [
      { id: 5, size: "M", price: 100000, stock: 4, reserved: 0, available: 4, uses_default_price: true },
    ] },
  ],
}];

test("hanya stok sendiri ready berfoto valid yang bisa dibagikan", () => {
  const candidates = shareCandidates(products);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].motifId, 11);
  assert.equal(candidates[0].ready, 3);
  assert.deepEqual(candidates[0].sizes, [{ size: "M", ready: 3, price: 100000 }]);
});

test("caption memakai harga katalog dan ukuran ready saja", () => {
  const caption = shareCaption(shareCandidates(products));
  assert.match(caption, /1\. Gamis A — Motif 001/);
  assert.match(caption, /Harga Rp100\.000/);
  assert.match(caption, /Ukuran ready: M \(3\)/);
  assert.doesNotMatch(caption, /Motif 002|sinergi/i);
});

test("caption harga beda per ukuran ditulis per ukuran", () => {
  const caption = shareCaption([{
    motifId: 1, productName: "Set B", motifName: "Motif 001", photoUrl: "/api/photos/x",
    ready: 5, sizes: [
      { size: "M", ready: 3, price: 100000 },
      { size: "XL", ready: 2, price: 120000 },
    ],
  }]);
  assert.match(caption, /M Rp100\.000 \(3\), XL Rp120\.000 \(2\)/);
});

test("rencana bagikan mengikuti canShare, bukan tebakan", () => {
  const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
  const share = async () => undefined;
  assert.equal(sharePlan({ share, canShare: () => true }, [file], "halo"), "files-with-caption");
  assert.equal(sharePlan({ share, canShare: () => true }, [file], ""), "files-only");
  assert.equal(
    sharePlan({ share, canShare: (data) => !data.text }, [file], "halo"),
    "files-only",
  );
  assert.equal(
    sharePlan({ share, canShare: (data) => !data.files }, [file], "halo"),
    "caption-only",
  );
  assert.equal(sharePlan({}, [file], "halo"), "fallback");
  assert.equal(
    sharePlan({ share, canShare: () => { throw new Error("no"); } }, [file], "halo"),
    "fallback",
  );
});

test("resize maks 1080px menjaga rasio dan nama file aman", () => {
  assert.deepEqual(resizedDimensions(2160, 3240), { width: 720, height: 1080 });
  assert.deepEqual(resizedDimensions(800, 600), { width: 800, height: 600 });
  assert.equal(
    shareFileName({ motifId: 9, productName: "Gamis A/B", motifName: "Motif 001!", photoUrl: "/api/photos/x", ready: 1, sizes: [] }),
    "gamis-a-b-motif-001.jpg",
  );
});

test("layar Bagikan WA mengirim foto saja tanpa menempelkan caption ke gambar", () => {
  const screen = readFileSync(new URL("./src/components/share/whatsapp-share-screen.tsx", import.meta.url), "utf8");
  assert.ok(screen.includes("navigator.share({ files })"));
  assert.ok(!screen.includes("{ files, text:"));
  assert.ok(screen.includes("Caption per foto"));
  const single = sharePhotoCaption(shareCandidates(products)[0]);
  assert.match(single, /^Gamis A — Motif 001/);
  assert.match(single, /Harga Rp100\.000/);
  assert.match(single, /Ukuran ready: M \(3\)/);
});
