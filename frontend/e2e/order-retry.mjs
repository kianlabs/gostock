import assert from "node:assert/strict";
import process from "node:process";

const [engine, baseURL, model, customer] = process.argv.slice(2);
const playwright = await import(process.env.PLAYWRIGHT_MODULE);
const browser = await playwright[engine].launch();
try {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  const login = await page.request.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN } });
  assert.equal(login.status(), 200);
  const tomorrow = new Date(Date.now() + 31 * 3600000).toISOString().slice(0, 10);
  const beforeMidnight = Date.parse(tomorrow + "T16:59:50Z");
  const day = 24 * 3600000;
  await page.clock.setFixedTime(new Date(beforeMidnight));
  async function crossMidnight(at) {
    const previousDate = new Date(at).toISOString().slice(0, 10);
    await page.clock.setFixedTime(new Date(at + 20000));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByRole("alert").filter({ hasText: `Jadwal ${previousDate} sudah kedaluwarsa` }).waitFor();
  }
  const writes = [];
  await page.route("**/api/orders", async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.continue();
    const response = await route.fetch();
    writes.push({ url: req.url(), body: req.postData(), key: req.headers()["idempotency-key"], status: response.status() });
    // Hilangkan respons pertama hanya setelah server selesai menulis.
    if (writes.length === 1) return route.abort();
    await route.fulfill({ response });
  });
  await page.route("**/api/products", (route) => route.fulfill({ json: {} }), { times: 1 });
  await page.goto("/#/pesanan/catat?model=" + model + "&pelanggan=" + customer);
  const button = (name) => page.getByRole("button", { name });
  await button("Muat ulang").click();
  await button(/Tambah Jumlah/).click();
  await button("Lanjut").click();
  const hiddenDate = page.locator('input[type="date"]');
  await hiddenDate.waitFor({ state: "attached" });
  assert.equal(await hiddenDate.evaluate((input) => {
    input.focus();
    return document.activeElement === input;
  }), false);
  await page.getByText("Hari ini", { exact: true }).click();
  const save = button("Simpan pesanan");
  assert.ok(await save.isEnabled());
  await crossMidnight(beforeMidnight);
  assert.ok(await save.isDisabled());
  assert.equal(writes.length, 0);

  // Pilih ulang jadwal yang sah, lalu hilangkan respons sebelum pergantian hari berikutnya.
  await page.clock.setFixedTime(new Date(beforeMidnight + day));
  await page.getByText("Hari ini", { exact: true }).click();
  await save.click();
  await button("Coba lagi").waitFor();
  assert.equal(writes[0].status, 201);
  assert.ok(writes[0].key);
  await crossMidnight(beforeMidnight + day);
  assert.ok(await button("Coba lagi").isEnabled());
  await button("Coba lagi").click();
  await page.waitForURL(/#\/pesanan\/\d+/);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);

  const edits = [];
  const detailURL = page.url();
  await page.route("**/api/orders/*/actions", async (route) => {
    const req = route.request();
    const response = await route.fetch();
    edits.push({ url: req.url(), body: req.postData(), key: req.headers()["idempotency-key"], status: response.status() });
    // Server sudah menyimpan perubahan, tetapi respons pertama menunjuk pesanan lain.
    if (edits.length === 1) {
      const receipt = await response.json();
      return route.fulfill({ response, json: { id: receipt.id + 1 } });
    }
    await route.fulfill({ response });
  });
  await button("Edit info").click();
  const notes = page.getByLabel("Catatan pesanan (opsional)");
  await notes.fill("Catatan uji");
  await button("Simpan info").click();
  await button("Coba lagi").waitFor();
  assert.equal(page.url(), detailURL);
  assert.equal(await notes.inputValue(), "Catatan uji");
  assert.ok(edits[0].key);
  assert.equal(edits[0].status, 200);
  await button("Coba lagi").click();
  await notes.waitFor({ state: "detached" });
  assert.equal(edits.length, 2);
  assert.deepEqual(edits[1], edits[0]);

  await page.locator('header a[href="#/pesanan"]').click();
  const group = page.locator("button[aria-expanded=false]").filter({ hasText: "1 pesanan" }).first();
  await group.waitFor();
  const orderLink = page.locator('.app-collapse[aria-hidden="true"] a[href^="#/pesanan/"]');
  assert.equal(await orderLink.evaluate((link) => {
    link.focus();
    return document.activeElement === link;
  }), false);
  await group.click();
  const storeGroup = page.locator("button[aria-expanded=false]").filter({ hasText: "Stok sendiri" });
  await storeGroup.waitFor();
  await storeGroup.click();
  await page.getByRole("link", { name: /Pelanggan Uji/ }).focus();
  assert.ok(await page.evaluate(() => document.activeElement.matches('a[href^="#/pesanan/"]')));
} finally {
  await browser.close();
}
