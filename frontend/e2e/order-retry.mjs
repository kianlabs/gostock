import assert from "node:assert/strict";
import process from "node:process";

const [engine, baseURL, model, customer] = process.argv.slice(2);
const playwright = await import(process.env.PLAYWRIGHT_MODULE);
const browser = await playwright[engine].launch();
try {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const login = await page.request.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN } });
  assert.equal(login.status(), 200);
  const tomorrow = new Date(Date.now() + 31 * 3600000).toISOString().slice(0, 10);
  await page.clock.setFixedTime(new Date(tomorrow + "T16:59:50Z"));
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
  await button("Simpan pesanan").click();
  await button("Coba lagi").waitFor();
  assert.equal(writes[0].status, 201);
  assert.ok(writes[0].key);
  await page.clock.setFixedTime(new Date(tomorrow + "T17:00:10Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button("Coba lagi").click();
  await page.waitForURL(/#\/pesanan\/\d+/);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);

  await page.locator('header a[href="#/pesanan"]').click();
  const group = page.locator("button[aria-expanded=true]").filter({ hasText: "1 pesanan" });
  await group.click();
  const orderLink = page.locator('.app-collapse[aria-hidden="true"] a[href^="#/pesanan/"]');
  assert.equal(await orderLink.evaluate((link) => {
    link.focus();
    return document.activeElement === link;
  }), false);
  await page.locator("button[aria-expanded=false]").filter({ hasText: "1 pesanan" }).click();
  await page.getByRole("link", { name: /Pelanggan Uji/ }).focus();
  assert.ok(await page.evaluate(() => document.activeElement.matches('a[href^="#/pesanan/"]')));
} finally {
  await browser.close();
}
