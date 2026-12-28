// Run on a fresh synthetic database with FIXTURE_PIN, as in operational-integrity.mjs.
import assert from "node:assert/strict";
import process from "node:process";

const [engine, baseURL] = process.argv.slice(2);
assert.match(baseURL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await playwright[engine].launch();
try {
  const ctx = await browser.newContext({ baseURL, serviceWorkers: "block", viewport: { width: 375, height: 812 } });
  const api = ctx.request;
  const errors = [];
  ctx.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  ctx.setDefaultTimeout(15000);
  assert.equal((await api.post("/api/auth/login", { data: { pin: process.env.FIXTURE_PIN } })).status(), 200);
  async function post(path, data, status = 201) {
    const result = await api.post("/api/" + path, { data, headers: { "Idempotency-Key": crypto.randomUUID() } });
    assert.equal(result.status(), status, path);
    return result.json();
  }

  const cash = await ctx.newPage();
  const button = (name) => cash.getByRole("button", { name, exact: true });
  await cash.goto("/#/kas");
  await button("Catat Uang Masuk").click();
  await cash.getByRole("radio", { name: "BRI" }).check();
  await button("Tutup").click();
  await button("Lanjut mengedit").click();
  await cash.getByRole("radio", { name: "Kas tunai" }).check();
  await button("Tutup").click();
  await cash.getByLabel("Nominal (Rp)").waitFor({ state: "hidden" });
  await button("Catat Uang Masuk").click();
  const field = cash.getByLabel("Nominal (Rp)");
  await field.pressSequentially("1250000");
  assert.equal(await field.inputValue(), "1.250.000");
  await field.fill("50,000.00");
  assert.ok(await button("Simpan uang masuk").isDisabled());
  await field.fill("Rp50.000,00 ");
  assert.equal(await field.inputValue(), "50.000");
  const saved = cash.waitForResponse((r) => r.url().endsWith("/api/finance/manual"));
  await cash.getByRole("button", { name: /^Simpan uang masuk/ }).click();
  assert.equal((await saved).status(), 201);
  assert.equal((await (await api.get("/api/finance?period=all")).json()).total_in, 50000);
  await cash.close();
  console.log("CASH_INPUT PASS");

  // Force a page boundary and correct the newest entry between two real SQLite reads.
  const latest = await post("finance/manual", { category: "mama_order_payment", account_id: 1,
    amount: 1000, occurred_at: Math.floor(Date.now() / 1000), note: "uji-koreksi" });
  const history = await ctx.newPage();
  let corrected = false;
  await history.route("**/api/finance?*", async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "1");
    const response = await route.fetch({ url: url.href });
    if (!corrected && !url.searchParams.has("cursor")) {
      corrected = true;
      await post("finance/entries/" + latest.id + "/correction", { reason: "uji" });
    }
    await route.fulfill({ response });
  });
  await history.goto("/#/kas");
  await history.locator('ul[aria-label="Riwayat kas"] ul li').nth(2).waitFor();
  await history.getByRole("button", { name: /Sudah dikoreksi.*uji-koreksi/ }).click();
  assert.equal(await history.getByText("Koreksi catatan ini").count(), 0);
  await history.close();
  console.log("CASH_PAGES PASS");

  const model = await post("products", { name: "Uji", price: 85000,
    initial_motif: { name: "Polos", variants: [{ size: "M", stock: 10 }] } });
  const customer = await post("customers", { name: "Uji" });
  const order = await post("orders", { customer_id: customer.id, owner: "Kyan", channel: "btc",
    payment_status: "unpaid", payment_method: "cash", confirmed_total: 85000,
    items: [{ variant_id: model.motifs[0].variants[0].id, quantity: 1, expected_size: "M" }] });
  const list = await ctx.newPage();
  let reads = 0;
  await list.route("**/api/orders?*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const item = data.orders[0];
    item.fulfillment_at = item.keep_until + 300;
    const before = ++reads === 1;
    data.server_now = item.keep_until - (before ? 1 : 0);
    data.refresh_at = before ? item.keep_until : 0;
    data.groups[0].key = before ? "date:" + new Date((item.fulfillment_at + 25200) * 1000).toISOString().slice(0, 10) : "overdue";
    await route.fulfill({ response, json: data });
  });
  await list.goto("/#/pesanan");
  await list.getByRole("button", { name: /Lewat jadwal/ }).waitFor();
  assert.equal(reads, 2);
  await list.close();
  console.log("KEEP_REFRESH PASS");

  const path = "/api/orders/" + order.id;
  const detail = await ctx.newPage();
  const open = detail.getByRole("button", { name: "Kirim totalan ke pelanggan" });
  const preview = detail.getByLabel("Pratinjau totalan");
  const links = detail.locator('a[href^="https://wa.me/"]');
  await detail.route("**" + path, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.items = Array.from({ length: 50 }, (_, i) => ({ ...data.items[0], id: i + 1,
      model_name: "Item " + i + " " + "A".repeat(60) }));
    data.quantity = 50;
    data.subtotal = data.total_amount = data.outstanding_amount = 50 * 85000;
    await route.fulfill({ response, json: data });
  }, { times: 1 });
  await detail.goto("/#/pesanan/" + order.id);
  await open.click();
  await preview.waitFor();
  assert.equal(await links.count(), 0);
  assert.ok(await detail.getByText("Salin teks", { exact: true }).isVisible());
  await detail.reload();
  await open.click();
  await links.waitFor();
  // Make the 10-second query stale without waiting in real time.
  let instant = Date.now();
  async function refresh() {
    instant += 30000;
    await detail.clock.setFixedTime(new Date(instant));
    await detail.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await preview.waitFor({ state: "hidden" });
    assert.equal(await links.count(), 0);
    assert.equal(await detail.getByText("Salin teks").count(), 0);
  }
  await detail.route("**" + path, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, revision: data.revision + 1 } });
  }, { times: 1 });
  await refresh();
  await open.click();
  await links.waitFor();
  await detail.route("**" + path, (route) => route.fulfill({ status: 503, json: {} }));
  await refresh();
  assert.ok(await open.isDisabled());
  await detail.unroute("**" + path);
  await detail.reload();
  await open.click();
  await links.waitFor();
  const current = await (await api.get(path)).json();
  await post("orders/" + order.id + "/actions",
    { action: "cancel", expected_revision: current.revision, confirmed_total: 85000 }, 200);
  await refresh();
  assert.equal(await open.count(), 0);
  for (const width of [375, 1280]) {
    await detail.setViewportSize({ width, height: 840 });
    assert.equal(await detail.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  assert.deepEqual(errors, []);
  console.log("ORDER_TOTAL PASS");
} finally {
  await browser.close();
}
