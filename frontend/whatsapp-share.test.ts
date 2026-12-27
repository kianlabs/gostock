import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chunkShareBatches, extractFreshCatalog, MAX_SHARE_PHOTOS, reconcileSelectedWithCatalog,
  resizedDimensions, selectAllReadyIds, shareCandidates, shareCaption, shareFileName, sharePlan,
  toggleModelSelection, stableShareBatches,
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

test("caption penutup memakai nama model dan harga singkat ala Mamah", () => {
  const caption = shareCaption(shareCandidates(products));
  assert.equal(caption, "Gamis A harga 100");
  assert.doesNotMatch(caption, /Motif 002|sinergi/i);
});

test("caption harga beda per ukuran menampilkan rentang harga singkat", () => {
  const caption = shareCaption([{
    productId: 1, motifId: 1, productName: "Deva Set Palazo", motifName: "Motif 001", photoUrl: "/api/photos/x",
    ready: 5, sizes: [
      { size: "L", ready: 3, price: 85000 },
      { size: "XL", ready: 2, price: 95000 },
    ],
  }]);
  assert.equal(caption, "Deva Set Palazo harga 85–95");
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
    shareFileName({ productId: 1, motifId: 9, productName: "Gamis A/B", motifName: "Motif 001!", photoUrl: "/api/photos/x", ready: 1, sizes: [] }),
    "gamis-a-b-motif-001.jpg",
  );
});

test("layar Bagikan WA bagikan semua foto tanpa caption menempel dan kirim teks penutup terpisah", () => {
  const screen = readFileSync(new URL("./src/components/share/whatsapp-share-screen.tsx", import.meta.url), "utf8");
  assert.ok(screen.includes("navigator.share({ files })"));
  assert.ok(screen.includes("shareClosingText"));
  assert.ok(!screen.includes("Caption per foto"));
  assert.ok(!screen.includes("shareSinglePhoto("));
  // Fast pick & antrean batch maks 10 tanpa auto-send.
  assert.ok(screen.includes("Pilih Semua Ready"));
  assert.ok(screen.includes("Bagikan Berikutnya"));
  assert.ok(screen.includes("Ulangi Batch"));
  assert.ok(screen.includes("belum bukti terkirim"));
  assert.ok(screen.includes("extractFreshCatalog(refreshed)"));
  assert.ok(!screen.includes("refreshed.data ?? catalog.data"));
  assert.ok(screen.includes("Coba Lagi"));
});

test("extractFreshCatalog menolak refetch gagal (HTTP 503) walau cache lama masih ada", () => {
  assert.throws(
    () => extractFreshCatalog({ status: "error", isError: true, error: new Error("HTTP 503"), data: products }),
    /Gagal mengecek stok terbaru.*503.*Coba Lagi/,
  );
  assert.throws(
    () => extractFreshCatalog({ isError: true, data: products }),
    /tidak disiapkan dari cache lama/,
  );
  assert.throws(
    () => extractFreshCatalog({ status: "success", isError: false, data: undefined }),
    /Coba Lagi/,
  );
  assert.deepEqual(
    extractFreshCatalog({ status: "success", isError: false, error: null, data: products }),
    products,
  );
});

test("Fast Pick mendukung 105+ foto, pilih semua ready, pilih per model, deselect manual, dan antrean batch maks 10", () => {
  // Buat 11 model × 10 motif = 110 motif, di mana 5 motif habis/tanpa foto -> tepat 105 kandidat valid.
  const catalog: Product[] = [];
  let motifId = 1;
  for (let p = 1; p <= 11; p++) {
    const motifs = [];
    for (let m = 1; m <= 10; m++) {
      const isOut = p === 11 && m > 5;
      motifs.push({
        id: motifId++,
        name: `Motif ${String(m).padStart(3, "0")}`,
        image_url: isOut && m % 2 === 0 ? "" : `/api/photos/p${p}-m${m}`,
        variants: [{
          id: motifId * 10,
          size: "All Size",
          price: 80000 + p * 5000,
          stock: isOut ? 0 : 3,
          reserved: 0,
          available: isOut ? 0 : 3,
          uses_default_price: true,
        }],
      });
    }
    catalog.push({ id: p, name: `Model ${p}`, price: 80000 + p * 5000, motifs });
  }

  const allCandidates = shareCandidates(catalog);
  assert.equal(allCandidates.length, 105);

  // Pilih Semua Ready otomatis memilih 105 motif berfoto ready > 0.
  const allIds = selectAllReadyIds(allCandidates);
  assert.equal(allIds.size, 105);

  // Deselect manual 2 motif -> 103 foto -> 11 batch (10×10 + 1×3), urutan & caption terjaga.
  allIds.delete(allCandidates[0].motifId);
  allIds.delete(allCandidates[50].motifId);
  const selected = allCandidates.filter((c) => allIds.has(c.motifId));
  assert.equal(selected.length, 103);
  const batches = chunkShareBatches(selected, MAX_SHARE_PHOTOS);
  assert.equal(batches.length, 11);
  assert.equal(batches[0].items.length, 10);
  assert.equal(batches[10].items.length, 3);
  assert.deepEqual(
    batches.flatMap((b) => b.items.map((i) => i.motifId)),
    selected.map((i) => i.motifId),
  );
  const captionLines = shareCaption(selected).split("\n");
  assert.equal(captionLines.length, 11);
  assert.equal(captionLines[0], "Model 1 harga 85");
  assert.equal(captionLines[10], "Model 11 harga 135");

  // Pilih per Model: toggle on & toggle off.
  const model2Items = allCandidates.filter((c) => c.productId === 2);
  let pick = toggleModelSelection(new Set(), model2Items);
  assert.equal(pick.size, 10);
  pick = toggleModelSelection(pick, model2Items);
  assert.equal(pick.size, 0);

  // Cek ulang stok ready: bila 3 motif habis saat refetch, otomatis dilewati dan dilaporkan.
  const shrunk = allCandidates.slice(3);
  const reconciled = reconcileSelectedWithCatalog(selectAllReadyIds(allCandidates), shrunk);
  assert.equal(reconciled.removedCount, 3);
  assert.equal(reconciled.valid.length, 102);
});

test("stable Fast Pick keeps opened photos out of remaining groups after stock changes", () => {
  const candidates = Array.from({ length: 13 }, (_, i) => ({
    productId: 1, motifId: i + 1, productName: "Model", motifName: String(i + 1),
    photoUrl: "/api/photos/" + i, ready: 1, sizes: [{ size: "M", ready: 1, price: 85000 }],
  }));
  const ids = selectAllReadyIds(candidates);
  const original = stableShareBatches(ids, candidates, new Set());
  const opened = new Set(original[0].items.map(({ motifId }) => motifId));
  const after = stableShareBatches(ids, candidates.slice(1).reverse(), opened);
  assert.equal(after[0].queueId, original[0].queueId);
  assert.equal(after[0].opened, true);
  assert.equal(after[1].queueId, original[1].queueId);
  assert.deepEqual(after[1].items.map(({ motifId }) => motifId), [11, 12, 13]);
  const incomplete = stableShareBatches(ids, candidates, new Set([1, 2, 3]));
  assert.deepEqual(incomplete[0].items.map(({ motifId }) => motifId), [4, 5, 6, 7, 8, 9, 10]);
  const emptyFirst = stableShareBatches(ids, candidates.slice(10), opened);
  assert.equal(emptyFirst[0].queueId, original[1].queueId);
  assert.equal(emptyFirst[0].opened, false);
});
