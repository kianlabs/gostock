import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isLowOrOutReady, sortProductsAZ, summarizeModelStock } from "./src/lib/stock-ux.ts";
import { getSavedScrollPosition, resetNavigationForTests, saveScrollPosition } from "./src/lib/navigation.ts";
import { buildReconcileStockRequest, nextPendingItemId, summarizeReconcileProgress, requireItemGuard, missingStockLines, isMatchEvidence } from "./src/lib/reconcile-store.ts";
import type { Product } from "./src/types/product.ts";

function makeProduct(id: number, name: string, motifs: Product["motifs"]): Product {
  return { id, name, price: 85000, motifs };
}

test("urutan model A-Z case-insensitive dan motif tetap urut ID", () => {
  const input = [
    makeProduct(1, "zara dress", []),
    makeProduct(2, "Aisha Set", [
      { id: 20, name: "Motif 002", image_url: "", variants: [] },
      { id: 10, name: "Motif 001", image_url: "", variants: [] },
    ]),
    makeProduct(3, "bunga tunik", []),
    makeProduct(4, "Baju Koko", []),
  ];
  const sorted = sortProductsAZ(input);
  assert.deepEqual(sorted.map((p) => p.name), ["Aisha Set", "Baju Koko", "bunga tunik", "zara dress"]);
  assert.deepEqual(sorted[0].motifs.map((m) => m.id), [20, 10]);
  assert.equal(input[0].name, "zara dress");
});

test("filter perlu dicek memakai stok ready (0-2 pcs), bukan fisik atau keep", () => {
  assert.equal(isLowOrOutReady(0), true);
  assert.equal(isLowOrOutReady(1), true);
  assert.equal(isLowOrOutReady(2), true);
  assert.equal(isLowOrOutReady(3), false);

  const product = makeProduct(1, "Aisha", [
    {
      id: 101,
      name: "Motif 001",
      image_url: "",
      variants: [
        // Fisik 5 tapi Keep 4 -> Ready 1 (wajib masuk Perlu dicek!)
        { id: 1, size: "M", price: 85000, stock: 5, reserved: 4, available: 1, uses_default_price: true },
      ],
    },
    {
      id: 102,
      name: "Motif 002",
      image_url: "",
      variants: [
        { id: 2, size: "L", price: 85000, stock: 5, reserved: 0, available: 5, uses_default_price: true },
      ],
    },
    {
      id: 103,
      name: "Motif 003",
      image_url: "",
      variants: [
        { id: 3, size: "XL", price: 85000, stock: 2, reserved: 2, available: 0, uses_default_price: true },
      ],
    },
  ]);

  const summary = summarizeModelStock(product);
  assert.equal(summary.ready, 6);
  assert.equal(summary.keep, 6);
  assert.equal(summary.attentionCount, 2); // Motif 001 (1 ready) + Motif 003 (0 ready)
  assert.equal(summary.lowStockCount, 1);  // Motif 001 saja (1-2 ready)
});

test("pemulihan scroll menyimpan posisi per rute dan dibersihkan saat reset", () => {
  resetNavigationForTests("#/stok");
  saveScrollPosition("#/stok?model=a", 420);
  assert.equal(getSavedScrollPosition("#/stok"), 420);
  saveScrollPosition("#/stok/1", 180);
  assert.equal(getSavedScrollPosition("#/stok/1"), 180);
  assert.equal(getSavedScrollPosition("#/stok/2"), undefined);
  resetNavigationForTests("#/stok");
  assert.equal(getSavedScrollPosition("#/stok"), undefined);
});

test("progres cocokkan stok dan payload koreksi mempertahankan guard expected_physical", () => {
  const items = [
    { id: "a", status: "adjusted" as const },
    { id: "b", status: "checked" as const },
    { id: "c", status: "pending" as const, pendingRequest: { productId: 1, variantId: 2, expectedPhysical: 5, expectedSize: "M", nextPhysical: 4, body: "{}", key: "k1" } },
    { id: "d", status: "pending" as const },
  ];
  assert.deepEqual(summarizeReconcileProgress(items), {
    total: 4,
    done: 2,
    pending: 2,
    checked: 1,
    adjusted: 1,
    uncertain: 1,
  });
  assert.equal(nextPendingItemId(items, "b"), "c");
  assert.equal(nextPendingItemId(items, "c"), "d");
  assert.equal(nextPendingItemId([{ id: "a", status: "checked" as const }], "a"), undefined);

  assert.deepEqual(buildReconcileStockRequest({ id: 9, stock: 5, size: "XL" }, 3), {
    reason: "koreksi",
    changes: [{ variant_id: 9, quantity: 3, expected_physical: 5, expected_size: "XL" }],
  });
});

test("swipe back iOS melewati animasi ganda sambil menjaga navigasi programatik", () => {
  const motion = readFileSync(new URL("./src/lib/motion.ts", import.meta.url), "utf8");
  const catalogNav = readFileSync(new URL("./src/lib/catalog-navigation.ts", import.meta.url), "utf8");
  const workspace = readFileSync(new URL("./src/workspace-app.tsx", import.meta.url), "utf8");
  const motifCard = readFileSync(new URL("./src/components/catalog/motif-card.tsx", import.meta.url), "utf8");
  const notifToggle = readFileSync(new URL("./src/components/auth/notification-toggle.tsx", import.meta.url), "utf8");

  assert.match(motion, /isIOSWebKit/);
  assert.match(motion, /skipTransition/);
  assert.match(catalogNav, /isNativeHistorySwipe/);
  assert.match(catalogNav, /markProgrammaticNavigation/);
  assert.match(workspace, /isIOSWebKit\(\) && !consumeProgrammaticNavigation\(\)/);
  assert.match(motifCard, /Keep/);
  assert.match(motifCard, /Restock/);
  assert.match(notifToggle, /Kirim notifikasi tes/);
  assert.match(notifToggle, /Jenis notifikasi yang didukung/);
});

test("pengaturan push hanya mencantumkan tiga jenis utama", () => {
  const toggle = readFileSync(new URL("./src/components/auth/notification-toggle.tsx", import.meta.url), "utf8");
  const supported = toggle.match(/const supportedEvents = \[([\s\S]*?)\] as const/);
  assert.ok(supported);
  assert.deepEqual([...supported[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]), [
    "Pesanan baru masuk",
    "Pesanan dibatalkan",
    "Pembayaran diterima / lunas",
  ]);
});

test("reconcile item guards protect pending evidence against another tab", () => {
  const item = { id: "photo", fileName: "a.jpg", photoBlob: new Blob(), status: "pending" as const,
    revision: 3, updatedAt: 0, pendingRequest: { productId: 1, variantId: 2, expectedPhysical: 5, expectedSize: "M", nextPhysical: 4,
    body: "{}", key: "original" } };
  assert.throws(() => requireItemGuard(item, { revision: 2 }), /tab lain/);
  assert.throws(() => requireItemGuard(item, { revision: 3 }), /tab lain/);
  assert.throws(() => requireItemGuard(item, { pendingKey: "other" }), /tab lain/);
  assert.doesNotThrow(() => requireItemGuard(item, { pendingKey: "original" }));
  assert.doesNotThrow(() => requireItemGuard({ ...item, pendingRequest: undefined }, { revision: 3 }));
});

test("model photo completeness only proposes unpaired motifs and preserves Keep on every size", () => {
  const variant = (id: number, stock: number, reserved: number) => ({
    id, size: "M", stock, reserved, available: stock-reserved, price: 85000, uses_default_price: true,
  });
  const product = makeProduct(9, "Model lengkap", [
    { id: 1, name: "Matched", image_url: "", variants: [variant(1, 7, 0), { ...variant(2, 4, 0), size: "L" }] },
    { id: 2, name: "Missing", image_url: "/api/photos/asli", thumbnail_url: "/api/photos/kecil", variants: [variant(3, 5, 2)] },
    { id: 3, name: "Zero", image_url: "", variants: [variant(4, 2, 2)] },
  ]);
  assert.deepEqual(missingStockLines(product, new Set()), []);
  assert.deepEqual(missingStockLines(product, new Set([1])), [{ motifId: 2, motifName: "Missing", photoUrl: "/api/photos/kecil", size: "M", ready: 3,
    change: { variant_id: 3, quantity: 2, expected_physical: 5, expected_reserved: 2, expected_size: "M" } }]);
});

test("foto yang sudah dipasangkan adalah bukti dan tidak boleh dihapus", () => {
  assert.equal(isMatchEvidence({ status: "pending" }), false);
  assert.equal(isMatchEvidence({ status: "checked", matchedMotifId: 1 }), true);
  assert.equal(isMatchEvidence({ status: "adjusted", matchedMotifId: 1 }), true);
  // Koreksi yang ditolak server tetap menyisakan pasangan motifnya.
  assert.equal(isMatchEvidence({ status: "pending", matchedMotifId: 1 }), true);
});
