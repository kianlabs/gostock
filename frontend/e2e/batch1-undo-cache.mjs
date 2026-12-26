import assert from "node:assert/strict";
import process from "node:process";

const [engine, baseURL] = process.argv.slice(2);
const playwright = await import(process.env.PLAYWRIGHT_MODULE || "/home/kyan/Projects/rahardjo-finance/node_modules/playwright/index.mjs");
const browser = await playwright[engine || "chromium"].launch();
const consoleErrors = [];
const pageErrors = [];
const serverErrors = [];

try {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("response", (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });

  const login = await page.request.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN || "123456" } });
  assert.equal(login.status(), 200);

  // 1. CatalogSearch font-size >= 16px (no iOS Safari auto-zoom) & zero overflow on 375px
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#/stok", { waitUntil: "domcontentloaded" });
  const searchInput = page.locator('input[name="catalog-search"]');
  await searchInput.waitFor();
  const fontSize = await searchInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(fontSize >= 16, `expected search font-size >= 16px, got ${fontSize}`);

  // 2. Create Model -> 1-step Undo via toast "Batalkan"
  await page.locator('a[aria-label="Tambah model"]').click();
  await page.waitForSelector('input[name="name"]');
  await page.fill('input[name="name"]', "Model Salah Input");
  await page.fill('input[name="price"]', "85000");
  await page.locator('button[type="submit"]:has-text("Simpan model")').click();

  const undoBtn = page.locator('[role="status"] button:has-text("Batalkan")');
  await undoBtn.waitFor();
  // Check zero horizontal overflow on 375px while Undo toast is visible
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  assert.equal(overflow, false, "horizontal overflow detected on 375px with Undo toast");

  await undoBtn.click();
  await page.locator('[role="status"]:has-text("Input model dibatalkan")').waitFor();
  await page.waitForURL(/#\/stok$/);
  await page.waitForSelector('h1:has-text("Stok")');
  const stillThere = await page.locator('main').locator('text="Model Salah Input"').count();
  assert.equal(stillThere, 0, "undone model still visible in catalog");

  // 3. Create Model + Motif -> 1-step Undo Motif via toast "Batalkan"
  await page.locator('a[aria-label="Tambah model"]').click();
  await page.fill('input[name="name"]', "Model Uji Undo");
  await page.fill('input[name="price"]', "90000");
  await page.locator('button[type="submit"]:has-text("Simpan model")').click();
  await page.waitForSelector('h1:has-text("Model Uji Undo")');

  await page.locator('button:has-text("Tambah motif")').first().click();
  await page.waitForSelector('h1:has-text("Tambah motif")');
  await page.locator('div[role="group"][aria-label="Ukuran"] button:has-text("M")').first().click();
  await page.fill('input[aria-label="Stok fisik Motif 1 M"]', "5");
  await page.locator('button:has-text("Simpan motif")').click();
  await page.locator('button:has-text("Konfirmasi simpan")').click();

  await page.locator('[role="status"]:has-text("Motif disimpan")').waitFor();
  await page.locator('[role="status"] button:has-text("Batalkan")').click();
  await page.locator('[role="status"]:has-text("Input motif dibatalkan")').waitFor();
  await page.waitForSelector('h2:has-text("Belum ada motif")');

  // 4. Add Motif again (M: 5) -> Adjust Stock (+3 => 8) -> 1-step Undo Stock (back to 5, history preserved!)
  await page.locator('button:has-text("Tambah motif")').first().click();
  await page.locator('div[role="group"][aria-label="Ukuran"] button:has-text("M")').first().click();
  await page.fill('input[aria-label="Stok fisik Motif 1 M"]', "5");
  await page.locator('button:has-text("Simpan motif")').click();
  await page.locator('button:has-text("Konfirmasi simpan")').click();
  await page.waitForSelector('ul[aria-label="Daftar motif"] a');
  // Dismiss create toast so we test stock undo cleanly
  const closeToast = page.locator('button[aria-label="Tutup notifikasi"]');
  if (await closeToast.count()) await closeToast.click();

  await page.locator('ul[aria-label="Daftar motif"] a').first().click();
  await page.waitForSelector('h1:has-text("Detail motif")');
  await page.locator('button:has-text("Tambah stok")').click();
  const stockInput = page.locator('input[aria-label="stok fisik M"]');
  await stockInput.waitFor();
  // Verify onFocus selects text so typing "8" replaces "5" cleanly
  await stockInput.click();
  await page.keyboard.type("8");
  assert.equal(await stockInput.inputValue(), "8", "onFocus select did not replace value cleanly");
  await page.locator('button:has-text("Simpan perubahan")').click();

  await page.locator('[role="status"]:has-text("Stok 1 ukuran diperbarui")').waitFor();
  await page.locator('[role="status"] button:has-text("Batalkan")').click();
  await page.locator('[role="status"]:has-text("Perubahan stok dibatalkan")').waitFor();

  // Verify stock returned to 5 pcs ready AND history preserved all 3 movements (stok_awal, barang_masuk, koreksi)
  await page.locator('text=/5\\s*pcs ready/').waitFor();
  await page.locator('button:has-text("Riwayat stok")').click();
  await page.waitForSelector('h1:has-text("Riwayat stok")');
  const rows = await page.locator('main ul li').count();
  assert.ok(rows >= 3, `expected >= 3 preserved stock movements in history, got ${rows}`);

  assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(serverErrors, [], `server 5xx: ${serverErrors.join("; ")}`);
  console.log("batch1-undo-cache E2E: PASS");
} finally {
  await browser.close();
}
