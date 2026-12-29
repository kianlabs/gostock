import assert from "node:assert/strict";
import process from "node:process";

const [engine, baseURL] = process.argv.slice(2);
const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await playwright[engine || "chromium"].launch();
const consoleErrors = [];
const pageErrors = [];
const serverErrors = [];

try {
  const context = await browser.newContext({ baseURL, serviceWorkers: "block", viewport: { width: 375, height: 812 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("ERR_FAILED")) consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("response", (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });

  const login = await page.request.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN || "123456" } });
  assert.equal(login.status(), 200);

  // 1. Beranda 1-tap Rekap Harian shortcut + back returns to Beranda
  await page.goto("/#/beranda", { waitUntil: "domcontentloaded" });
  const rekapShortcut = page.locator('main a[href="#/rekap"]');
  await rekapShortcut.waitFor();
  await rekapShortcut.click();
  await page.waitForURL(/#\/rekap/);
  await page.locator('a[aria-label="Kembali"]').click();
  await page.waitForURL(/#\/beranda/);

  // 2. CatalogSearch font-size >= 16px (no iOS Safari auto-zoom)
  await page.goto("/#/stok", { waitUntil: "domcontentloaded" });
  const searchInput = page.locator('input[name="catalog-search"]');
  await searchInput.waitFor();
  const fontSize = await searchInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(fontSize >= 16, `expected search font-size >= 16px, got ${fontSize}`);

  // 3. Create Model -> 1-step Undo via toast "Batalkan"
  await page.locator('a[aria-label="Tambah model"]').click();
  await page.fill('input[name="name"]', "Model Salah Input");
  await page.fill('input[name="price"]', "85000");
  await page.locator('button[type="submit"]:has-text("Simpan model")').click();

  const undoBtn = page.locator('[role="status"] button:has-text("Batalkan")');
  await undoBtn.waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  assert.equal(overflow, false, "horizontal overflow detected on 375px with Undo toast");

  await undoBtn.click();
  await page.locator('[role="status"]:has-text("Input model dibatalkan")').waitFor();
  await page.waitForURL(/#\/stok$/);
  await page.waitForSelector('h1:has-text("Stok")');
  assert.equal(await page.locator('main').locator('text="Model Salah Input"').count(), 0);

  // 4. Create Model -> Direct 1-tap Single Motif save with LOST RESPONSE after 201 commit:
  //    Verify inputs are locked during uncertain state & retry replays EXACT body+key (201, NOT 409!) -> then 1-step Undo Motif!
  await page.locator('a[aria-label="Tambah model"]').click();
  await page.fill('input[name="name"]', "Model Uji Undo");
  await page.fill('input[name="price"]', "90000");
  await page.locator('button[type="submit"]:has-text("Simpan model")').click();
  await page.waitForSelector('h1:has-text("Model Uji Undo")');

  await page.locator('button:has-text("Tambah motif")').first().click();
  await page.waitForSelector('h1:has-text("Tambah motif")');
  await page.locator('div[role="group"][aria-label="Ukuran"] button:has-text("M")').first().click();
  await page.fill('input[aria-label="Stok fisik Motif 1 M"]', "5");

  // Biarkan browser mengirim multipart asli. WebKit tidak selalu menyertakan
  // isi berkas saat Playwright meneruskan permintaan lewat APIRequestContext.
  await page.evaluate(() => {
    const send = window.fetch;
    window.motifAttempts = [];
    window.fetch = async (url, init) => {
      const response = await send(url, init);
      if (init?.method === "POST" && /\/motifs$/.test(response.url)) {
        window.motifAttempts.push({ key: new Headers(init.headers).get("Idempotency-Key"), status: response.status });
        if (window.motifAttempts.length === 1) throw new TypeError("Respons hilang");
        window.fetch = send;
      }
      return response;
    };
  });

  await page.locator('button:has-text("Simpan motif")').click();
  const retryCreateBtn = page.locator('button:has-text("Coba lagi")');
  await retryCreateBtn.waitFor();
  // Form inputs MUST be disabled/locked while uncertain!
  const qtyDisabled = await page.locator('input[aria-label="Stok fisik Motif 1 M"]').isDisabled();
  assert.equal(qtyDisabled, true, "single-motif form inputs MUST be locked during uncertain state");
  const [first] = await page.evaluate(() => window.motifAttempts);
  assert.equal(first.status, 201, "real server motif create should have committed 201");
  assert.ok(first.key);
  await retryCreateBtn.click();
  await page.locator('[role="status"]:has-text("Motif disimpan")').waitFor();
  const attempts = await page.evaluate(() => window.motifAttempts);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].key, first.key, "single-motif retry MUST reuse original Idempotency-Key");
  assert.equal(attempts[1].status, 201, "single-motif retry MUST replay 201 cleanly");

  await page.locator('[role="status"] button:has-text("Batalkan")').click();
  await page.locator('[role="status"]:has-text("Input motif dibatalkan")').waitFor();
  await page.waitForSelector('h2:has-text("Belum ada motif")');

  // 5. Add Motif (M: 5) -> Adjust Stock (5 -> 8) -> DURABLE UNDO RECOVERY TEST:
  //    Commit SUCCEEDS on server, but HTTP response is LOST -> toast dismissed -> navigate -> RELOAD -> retry replays cleanly without double-reversal!
  await page.locator('button:has-text("Tambah motif")').first().click();
  await page.locator('div[role="group"][aria-label="Ukuran"] button:has-text("M")').first().click();
  await page.fill('input[aria-label="Stok fisik Motif 1 M"]', "5");
  await page.locator('button:has-text("Simpan motif")').click();
  await page.waitForSelector('ul[aria-label="Daftar motif"] a');
  const closeToast = page.locator('button[aria-label="Tutup notifikasi"]');
  if (await closeToast.count()) await closeToast.click();

  await page.locator('ul[aria-label="Daftar motif"] a').first().click();
  await page.waitForSelector('h1:has-text("Detail motif")');
  await page.locator('button:has-text("Tambah stok")').click();
  const stockInput = page.locator('input[aria-label="stok fisik M"]');
  await stockInput.waitFor();
  await stockInput.click();
  await page.keyboard.type("8");
  assert.equal(await stockInput.inputValue(), "8", "onFocus select did not replace value cleanly");
  await page.locator('button:has-text("Simpan perubahan")').click();
  await page.locator('[role="status"]:has-text("Stok 1 ukuran diperbarui")').waitFor();

  // Intercept POST /stock/undo ONCE: forward real request to server so commit SUCCEEDS, then abort response to simulate lost response!
  let droppedOnce = false;
  let capturedUndoKey = null;
  await page.route("**/api/products/*/stock/undo", async (route) => {
    const req = route.request();
    capturedUndoKey = req.headers()["idempotency-key"];
    if (!droppedOnce) {
      droppedOnce = true;
      const realRes = await page.request.fetch(req);
      assert.equal(realRes.status(), 200, "real server undo commit should have succeeded");
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  await page.locator('[role="status"] button:has-text("Batalkan")').click();
  // Recovery banner MUST appear immediately
  await page.locator('section[aria-label="Pemulihan transaksi belum terkonfirmasi"] :text("Pembatalan input belum terkonfirmasi")').waitFor();

  // Even if user closes toast, navigates to Beranda, AND reloads the entire page -> recovery banner MUST survive!
  const dismissBtn = page.locator('button[aria-label="Tutup notifikasi"]');
  if (await dismissBtn.count()) await dismissBtn.click();
  await page.goto("/#/beranda", { waitUntil: "domcontentloaded" });
  await page.reload({ waitUntil: "domcontentloaded" });
  const retryUndoBtn = page.locator('section[aria-label="Pemulihan transaksi belum terkonfirmasi"] button:has-text("Ulangi pembatalan")');
  await retryUndoBtn.waitFor();

  // Capture key on retry to prove identical Idempotency-Key
  let retryKey = null;
  await page.unroute("**/api/products/*/stock/undo");
  await page.route("**/api/products/*/stock/undo", async (route) => {
    retryKey = route.request().headers()["idempotency-key"];
    await route.continue();
  });
  await retryUndoBtn.click();
  await page.locator('[role="status"]:has-text("Perubahan stok dibatalkan")').waitFor();
  assert.equal(retryKey, capturedUndoKey, "retry MUST reuse exact original Idempotency-Key");
  assert.equal(await retryUndoBtn.count(), 0, "recovery banner should clear after definitive replay");

  // Verify stock is EXACTLY 5 (NOT double-reversed to 2!) and all 3 movements preserved in history!
  await page.goto("/#/stok", { waitUntil: "domcontentloaded" });
  await page.locator('ul[aria-label="Daftar model"] a').first().click();
  await page.locator('ul[aria-label="Daftar motif"] a').first().click();
  await page.locator('text=/5\\s*pcs ready/').waitFor();
  await page.locator('button:has-text("Riwayat stok")').click();
  await page.waitForSelector('h1:has-text("Riwayat stok")');
  const rows = await page.locator('main ul li').count();
  assert.equal(rows, 3, `expected exact 3 preserved stock movements (stok_awal, barang_masuk, koreksi), got ${rows}`);

  // 6. Late "Hapus salah input" directly on Detail Motif (after toast is gone!) + Empty Model delete
  await page.locator('a[aria-label^="Kembali"]').first().click();
  await page.waitForSelector('h1:has-text("Detail motif")');
  await page.locator('button:has-text("Hapus salah input")').click();
  await page.locator('dialog button:has-text("Hapus permanen")').click();
  await page.waitForSelector('h2:has-text("Belum ada motif")');

  // Now delete the empty mistaken model directly from empty gallery card!
  await page.locator('button:has-text("Hapus model salah input")').click();
  await page.locator('dialog button:has-text("Hapus permanen")').click();
  await page.waitForURL(/#\/stok$/);
  await page.waitForSelector('h1:has-text("Stok")');
  assert.equal(await page.locator('main').locator('text="Model Uji Undo"').count(), 0);

  assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(serverErrors, [], `server 5xx: ${serverErrors.join("; ")}`);
  console.log("batch1+batch2 E2E (including lost-response undo recovery & late delete): PASS");
} finally {
  await browser.close();
}
