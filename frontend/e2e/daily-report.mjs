import assert from "node:assert/strict";
import path from "node:path";
import process from "node:process";

const [engine, baseURL, reportDate] = process.argv.slice(2);
const screenshotDir = process.env.REPORT_SCREENSHOT_DIR || "";
const playwright = await import(process.env.PLAYWRIGHT_MODULE);
const browser = await playwright[engine].launch();
const consoleErrors = [];
const pageErrors = [];
const serverErrors = [];
let page;

try {
  const context = await browser.newContext({ baseURL, serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("response", (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });

  // Intercept window.open agar TIDAK pernah membuka WhatsApp sungguhan selama QA.
  await page.addInitScript(() => {
    window.__openedUrls = [];
    window.open = (url) => {
      window.__openedUrls.push(String(url));
      return null;
    };
  });

  // Login PIN
  const login = await page.request.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN } });
  assert.equal(login.status(), 200);

  // Buka Menu -> Rekap Harian
  await page.goto("/#/menu", { waitUntil: "domcontentloaded" });
  const rekapLink = page.locator('a[href="#/rekap"]');
  await rekapLink.waitFor();
  await rekapLink.click();
  await page.waitForURL(/#\/rekap/);

  // Pilih tanggal fixture
  const dateInput = page.getByLabel("Tanggal laporan (WIB)");
  await dateInput.waitFor();
  await dateInput.fill(reportDate);
  await page.getByText("RABU, 23 DESEMBER 2026", { exact: true }).waitFor();

  // Cocokkan kedua arah kas dengan fixture TestDailyReportBrowser, termasuk urutan.
  const cash = page.getByLabel("Rincian kas harian", { exact: true });
  await cash.waitFor();
  assert.deepEqual(await cash.locator("li").evaluateAll((rows) =>
    rows.map((row) => Array.from(row.children, (cell) => cell.textContent))
  ), [
    ["Tunai", "Rp500.000"],
    ["BRI", "Rp1.200.000"],
    ["Mandiri", "Rp350.000"],
    ["Setoran Dinan", "Rp795.000"],
    ["Setoran Javaz", "Rp620.000"],
    ["Gaji", "Rp100.000"],
    ["Plastik OPP", "Rp25.000"],
  ]);
  for (const [label, amount] of [
    ["Total masuk", "Rp2.050.000"],
    ["Total keluar", "Rp1.540.000"],
    ["Selisih kas tercatat", "Rp510.000"],
  ]) {
    const row = cash.locator(":scope > div").filter({ hasText: label });
    assert.ok((await row.textContent()).includes(amount), label);
  }

  // Pastikan floating bottom nav ada di mobile
  const nav = page.locator("nav.app-bottom-nav");
  assert.ok(await nav.isVisible(), "Floating bottom navigation harus tetap tampil");

  // Verifikasi zero horizontal overflow pada 375, 390, 430, dan 1280px desktop
  for (const width of [375, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: width >= 1024 ? 820 : 844 });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.clientWidth,
      `Horizontal overflow pada ${width}px (${engine}): scroll=${overflow.scrollWidth} client=${overflow.clientWidth}`,
    );
  }
  if (screenshotDir && engine === "chromium") {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.screenshot({ path: path.join(screenshotDir, "daily-report-desktop.png"), fullPage: true });
  }

  // Kembali ke mobile 390px untuk alur interaktif & screenshot dark/light
  await page.setViewportSize({ width: 390, height: 844 });
  if (screenshotDir && engine === "chromium") {
    await page.screenshot({ path: path.join(screenshotDir, "daily-report-dark.png"), fullPage: true });
  }

  // Verifikasi disclosure toko default collapsed, lalu buka DINAN
  await page.getByRole("button", { name: /Detail Toko Sinergi/ }).click();
  const dinanBtn = page.locator("button[aria-expanded]").filter({ hasText: /Dinan/i }).first();
  await dinanBtn.waitFor();
  assert.equal(await dinanBtn.getAttribute("aria-expanded"), "false", "Disclosure toko harus default collapsed");
  await dinanBtn.click();
  assert.equal(await dinanBtn.getAttribute("aria-expanded"), "true");
  await page.getByText("cp v jumbo").first().waitFor();
  await page.getByText("aisyah dress").first().waitFor();

  // Screenshot disclosure + kas harian
  if (screenshotDir && engine === "chromium") {
    await dinanBtn.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotDir, "daily-report-disclosure-cash.png"), fullPage: false });
  }

  // Uji toggle Sertakan Rekap Kas
  await page.getByRole("button", { name: /Pratinjau Pesan WhatsApp/ }).click();
  const preview = page.locator("pre");
  const withCashText = await preview.textContent();
  assert.ok(withCashText?.includes("*REKAP KAS HARIAN*"));
  const cashToggle = page.getByLabel("Sertakan Rekap Kas");
  await cashToggle.uncheck();
  await page.waitForFunction(() => !document.querySelector("pre")?.textContent?.includes("REKAP KAS HARIAN"));
  await cashToggle.check();
  await page.waitForFunction(() => document.querySelector("pre")?.textContent?.includes("REKAP KAS HARIAN"));

  // Uji pengaturan nomor WhatsApp Mamah: tolak nomor tidak valid, lalu simpan valid
  await page.getByRole("button", { name: /Pengaturan Nomor WA Mamah/ }).click();
  const phoneInput = page.locator("#wa-mamah-phone");
  await phoneInput.waitFor();
  await phoneInput.fill("02112345");
  await page.getByRole("button", { name: "Simpan nomor" }).click();
  await page.getByRole("alert").filter({ hasText: /tidak valid/i }).waitFor();

  await phoneInput.fill("0812-3456-7890");
  await page.getByRole("button", { name: "Simpan nomor" }).click();
  await page.getByText("+62 8123-4567-890").first().waitFor();

  // Sebelum dikunci, tombol Kirim & Salin harus disabled
  assert.ok(await page.getByRole("button", { name: "Kirim ke WA Mamah" }).isDisabled());
  assert.ok(await page.getByRole("button", { name: "Salin Rekap" }).isDisabled());

  // Kunci Rekap lewat dialog konfirmasi in-app
  await page.getByRole("button", { name: "Kunci Rekap" }).click();
  await page.getByRole("button", { name: "Ya, Kunci Rekap" }).click();
  await page.getByText("Terkunci").first().waitFor();
  assert.ok(await cashToggle.isDisabled(), "Toggle kas harus terkunci setelah finalisasi");

  // Ambil pratinjau terkunci, klik Kirim ke WA Mamah (mock window.open), cek encoding 100% identik
  const lockedPreview = (await preview.textContent()) ?? "";
  assert.ok(lockedPreview.includes("*RABU, 23 DESEMBER 2026*"));
  assert.ok(lockedPreview.includes("Kewajiban setoran: 1.415.000"));
  assert.ok(lockedPreview.includes("Rekap oleh gostock."));

  if (screenshotDir && engine === "chromium") {
    const waSection = page.locator('section[aria-label="Pengaturan nomor WhatsApp Mamah"]');
    await waSection.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotDir, "daily-report-wa-preview.png"), fullPage: false });
  }

  await page.getByRole("button", { name: "Kirim ke WA Mamah" }).click();
  await page.getByText(/menekan Send di WhatsApp/i).waitFor();
  const opened = await page.evaluate(() => window.__openedUrls);
  assert.equal(opened.length, 1);
  assert.ok(opened[0].startsWith("https://wa.me/6281234567890?text="));
  const decoded = decodeURIComponent(opened[0].slice("https://wa.me/6281234567890?text=".length));
  assert.equal(decoded, lockedPreview, "Teks yang dikirim ke wa.me wajib identik 100% dengan pratinjau");

  // Uji Salin Rekap (clipboard/fallback tidak error)
  await page.getByRole("button", { name: "Salin Rekap" }).click();

  // Screenshot Light Mode
  if (screenshotDir && engine === "chromium") {
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      localStorage.setItem("gostock-theme", "light");
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(screenshotDir, "daily-report-light.png"), fullPage: true });
  }

  // Tombol kembali menuju Menu
  await page.locator('header a[aria-label="Kembali"]').click();
  await page.waitForURL(/#\/menu/);

  assert.deepEqual(consoleErrors, [], `Console errors (${engine}): ${consoleErrors.join("; ")}`);
  assert.deepEqual(pageErrors, [], `Page errors (${engine}): ${pageErrors.join("; ")}`);
  assert.deepEqual(serverErrors, [], `HTTP 5xx (${engine}): ${serverErrors.join("; ")}`);
} catch (err) {
  const info = await page.evaluate(() => ({
    url: location.href,
    text: document.body?.innerText?.slice(0, 600),
  })).catch(() => ({}));
  console.error("E2E FAILURE INFO:", JSON.stringify({ engine, info, consoleErrors, pageErrors, serverErrors }, null, 2));
  throw err;
} finally {
  await browser.close();
}
