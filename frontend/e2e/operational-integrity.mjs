// Run against a FRESH synthetic local database only.
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs FIXTURE_PIN=123456 node e2e/operational-integrity.mjs chromium http://127.0.0.1:18747
import assert from "node:assert/strict";
import process from "node:process";
const [engine = "chromium", baseURL] = process.argv.slice(2);
assert.match(baseURL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/, "Synthetic loopback server required");
const { [engine]: browserType } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await browserType.launch();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGM4YRQARwzEcQAgEhShzNVBzAAAAABJRU5ErkJggg==", "base64");
const photos = (n) => Array.from({ length: n }, (_, i) => ({ name: `foto${i + 1}.png`, mimeType: "image/png", buffer: png }));
const reconcileRoute = "/#/stok?aksi=cocokkan";
const errors = [];
async function context(options = {}) {
  return browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", ...options });
}
async function pageOf(ctx) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
}
async function login(page) {
  assert.equal((await page.request.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN || "123456" } })).status(), 200);
}
async function currentProduct(page, id) {
  return (await (await page.request.get("/api/products")).json()).find((p) => p.id === id);
}
async function physical(page, product, variant) {
  return (await currentProduct(page, product.id)).motifs[0].variants.find((v) => v.id === variant.id).stock;
}
async function openMatch(page, product, index, size) {
  await page.getByRole("button", { name: new RegExp("Buka foto " + index) }).click();
  await page.locator("#reconcile-model-select").selectOption(String(product.id));
  await page.getByRole("list", { name: "Pilihan motif katalog" }).getByRole("button").first().click();
  await page.getByRole("group", { name: "Pilih ukuran" }).getByRole("button", { name: new RegExp("^" + size + " ·") }).click();
}
async function startQueue(page, n) {
  await page.goto(reconcileRoute);
  await page.getByRole("heading", { name: "Cocokkan Stok" }).waitFor();
  await page.locator("input[type=file]").setInputFiles(photos(n));
  await page.getByRole("button", { name: new RegExp("Buka foto " + n) }).waitFor();
}
try {
  const first = await context();
  const page = await pageOf(first);
  await login(page);
  assert.equal((await page.request.get("/api/products").then(r => r.json())).length, 0, "Use a fresh synthetic DB");
  const create = await page.request.post("/api/products", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Audit Synthetic", price: 85000, initial_motif: { name: "Motif Uji", variants: [{ size: "M", stock: 5 }, { size: "L", stock: 4 }] } },
  });
  assert.equal(create.status(), 201, await create.text());
  const product = await create.json();
  const variant = product.motifs[0].variants.find((v) => v.size === "M");

  // Draft tetap diblokir jika stok berubah di perangkat lain.
  await startQueue(page, 1);
  await openMatch(page, product, 1, "M");
  const check = page.getByRole("button", { name: /Konfirmasi sudah dicek/ });
  assert.equal(await check.isEnabled(), true);
  await page.getByRole("textbox", { name: "jumlah fisik M" }).fill("");
  assert.equal(await check.isEnabled(), false, "blank quantity must not be marked checked");
  await page.getByRole("textbox", { name: "jumlah fisik M" }).fill("5");
  const restock = await page.request.post(`/api/products/${product.id}/stock`, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { reason: "barang_masuk", changes: [{ variant_id: variant.id, quantity: 4 }] },
  });
  assert.equal(restock.status(), 200, await restock.text());
  await page.clock.setFixedTime(new Date(Date.now() + 60000));
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    window.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByRole("button", { name: "Muat ulang stok" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Konfirmasi koreksi/ }).count(), 0);
  assert.equal(await physical(page, product, variant), 9);

  // A failed refresh cannot clear the conflict guard; a successful one resets input to 9.
  await page.route("**/api/products", r => r.fulfill({ status: 503, body: "unavailable" }), { times: 1 });
  await page.getByRole("button", { name: "Muat ulang stok" }).click();
  await page.getByRole("alert").filter({ hasText: /gagal|unavailable/i }).first().waitFor();
  await page.getByRole("button", { name: "Muat ulang stok" }).click();
  await check.waitFor();
  assert.equal(await page.getByRole("textbox", { name: "jumlah fisik M" }).inputValue(), "9");
  await page.getByRole("textbox", { name: "jumlah fisik M" }).fill("8");
  let catalogGets = 0;
  page.on("request", r => { if (r.method() === "GET" && r.url().endsWith("/api/products")) catalogGets++; });
  await page.getByRole("button", { name: /Konfirmasi koreksi/ }).click();
  // Stok ukuran lain pada motif yang sama ikut diperbarui tanpa memuat ulang halaman.
  await page.getByText("1 ukuran sudah dicek, 1 belum.").waitFor();
  assert.equal(await page.getByRole("textbox", { name: "jumlah fisik L" }).inputValue(), "4");
  assert.equal(await page.getByRole("button", { name: "Muat ulang stok" }).count(), 0);
  await check.click();
  await page.getByRole("heading", { name: "Cocokkan Stok" }).waitFor();
  assert.equal(catalogGets, 1, "one successful correction needs one catalog GET");
  assert.equal(await physical(page, product, variant), 8);
  console.log("GS-01 and GS-04 PASS; catalog refresh=1");
  await first.close();

  // Dua tab mengubah barang berbeda dan salah satu respons hilang.
  const shared = await context();
  const a = await pageOf(shared);
  await login(a);
  await startQueue(a, 2);
  const b = await pageOf(shared);
  await b.goto(reconcileRoute);
  await b.getByRole("button", { name: /Buka foto 2/ }).waitFor();
  await openMatch(b, product, 2, "L");
  await openMatch(a, product, 1, "M");
  await a.getByRole("textbox", { name: "jumlah fisik M" }).fill("9");
  let originalKey;
  await a.route("**/api/products/*/stock", async route => {
    if (route.request().method() !== "POST") return route.continue();
    originalKey = route.request().headers()["idempotency-key"];
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort("failed");
  });
  await a.getByRole("button", { name: /Konfirmasi koreksi/ }).click();
  await a.getByRole("button", { name: "Coba lagi" }).waitFor();
  await b.getByRole("button", { name: /Konfirmasi sudah dicek/ }).click();
  await b.getByRole("button", { name: "Lewati ukuran lain" }).click();
  await b.getByRole("heading", { name: /Foto #1/ }).waitFor();
  await a.reload();
  await a.getByRole("button", { name: /Buka foto 1.*Perlu retry/ }).waitFor();
  await a.getByRole("button", { name: /Buka foto 2.*Dicek/ }).waitFor();
  assert.equal(await physical(a, product, variant), 9);
  await a.getByRole("button", { name: "Selesai & hapus foto" }).click();
  await a.getByRole("alert").filter({ hasText: /hasilnya belum pasti/ }).waitFor();
  await a.getByRole("button", { name: /Buka foto 1.*Perlu retry/ }).waitFor();
  await a.unroute("**/api/products/*/stock");
  await a.getByRole("button", { name: /Buka foto 1.*Perlu retry/ }).click();
  const retry = a.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/stock"));
  await a.getByRole("button", { name: "Coba lagi" }).click();
  assert.equal((await retry).headers()["idempotency-key"], originalKey);
  await a.getByRole("button", { name: "Lewati ukuran lain" }).click();
  await a.getByRole("button", { name: /Buka foto 1.*Dikoreksi/ }).waitFor();
  await a.getByText(/2 \/ 2 selesai/).waitFor();
  assert.equal(await physical(a, product, variant), 9);
  console.log("GS-02 PASS; exact key replay, both photos retained, stock=9");
  await shared.close();

  // Upgrade from v1: preserve IDB photos and unresolved operation from old production client.
  if (engine === "webkit") {
    console.log("Legacy Blob migration fixture skipped in WPE WebKit (Blob storage unsupported); Chromium tests preservation.");
  } else {
    const migration = await context();
    const m = await pageOf(migration);
    await login(m);
    await m.goto("/health");
    await m.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open("gostock-reconcile", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("sessions");
        request.onerror = reject;
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("sessions", "readwrite");
          tx.objectStore("sessions").put({ id: "legacy", createdAt: 1, updatedAt: 1, items: [{
            id: "legacy-1", fileName: "legacy.jpg", photoBlob: new Blob(["legacy-photo"]), status: "pending", updatedAt: 1,
            pendingRequest: { productId: 1, variantId: 1, expectedPhysical: 5, expectedSize: "M", nextPhysical: 6, body: "{}", key: "legacy-pending" },
          }] }, "current");
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = reject;
        };
      });
    });
    await m.goto(reconcileRoute);
    await m.getByRole("button", { name: /legacy.jpg.*Perlu retry/ }).waitFor();
    const legacy = await m.evaluate(async () => new Promise((resolve, reject) => {
      const request = indexedDB.open("gostock-reconcile", 2);
      request.onerror = reject;
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("items", "readonly");
        const row = tx.objectStore("items").get("legacy-1");
        row.onsuccess = () => resolve({ key: row.result.pendingRequest.key, bytes: row.result.photoBlob.size });
        tx.oncomplete = () => db.close();
      };
    }));
    assert.deepEqual(legacy, { key: "legacy-pending", bytes: 12 });
    console.log("IDB upgrade v1→v2 preserves retry and photo PASS");
    await migration.close();
  
  }

  // Owner requirement: a complete list per selected model, not entire catalog.
  const multi = await context();
  const z = await pageOf(multi);
  await login(z);
  const addMissing = await z.request.post(`/api/products/${product.id}/motifs`, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: [{ name: "Tidak muncul", variants: [{ size: "M", stock: 5 }] }],
  });
  assert.equal(addMissing.status(), 201, await addMissing.text());
  const missing = (await currentProduct(z, product.id)).motifs.at(-1).variants[0];
  const customer = await z.request.post("/api/customers", { data: { name: "Synthetic customer" } });
  assert.equal(customer.status(), 201, await customer.text());
  const order = await z.request.post("/api/orders", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { customer_id: (await customer.json()).id, owner: "Kyan", channel: "btc", payment_status: "unpaid",
      payment_method: "cash", confirmed_total: 170000, items: [{ variant_id: missing.id, quantity: 2, expected_size: "M" }] },
  });
  assert.equal(order.status(), 201, await order.text());
  const otherRes = await z.request.post("/api/products", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Model Lain", price: 85000, initial_motif: { name: "Motif lain", variants: [{ size: "M", stock: 7 }] } },
  });
  assert.equal(otherRes.status(), 201, await otherRes.text());
  const other = await otherRes.json();
  await startQueue(z, 2);
  await openMatch(z, product, 1, "M");
  await z.getByRole("button", { name: /Konfirmasi sudah dicek/ }).click();
  await z.getByRole("button", { name: "Lewati ukuran lain" }).click();
  await z.getByRole("heading", { name: /Foto #2/ }).waitFor();
  // Second photo: same queue, another model.
  await z.locator("#reconcile-model-select").selectOption(String(other.id));
  await z.getByRole("list", { name: "Pilihan motif katalog" }).getByRole("button").first().click();
  await z.getByRole("button", { name: /Konfirmasi sudah dicek/ }).click();
  await z.getByRole("heading", { name: "Cocokkan Stok" }).waitFor();
  await z.locator("#missing-model").selectOption(String(product.id));
  await z.getByRole("button", { name: "Tinjau motif tidak muncul" }).click();
  await z.getByRole("list", { name: "Motif tidak muncul di WA" }).getByText(/Keep 2 tetap/).waitFor();
  assert.equal(await z.getByRole("list", { name: "Motif tidak muncul di WA" }).locator("li").count(), 1);
  let bulkKey;
  await z.route("**/api/products/*/stock", async route => {
    if (route.request().method() !== "POST") return route.continue();
    bulkKey = route.request().headers()["idempotency-key"];
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort("failed");
  });
  await z.getByRole("button", { name: "Konfirmasi motif habis" }).click();
  await z.getByRole("button", { name: "Ya, tandai habis" }).click();
  await z.getByRole("button", { name: "Coba lagi koreksi model" }).waitFor();
  await z.reload();
  await z.getByRole("button", { name: "Coba lagi koreksi model" }).waitFor();
  const afterMissing = (await currentProduct(z, product.id)).motifs.at(-1).variants[0];
  assert.deepEqual([afterMissing.stock, afterMissing.reserved, afterMissing.available], [2, 2, 0]);
  assert.equal((await currentProduct(z, other.id)).motifs[0].variants[0].stock, 7);
  assert.equal(await physical(z, product, variant), 9);
  await z.unroute("**/api/products/*/stock");
  const bulkRetry = z.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/stock"));
  await z.getByRole("button", { name: "Coba lagi koreksi model" }).click();
  assert.equal((await bulkRetry).headers()["idempotency-key"], bulkKey);
  await z.getByText("1 model sudah selesai.").waitFor();
  assert.equal(await z.locator("#missing-model option").count(), 2); // placeholder + only the other model
  console.log("COMPLETE_MODEL PASS; 3 ready→0, Keep=2; matched + other model unchanged, replay safe");
  await multi.close();

  // Uji foto bukti, pratinjau, pembatalan, navigasi kembali, dan impor sebagian.
  const remediation = await context();
  const r = await pageOf(remediation);
  await login(r);
  const evidenceRes = await r.request.post("/api/products", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Bukti Foto", price: 85000, initial_motif: { name: "Cocok A", variants: [{ size: "M", stock: 5 }] } },
  });
  assert.equal(evidenceRes.status(), 201, await evidenceRes.text());
  const evidence = await evidenceRes.json();
  const moreMotifs = await r.request.post(`/api/products/${evidence.id}/motifs`, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: [{ name: "Cocok B", variants: [{ size: "M", stock: 6 }] },
      { name: "Hilang C", variants: [{ size: "M", stock: 7 }, { size: "L", stock: 2 }] }],
  });
  assert.equal(moreMotifs.status(), 201, await moreMotifs.text());
  const stocks = async () => (await currentProduct(r, evidence.id)).motifs.flatMap((m) => m.variants.map((v) => v.stock));
  assert.deepEqual(await stocks(), [5, 6, 7, 2]);
  await r.goto("/#/stok");
  await r.getByText("Bukti Foto", { exact: true }).waitFor();
  await r.evaluate(() => { window.location.hash = "/stok?aksi=cocokkan"; });
  await r.getByRole("heading", { name: "Cocokkan Stok" }).waitFor();
  await r.locator("input[type=file]").setInputFiles([photos(1)[0],
    { name: "rusak.jpg", mimeType: "image/jpeg", buffer: Buffer.from("bukan gambar") }, ...photos(3).slice(1)]);
  const failedPhotos = r.getByRole("alert", { name: "Foto gagal diimpor" });
  await failedPhotos.getByText("rusak.jpg").waitFor();
  assert.equal(await r.getByRole("button", { name: /Buka foto/ }).count(), 3);
  console.log("P3-2 PASS; corrupt photo skipped and named, 3 others kept");
  // Keep on a motif that will not appear in the WA list.
  const keepCustomer = await r.request.post("/api/customers", { data: { name: "Keep bukti foto" } });
  const keepOrder = await r.request.post("/api/orders", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { customer_id: (await keepCustomer.json()).id, owner: "Kyan", channel: "btc", payment_status: "unpaid",
      payment_method: "cash", confirmed_total: 85000,
      items: [{ variant_id: (await currentProduct(r, evidence.id)).motifs[2].variants[0].id, quantity: 1, expected_size: "M" }] },
  });
  assert.equal(keepOrder.status(), 201, await keepOrder.text());

  const matchCurrent = async (index) => {
    await r.locator("#reconcile-model-select").selectOption(String(evidence.id));
    await r.getByRole("list", { name: "Pilihan motif katalog" }).getByRole("button").nth(index).click();
  };
  const queueHeading = r.getByRole("heading", { name: "Cocokkan Stok" });
  await r.getByRole("button", { name: /Buka foto 1/ }).click();
  await matchCurrent(0);
  await r.goBack();
  await queueHeading.waitFor();
  assert.match(r.url(), /aksi=cocokkan$/);
  await r.getByRole("button", { name: /Buka foto 1/ }).click();
  await matchCurrent(0);
  await r.getByRole("button", { name: /Konfirmasi sudah dicek/ }).click();
  await r.getByRole("heading", { name: /Foto #2/ }).waitFor();
  await r.goBack(); // after auto-advance
  await queueHeading.waitFor();
  assert.match(r.url(), /aksi=cocokkan$/);
  await r.getByRole("button", { name: /Buka foto 2/ }).click();
  await r.getByRole("button", { name: "Kembali ke antrean", exact: true }).click();
  await queueHeading.waitFor();
  await r.goBack(); // UI close leaves no stray history entry
  await r.getByRole("list", { name: "Daftar model" }).waitFor();
  await r.evaluate(() => { window.location.hash = "/stok?aksi=cocokkan"; });
  await queueHeading.waitFor();
  console.log("P2-5 PASS; Back from photo detail returns to queue, then to Stok");

  await r.getByRole("button", { name: /Buka foto 2/ }).click();
  await matchCurrent(1);
  await r.getByRole("button", { name: /Konfirmasi sudah dicek/ }).click();
  await r.getByRole("heading", { name: /Foto #3/ }).waitFor();
  await r.goBack();
  await queueHeading.waitFor();
  assert.equal(await r.getByRole("button", { name: /Hapus foto [12]$/ }).count(), 0, "matched evidence cannot be deleted");
  await r.getByRole("button", { name: "Hapus foto 3" }).click();
  await r.getByRole("button", { name: "Hapus", exact: true }).click();
  await r.getByText(/2 \/ 2 selesai/).waitFor();
  // Everything is matched, but the failed photo blocks the correction across reloads.
  await r.reload();
  await failedPhotos.getByText("rusak.jpg").waitFor();
  assert.equal(await r.locator("#missing-model").count(), 0, "failed import must block missing-motif correction");
  const broken = { name: "rusak.jpg", mimeType: "image/jpeg", buffer: Buffer.from("tetap rusak") };
  await failedPhotos.getByLabel("Pilih ulang foto gagal").setInputFiles(broken); // guard: no target chosen
  await failedPhotos.getByText("2 foto gagal diimpor").waitFor();
  const reimport = async (file) => {
    const chooser = r.waitForEvent("filechooser");
    await failedPhotos.getByRole("button", { name: "Pilih ulang rusak.jpg" }).first().click();
    await (await chooser).setFiles(file);
  };
  await reimport(photos(1)[0]);
  await failedPhotos.getByText("1 foto gagal diimpor").waitFor();
  await r.getByRole("button", { name: "Hapus foto 3" }).waitFor();
  assert.equal(await r.locator("#missing-model").count(), 0);
  await r.getByRole("button", { name: "Hapus foto 3" }).click();
  await r.getByRole("button", { name: "Hapus", exact: true }).click();
  await r.getByText(/2 \/ 2 selesai/).waitFor();
  assert.equal(await r.locator("#missing-model").count(), 0);
  await failedPhotos.getByRole("button", { name: /Daftar foto sudah lengkap/ }).click();
  await r.getByRole("button", { name: "Kembali", exact: true }).click(); // declining keeps the block
  await failedPhotos.waitFor();
  assert.equal(await r.locator("#missing-model").count(), 0);
  await failedPhotos.getByRole("button", { name: /Daftar foto sudah lengkap/ }).click();
  await r.getByRole("button", { name: "Ya, sudah lengkap" }).click();
  await r.locator("#missing-model").waitFor();
  await r.reload();
  await r.locator("#missing-model").waitFor();
  assert.equal(await failedPhotos.count(), 0);
  // App killed mid-import: the photo that never finished is still known.
  await r.evaluate(() => { window.createImageBitmap = () => new Promise(() => {}); });
  await r.getByLabel("Pilih foto WhatsApp untuk dicocokkan").setInputFiles({ ...photos(1)[0], name: "terputus.png" });
  await r.getByRole("button", { name: /Menyiapkan 1\/1/ }).waitFor();
  await r.waitForFunction(() => !document.querySelector("#missing-model"));
  await r.reload();
  await failedPhotos.getByText("terputus.png").waitFor();
  assert.equal(await r.locator("#missing-model").count(), 0);
  if (process.env.SHOT) await r.screenshot({ path: process.env.SHOT });
  await failedPhotos.getByRole("button", { name: /Daftar foto sudah lengkap/ }).click();
  await r.getByRole("button", { name: "Ya, sudah lengkap" }).click();
  await r.locator("#missing-model").waitFor();
  console.log("FAILED_IMPORT PASS; block persists across reload until re-import or explicit confirmation");
  // Real stock from the server; only the photo reference is synthetic.
  await r.route("**/api/photos/*", route => route.fulfill({ contentType: "image/png", body: png }));
  await r.route("**/api/products", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const list = await response.json();
    for (const model of list) for (const motif of model.motifs) motif.image_url = "/api/photos/" + String(motif.id).padStart(64, "0");
    await route.fulfill({ response, json: list });
  });
  const missingList = r.getByRole("list", { name: "Motif tidak muncul di WA" });
  const reviewModel = async () => {
    await r.locator("#missing-model").selectOption(String(evidence.id));
    await r.getByRole("button", { name: "Tinjau motif tidak muncul" }).click();
    await missingList.waitFor();
  };
  const markMissing = async () => {
    await r.getByRole("button", { name: "Konfirmasi motif habis" }).click();
    await r.getByRole("button", { name: "Ya, tandai habis" }).click();
    await r.getByRole("button", { name: "Urungkan koreksi Bukti Foto" }).waitFor();
  };
  const undoMissing = async () => {
    await r.getByRole("button", { name: "Urungkan koreksi Bukti Foto" }).click();
    await r.getByRole("button", { name: "Ya, kembalikan stok" }).click();
  };
  await reviewModel();
  assert.equal(await missingList.locator("li").count(), 2);
  assert.equal(await missingList.getByText(/Cocok/).count(), 0);
  await missingList.getByRole("img", { name: "Hilang C" }).last().scrollIntoViewIfNeeded();
  await r.waitForFunction(() => {
    const images = [...document.querySelectorAll('ul[aria-label="Motif tidak muncul di WA"] img')];
    return images.length === 2 && images.every((image) => image.naturalWidth > 0);
  });
  await missingList.getByText("Ukuran L").waitFor();
  await missingList.getByText("Keep 0").waitFor();
  await missingList.getByText("Keep 1 tetap").waitFor();
  await markMissing();
  assert.deepEqual(await stocks(), [5, 6, 1, 0], "one Keep piece stays");
  console.log("P2-1 PASS; matched motifs untouched, evidence photos locked");
  await r.reload(); // Undo survives a reload
  let undoKey;
  await r.route("**/stock/undo", async route => {
    undoKey = route.request().headers()["idempotency-key"];
    await route.fetch();
    await route.abort("failed");
  });
  await undoMissing();
  await r.getByRole("alert").filter({ hasText: /Pembatalan belum terkonfirmasi/ }).waitFor();
  await r.unroute("**/stock/undo");
  const undoRetry = r.waitForRequest(q => q.url().endsWith("/stock/undo"));
  await undoMissing();
  assert.equal((await undoRetry).headers()["idempotency-key"], undoKey);
  await r.getByText(/8 pcs ready dikembalikan/).waitFor();
  assert.deepEqual(await stocks(), [5, 6, 7, 2]);
  await reviewModel(); // undone model can be reviewed again
  await markMissing();
  const later = (await currentProduct(r, evidence.id)).motifs[2].variants[1];
  const laterStock = await r.request.post(`/api/products/${evidence.id}/stock`, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { reason: "barang_masuk", changes: [{ variant_id: later.id, quantity: 4 }] },
  });
  assert.equal(laterStock.status(), 200, await laterStock.text());
  await undoMissing();
  await r.getByRole("alert").filter({ hasText: /berubah/ }).first().waitFor();
  await r.getByRole("button", { name: "Urungkan koreksi Bukti Foto" }).waitFor({ state: "detached" });
  assert.deepEqual(await stocks(), [5, 6, 1, 4], "rejected undo must not restore any size");
  console.log("P2-4 PASS; undo replay-safe, all-or-nothing, rejected after later stock change");
  await remediation.close();

  // A restored database must not leave an unfinishable reconcile session.
  const restored = await context();
  const d = await pageOf(restored);
  await login(d);
  const restoreRes = await d.request.post("/api/products", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Pulih", price: 85000, initial_motif: { name: "Pulih A", variants: [{ size: "M", stock: 5 }] } },
  });
  assert.equal(restoreRes.status(), 201, await restoreRes.text());
  const restore = await restoreRes.json();
  assert.equal((await d.request.post(`/api/products/${restore.id}/motifs`, {
    headers: { "Idempotency-Key": crypto.randomUUID() }, data: [{ name: "Pulih B", variants: [{ size: "M", stock: 3 }] }],
  })).status(), 201);
  const restoreStocks = async () => (await currentProduct(d, restore.id)).motifs.map((m) => m.variants[0].stock);
  // Pretend the stored request was made against the database before a restore.
  const fromOldDatabase = () => d.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("gostock-reconcile", 2);
    open.onerror = reject;
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction(["sessions", "items"], "readwrite");
      const sessions = tx.objectStore("sessions"), items = tx.objectStore("items");
      sessions.get("current").onsuccess = (event) => {
        const row = event.target.result;
        if (row.missingPending) sessions.put({ ...row, missingPending: { ...row.missingPending, dbInstanceId: "database-lama" } }, "current");
      };
      items.getAll().onsuccess = (event) => {
        for (const row of event.target.result) if (row.pendingRequest) items.put({ ...row, pendingRequest: { ...row.pendingRequest, dbInstanceId: "database-lama" } });
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = reject;
    };
  }));
  let lost;
  const loseRequest = async () => {
    await d.route("**/api/products/*/stock", async route => {
      if (route.request().method() !== "POST") return route.continue();
      lost = { key: route.request().headers()["idempotency-key"], body: route.request().postData() };
      await route.abort("failed");
    });
  };
  const lateDelivery = async () => (await d.request.post(`/api/products/${restore.id}/stock`, {
    headers: { "Idempotency-Key": lost.key, "Content-Type": "application/json" }, data: lost.body,
  })).status();
  await startQueue(d, 1);
  await openMatch(d, restore, 1, "M");
  await d.getByRole("textbox", { name: "jumlah fisik M" }).fill("4");
  await loseRequest();
  await d.getByRole("button", { name: /Konfirmasi koreksi/ }).click();
  await d.getByRole("button", { name: "Coba lagi" }).waitFor();
  await d.unroute("**/api/products/*/stock");
  await fromOldDatabase();
  await d.reload();
  await d.getByRole("button", { name: /Buka foto 1.*Perlu retry/ }).click();
  await d.getByRole("button", { name: "Coba lagi" }).click();
  await d.getByRole("button", { name: "Kembali", exact: true }).click(); // declining keeps the request
  await d.getByRole("button", { name: "Coba lagi" }).click();
  await d.getByRole("button", { name: "Lepas & cek ulang" }).click();
  await d.getByRole("button", { name: "Muat ulang stok" }).click();
  await d.getByRole("button", { name: /Konfirmasi sudah dicek/ }).waitFor();
  assert.notEqual(await lateDelivery(), 200, "released request must stay dead");
  assert.deepEqual(await restoreStocks(), [5, 3]);
  await d.getByRole("button", { name: /Konfirmasi sudah dicek/ }).click();
  await d.locator("#missing-model").selectOption(String(restore.id));
  await d.getByRole("button", { name: "Tinjau motif tidak muncul" }).click();
  await loseRequest();
  await d.getByRole("button", { name: "Konfirmasi motif habis" }).click();
  await d.getByRole("button", { name: "Ya, tandai habis" }).click();
  await d.getByRole("button", { name: "Coba lagi koreksi model" }).waitFor();
  await d.unroute("**/api/products/*/stock");
  await fromOldDatabase();
  await d.reload();
  await d.getByRole("button", { name: "Coba lagi koreksi model" }).click();
  await d.getByRole("button", { name: "Lepas & tinjau ulang" }).click();
  await d.locator("#missing-model").waitFor();
  assert.notEqual(await lateDelivery(), 200, "released model correction must stay dead");
  assert.deepEqual(await restoreStocks(), [5, 3]);
  console.log("RESTORED_DB PASS; old requests released explicitly, stock untouched, session usable");
  await restored.close();

  // Perubahan stok tidak boleh menggeser urutan foto berikutnya.
  const whatsapp = await context();
  const w = await pageOf(whatsapp);
  await login(w);
  await w.addInitScript(() => {
    window.shared = [];
    Object.defineProperty(navigator, "share", { value: async data => window.shared.push(data.files?.map(f => f.name) ?? []) });
    Object.defineProperty(navigator, "canShare", { value: () => true });
  });
  let removeFirst = false;
  const catalog = () => [{ id: 100, name: "Audit WA", price: 85000, motifs: Array.from({ length: 13 }, (_, i) => ({
    id: i + 1, name: "Motif " + String(i + 1).padStart(2, "0"), image_url: "/api/photos/" + String(i + 1).padStart(64, "0"),
    variants: [{ id: i + 1, size: "M", price: 85000, stock: removeFirst && i === 0 ? 0 : 2, reserved: 0,
      available: removeFirst && i === 0 ? 0 : 2, uses_default_price: true }],
  })) }];
  await w.route("**/api/products", r => r.fulfill({ json: catalog() }));
  await w.route("**/api/photos/*", r => r.fulfill({ contentType: "image/png", body: png }));
  await w.goto("/#/bagikan");
  await w.getByRole("button", { name: /Pilih Semua Ready/ }).click();
  await w.getByRole("button", { name: /Siapkan Batch 1\/2/ }).click();
  await w.getByRole("button", { name: /Bagikan Batch 1\/2/ }).click();
  await w.getByText("10/13 foto dibuka di share sheet / ditandai manual").waitFor();
  removeFirst = true;
  await w.getByRole("button", { name: /Bagikan Berikutnya/ }).click();
  await w.getByRole("button", { name: /Bagikan Batch 2\/2/ }).click();
  await w.getByText("13/13 foto dibuka di share sheet / ditandai manual").waitFor();
  const sent = await w.evaluate(() => window.shared);
  assert.equal(sent[0].length, 10);
  assert.equal(sent[1].length, 3);
  assert.equal(sent[1].filter(name => sent[0].includes(name)).length, 0);
  console.log("GS-03 PASS; 10+3 photos, zero duplicates");

  // Progres tetap ada setelah pindah layar, memuat ulang, atau menutup panel berbagi.
  await w.getByText(/0 kamu tandai terkirim · 13 baru dibuka/).waitFor();
  await w.getByRole("button", { name: "Mulai baru" }).click();
  await w.getByRole("alertdialog").or(w.getByRole("dialog")).getByRole("button", { name: "Mulai baru" }).click();
  await w.getByRole("button", { name: "Pilih Semua Ready (12)" }).click();
  await w.getByRole("button", { name: /Siapkan Batch 1\/2/ }).click();
  await w.getByRole("button", { name: /Bagikan Batch 1\/2/ }).click();
  await w.getByText("10/12 foto dibuka di share sheet / ditandai manual").waitFor();
  await w.getByRole("textbox", { name: /Teks penutup/ }).fill("Teks buatan Mama");
  await w.evaluate(() => { window.location.hash = "/beranda"; });
  await w.getByRole("textbox", { name: /Teks penutup/ }).waitFor({ state: "detached" });
  await w.evaluate(() => { window.location.hash = "/bagikan"; });
  await w.getByText("10/12 foto dibuka di share sheet / ditandai manual").waitFor();
  await w.reload();
  await w.getByText("10/12 foto dibuka di share sheet / ditandai manual").waitFor();
  assert.equal(await w.getByRole("textbox", { name: /Teks penutup/ }).inputValue(), "Teks buatan Mama");

  // Repeating an opened batch needs an explicit confirmation.
  const picker = w.getByRole("group", { name: "Pilih batch aktif" });
  await picker.getByRole("button").first().click();
  await w.getByRole("button", { name: /Siapkan ulang Batch 1\/2/ }).click();
  await w.getByText("Ulangi batch ini?").waitFor();
  await w.getByText("Kembali", { exact: true }).click();
  await w.getByText("Ulangi batch ini?").waitFor({ state: "detached" });
  assert.equal(await w.getByRole("button", { name: /^Ulangi Batch/ }).count(), 0);

  // Opened is not sent until the user says so.
  await w.getByRole("button", { name: "Tandai Batch 1 sudah terkirim" }).click();
  await w.getByRole("button", { name: "Sudah terkirim", exact: true }).click();
  await w.getByText(/10 kamu tandai terkirim · 0 baru dibuka/).waitFor();

  // iOS may kill the page while WhatsApp is in front: the promise never settles.
  await w.close();
  const k = await pageOf(whatsapp);
  await k.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: () => new Promise(() => {}) });
    Object.defineProperty(navigator, "canShare", { value: () => true });
  });
  await k.route("**/api/products", q => q.fulfill({ json: catalog() }));
  await k.route("**/api/photos/*", q => q.fulfill({ contentType: "image/png", body: png }));
  await k.goto("/#/bagikan");
  await k.getByRole("button", { name: /Siapkan Batch 2\/2/ }).click();
  await k.getByRole("button", { name: /Bagikan Batch 2\/2/ }).click();
  await k.getByText("Membuka bagikan…").waitFor();
  await k.reload();
  await k.getByText("Pembagian 2 foto terakhir belum pasti").waitFor();
  assert.equal(await k.getByRole("button", { name: /Siapkan Batch 2\/2/ }).isEnabled(), false);
  await k.getByRole("button", { name: "Belum terkirim, siapkan lagi" }).click();
  assert.equal(await k.getByRole("button", { name: /Siapkan Batch 2\/2/ }).isEnabled(), true);

  // Deselecting opened photos keeps their model in the closing text.
  await k.getByRole("button", { name: "Batalkan semua motif Audit WA" }).click();
  await k.getByText("Teks penutup foto yang sudah dibuka").waitFor();
  assert.equal(await k.getByRole("textbox").last().inputValue(), "Teks buatan Mama");
  console.log("P2-6 and P3-4 PASS; progress, caption and uncertain share survive reload");
  await whatsapp.close();

  // iOS UA, actual browser history event. Not a physical iPhone gesture test.
  const ios = await context({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1" });
  const i = await pageOf(ios);
  await i.addInitScript(() => {
    window.transitions = 0;
    const original = document.startViewTransition?.bind(document);
    if (original) document.startViewTransition = (...args) => { window.transitions++; return original(...args); };
  });
  await login(i);
  await i.goto("/#/stok");
  await i.getByText(product.name, { exact: true }).click();
  await i.getByRole("list", { name: "Daftar motif" }).waitFor();
  await i.goBack();
  await i.getByRole("list", { name: "Daftar model" }).waitFor();
  assert.equal(await i.evaluate(() => window.transitions), 0);
  assert.equal(await i.locator(".app-list-enter").first().evaluate(el => getComputedStyle(el).animationName), "none");
  assert.equal(await i.locator("main").getAttribute("data-enter-from"), null);
  console.log("iOS simulated history: no app transition/list fade PASS");
  await ios.close();

  // Setoran yang tertutup kredit tidak boleh bertambah setelah ditinjau.
  const settlement = await context();
  const q = await pageOf(settlement);
  await login(q);
  const post = async (path, data, status) => {
    const response = await q.request.post(path, { headers: { "Idempotency-Key": crypto.randomUUID() }, data });
    assert.equal(response.status(), status, await response.text());
    return response.json();
  };
  const buyer = await post("/api/customers", { name: "Synthetic settlement" }, 201);
  const partner = await post("/api/synergy/stores", { name: "Toko Guard" }, 201);
  const deliverItem = async (price) => {
    const created = await post("/api/orders", { customer_id: buyer.id, owner: "Kyan", channel: "btc", payment_status: "paid",
      payment_method: "cash", confirmed_total: price, items: [],
      synergy_items: [{ store_id: partner.id, item_name: "Baju " + price, quantity: 1, share_price: price, deduction_per_pcs: 10000 }] }, 201);
    const detail = async () => (await q.request.get("/api/orders/" + created.id)).json();
    const itemId = (await detail()).synergy_items[0].id;
    await post(`/api/synergy/items/${itemId}/actions`, { action: "pickup" }, 200);
    await post(`/api/orders/${created.id}/actions`, { action: "complete", expected_revision: (await detail()).revision }, 200);
    return itemId;
  };
  const returnedItem = await deliverItem(200000);
  await post("/api/synergy/settlements", { store_id: partner.id, payments: [{ account_id: 1, amount: 190000 }] }, 201);
  await post(`/api/synergy/items/${returnedItem}/actions`, { action: "return_confirm", return_method: "credit", reason: "cacat",
    payments: [{ account_id: 1, amount: 200000, reference: "RET" }] }, 200);
  await deliverItem(50000);
  await q.goto("/#/sinergi");
  await q.getByText("Toko & rekap", { exact: true }).click();
  await q.getByRole("button", { name: "Lihat rekap" }).click();
  await q.getByText("Settlement tertutup kredit toko", { exact: false }).waitFor();
  await deliverItem(60000); // another admin, after the review
  await q.getByRole("button", { name: /Konfirmasi settlement/ }).click();
  await q.getByText(/Total setoran berubah dari Rp40000 menjadi Rp90000/).waitFor();
  const storePreview = async () => (await q.request.get(`/api/synergy/stores/${partner.id}/settlement-preview`)).json();
  assert.equal((await storePreview()).credit_balance, 190000, "rejected settlement must not use credit");
  await q.getByRole("button", { name: "Tinjau ulang rekap" }).click();
  await q.getByText("2 baris", { exact: true }).waitFor();
  await q.getByRole("button", { name: /Konfirmasi settlement/ }).click();
  await q.waitForFunction(() => !document.body.innerText.includes("Konfirmasi settlement"));
  assert.equal((await storePreview()).credit_balance, 100000);
  console.log("P2-3 PASS; changed total rejected, reviewed total settled");

  // Two devices editing the same Sinergi price: the second must not overwrite silently.
  await deliverItem(70000);
  const priceOrder = (await (await q.request.get("/api/orders?customer=" + buyer.id)).json()).orders.find((order) => order.subtotal === 70000).id;
  const priceItem = async () => (await (await q.request.get("/api/orders/" + priceOrder)).json()).synergy_items[0];
  await q.goto("/#/pesanan/" + priceOrder);
  const priceButton = q.getByRole("button", { name: /Harga & potongan/ });
  await priceButton.click();
  await q.getByLabel(/Potongan \/ pcs/).fill("20000");
  await post(`/api/synergy/items/${(await priceItem()).id}/actions`, { action: "set_deduction", deduction_per_pcs: 15000 }, 200);
  const latestOrder = q.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith("/api/orders/" + priceOrder));
  await q.getByRole("button", { name: "Simpan potongan" }).click();
  await latestOrder;
  await q.getByText(/Potongan sudah diubah menjadi Rp15000/).first().waitFor();
  assert.equal((await priceItem()).deduction_per_pcs, 15000);
  await priceButton.click();
  await priceButton.click();
  await q.waitForFunction(() => [...document.querySelectorAll("input")].some((input) => input.value === "15000"));
  await q.getByLabel(/Potongan \/ pcs/).fill("20000");
  await q.getByRole("button", { name: "Simpan potongan" }).click();
  await q.getByLabel(/Potongan \/ pcs/).waitFor({ state: "detached" });
  assert.equal((await priceItem()).deduction_per_pcs, 20000);
  console.log("SYNERGY_STALE PASS; stale device rejected, latest value reviewed then saved");

  // Restock from the order picker: the order draft survives, and a lost response adds stock once.
  const quickPage = await pageOf(settlement);
  const quickRes = await quickPage.request.post("/api/products", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Model Cepat", price: 50000, initial_motif: { name: "Ungu", variants: [{ size: "M", stock: 2 }, { size: "L", stock: 1 }] } },
  });
  assert.equal(quickRes.status(), 201, await quickRes.text());
  const quick = await quickRes.json();
  const addMotif = await quickPage.request.post(`/api/products/${quick.id}/motifs`, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: [{ name: "Hijau", variants: [{ size: "M", stock: 1 }] }],
  });
  assert.equal(addMotif.status(), 201, await addMotif.text());
  const variantNow = async (name, size) => (await currentProduct(quickPage, quick.id)).motifs.find((m) => m.name === name).variants.find((v) => v.size === size);
  const drain = async (name, size) => {
    const v = await variantNow(name, size);
    const res = await quickPage.request.post(`/api/products/${quick.id}/stock`, {
      headers: { "Idempotency-Key": crypto.randomUUID() },
      data: { reason: "koreksi", changes: [{ variant_id: v.id, quantity: 0, expected_physical: v.stock, expected_size: size }] },
    });
    assert.equal(res.status(), 200, await res.text());
  };
  await drain("Ungu", "L");
  await drain("Hijau", "M");
  await quickPage.goto("/#/pesanan/catat?model=" + quick.id);
  await quickPage.getByRole("button", { name: "Pilih ukuran Ungu" }).click();
  await quickPage.getByRole("textbox", { name: "Jumlah M" }).fill("2");
  await quickPage.getByRole("button", { name: "Tambah stok ukuran L" }).click();
  await quickPage.getByRole("textbox", { name: "stok fisik L" }).fill("3");
  if (process.env.SHOT_RESTOCK) { await quickPage.waitForTimeout(600); await quickPage.screenshot({ path: process.env.SHOT_RESTOCK }); }
  await quickPage.getByRole("button", { name: "Simpan perubahan" }).click();
  await quickPage.getByRole("textbox", { name: "Jumlah L" }).fill("1");
  assert.equal(await quickPage.getByRole("textbox", { name: "Jumlah M" }).inputValue(), "2", "size draft survives the restock");
  await quickPage.getByRole("button", { name: "Simpan pilihan ukuran" }).click();

  await quickPage.getByRole("textbox", { name: "Cari motif" }).or(quickPage.getByRole("searchbox", { name: "Cari motif" })).fill("hijau");
  await quickPage.getByRole("button", { name: "Tampilkan motif habis" }).click();
  if (process.env.SHOT_RESTOCK) await quickPage.screenshot({ path: process.env.SHOT_RESTOCK.replace(".png", "-grid.png") });
  await quickPage.getByRole("button", { name: "Tambah stok Hijau" }).click();
  await quickPage.getByRole("textbox", { name: "stok fisik M" }).fill("2");
  await quickPage.route("**/api/products/*/stock", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await quickPage.getByRole("button", { name: "Simpan perubahan" }).click();
  await quickPage.getByRole("button", { name: "Coba lagi" }).click();
  await quickPage.getByRole("textbox", { name: "Jumlah Hijau M" }).fill("1");
  assert.equal((await variantNow("Hijau", "M")).stock, 2, "retry must not add stock twice");
  await quickPage.waitForFunction(() => /4\s*pcs\s*dipilih/.test(document.body.innerText));

  // Another device changed the stock while the sheet was open: reject, reload, then save.
  await quickPage.getByRole("textbox", { name: "Jumlah Hijau M" }).fill("9");
  await quickPage.getByRole("alert").filter({ hasText: "maksimal 2 pcs" }).waitFor();
  await quickPage.getByRole("button", { name: "Tambah stok Hijau" }).click();
  await quickPage.getByRole("textbox", { name: "stok fisik M" }).fill("4");
  const hijau = await variantNow("Hijau", "M");
  assert.equal((await quickPage.request.post(`/api/products/${quick.id}/stock`, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { reason: "barang_masuk", changes: [{ variant_id: hijau.id, quantity: 1 }] },
  })).status(), 200);
  await quickPage.getByRole("button", { name: "Simpan perubahan" }).click();
  await quickPage.getByRole("button", { name: "Muat ulang stok" }).click();
  await quickPage.waitForFunction(() => document.querySelector('input[aria-label="stok fisik M"]')?.value === "3");
  await quickPage.getByRole("textbox", { name: "stok fisik M" }).fill("4");
  await quickPage.getByRole("button", { name: "Simpan perubahan" }).click();
  await quickPage.getByRole("textbox", { name: "stok fisik M" }).waitFor({ state: "detached" });
  assert.equal((await variantNow("Hijau", "M")).stock, 4);
  await quickPage.getByRole("button", { name: /^Lanjut/ }).click();
  await quickPage.getByRole("heading", { name: "Informasi pesanan" }).waitFor();
  const reviewText = await quickPage.locator("body").innerText();
  assert.match(reviewText, /Model Cepat · Ungu/);
  assert.match(reviewText, /Model Cepat · Hijau/);
  console.log("ORDER_RESTOCK PASS; draft kept, lost response adds once, stale stock rejected");
  await quickPage.close();

  // Mengetik di kolom angka yang sudah terisi harus mengganti angkanya. Dulu 5 menjadi 85 di WebKit.
  const touch = await context({ hasTouch: true });
  const typeOver = async (path, open, name, press) => {
    const tab = await pageOf(touch);
    await tab.goto(path);
    await tab.getByRole("button", { name: open }).first().click();
    const field = tab.getByRole("textbox", { name });
    await field.fill("5");
    await field.blur();
    await field[press]();
    await tab.keyboard.type("8");
    const value = await field.inputValue();
    await tab.close();
    return value;
  };
  const setup = await pageOf(touch);
  await login(setup);
  const ungu = (await currentProduct(setup, quick.id)).motifs.find((motif) => motif.name === "Ungu");
  for (const press of ["tap", "click"]) {
    const typed = {
      stok: await typeOver(`/#/stok/${quick.id}/motif/${ungu.id}`, "Tambah stok", "stok fisik M", press),
      motif: await typeOver(`/#/stok/${quick.id}`, "Tambah motif", "Stok fisik Motif 1 M", press),
      kas: await typeOver("/#/kas", "Catat Uang Masuk", "Nominal (Rp)", press),
    };
    assert.deepEqual(typed, { stok: "8", motif: "8", kas: "8" }, press);
  }
  console.log("NUMBER_FIELDS PASS; typing replaces the old number after a tap or click");
  await touch.close();

  // Kompensasi setelah serah terima tidak mengubah status lunas atau kewajiban setoran.
  await deliverItem(80000);
  const orderId = (await (await q.request.get("/api/orders?customer=" + buyer.id)).json()).orders.find((order) => order.subtotal === 80000).id;
  const orderNow = async () => (await q.request.get("/api/orders/" + orderId)).json();
  const dueBefore = (await storePreview()).total_due;
  await q.goto("/#/pesanan/" + orderId);
  const refund = async (amount, kind) => {
    await q.getByRole("button", { name: "Refund sebagian / penuh" }).click();
    await q.getByLabel("Penerima 1").selectOption("1");
    assert.equal(await q.getByRole("group", { name: "Jenis refund" }).count(), 0, "full refund needs no choice");
    await q.getByLabel("Nominal (Rp)").fill(String(amount));
    await q.getByLabel("Alasan refund").fill("Jahitan lepas");
    await q.getByText("Pilih jenis refund.").waitFor();
    assert.equal(await q.getByRole("button", { name: "Catat refund" }).isEnabled(), false);
    await q.getByRole("group", { name: "Jenis refund" }).getByRole("button", { name: kind }).click();
    if (process.env.SHOT_REFUND) await q.screenshot({ path: process.env.SHOT_REFUND });
    await q.getByRole("button", { name: "Catat refund" }).click();
    await q.getByRole("button", { name: "Catat refund" }).waitFor({ state: "detached" });
  };
  await refund(5000, /^Kompensasi/);
  await q.getByText("Kompensasi, tidak ditagih ulang").waitFor();
  assert.equal(await q.getByRole("button", { name: /Catat pembayaran/ }).count(), 0, "compensation must not be billed again");
  const compensated = await orderNow();
  assert.deepEqual([compensated.payment_status, compensated.outstanding_amount, compensated.compensation_amount], ["paid", 0, 5000]);
  assert.equal((await storePreview()).total_due, dueBefore, "store obligation unchanged");
  await refund(3000, /^Koreksi/);
  await q.getByRole("button", { name: /Catat pembayaran Rp\s?3\.000/ }).waitFor();
  assert.equal((await storePreview()).total_due, dueBefore - 70000, "correction still holds settlement");
  console.log("P2-2 PASS; compensation keeps bill and settlement, correction reopens only its amount");
  // Closed shop day: merged into the next report, reversible until locked.
  const wibDay = (offset) => new Date(Date.now() + 7 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
  const reportOf = async (date) => (await q.request.get("/api/daily-report?date=" + date)).json();
  const soldToday = await reportOf(wibDay(0));
  assert.ok(soldToday.cash.total_in > 0);
  await q.goto("/#/rekap");
  await q.getByRole("button", { name: "Toko libur, gabung ke rekap berikutnya" }).click();
  await q.getByRole("button", { name: "Batal", exact: true }).click(); // declining changes nothing
  assert.equal((await reportOf(wibDay(0))).closed_day, undefined);
  await q.getByRole("button", { name: "Toko libur, gabung ke rekap berikutnya" }).click();
  await q.getByRole("button", { name: "Ya, toko libur" }).click();
  await q.getByRole("button", { name: "Batalkan libur" }).waitFor();
  assert.equal(await q.getByRole("button", { name: "Kunci Rekap" }).isEnabled(), false);
  await q.reload();
  await q.getByRole("button", { name: "Batalkan libur" }).waitFor();
  if (process.env.SHOT_CLOSED) await q.screenshot({ path: process.env.SHOT_CLOSED });
  await q.getByRole("button", { name: "Tanggal berikutnya" }).click();
  await q.getByText(/^Termasuk hari libur: /).waitFor();
  assert.equal(await q.getByRole("button", { name: /Toko libur, gabung/ }).count(), 0, "future days cannot be closed");
  const mergedReport = await reportOf(wibDay(1));
  assert.deepEqual(mergedReport.merged_dates, [wibDay(0)]);
  assert.equal(mergedReport.cash.total_in, soldToday.cash.total_in);
  assert.match(mergedReport.message_text, /Termasuk hari libur/);
  await q.getByRole("button", { name: "Tanggal sebelumnya" }).click();
  await q.getByRole("button", { name: "Batalkan libur" }).click();
  await q.getByRole("button", { name: "Ya, batalkan libur" }).click();
  await q.getByRole("button", { name: "Toko libur, gabung ke rekap berikutnya" }).waitFor();
  assert.equal((await reportOf(wibDay(1))).merged_dates, undefined);
  console.log("CLOSED_DAY PASS; merged into next report, survives reload, reversible");
  await settlement.close();
  assert.deepEqual(errors, [], "Unexpected page errors");
  console.log("OPERATIONAL_INTEGRITY_E2E_PASS");
} finally { await browser.close(); }
