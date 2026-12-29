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
  const saveCash = cash.getByRole("button", { name: /^Simpan uang masuk/ });
  const writes = [];
  cash.on("request", (request) => {
    if (request.url().endsWith("/api/finance/manual") && request.method() === "POST") writes.push(request);
  });
  for (const invalid of ["-50000", ".50", ",50"]) {
    await field.pressSequentially(invalid);
    assert.ok(await saveCash.isDisabled(), invalid);
    await field.press("Enter");
    await field.press("Backspace");
    assert.equal(await field.inputValue(), "");
  }
  assert.equal(writes.length, 0);
  await field.pressSequentially("50000.50");
  assert.equal(await field.inputValue(), "50.000");
  assert.ok(await saveCash.isDisabled());
  await field.press("Backspace");
  assert.equal(await field.inputValue(), "50.000");
  assert.ok(await saveCash.isEnabled());
  await field.press(",");
  await field.press("Backspace");
  assert.equal(await field.inputValue(), "50.000");
  await field.fill("");
  await field.pressSequentially("1.250.00");
  assert.ok(await saveCash.isDisabled());
  await field.press("0");
  assert.equal(await field.inputValue(), "1.250.000");
  assert.ok(await saveCash.isEnabled());
  await field.fill("");
  await field.pressSequentially("1250000");
  assert.equal(await field.inputValue(), "1.250.000");
  await field.fill("5000");
  await cash.keyboard.insertText("000");
  assert.equal(await field.inputValue(), "5.000.000");
  await field.fill("50000");
  await field.pressSequentially(",50");
  assert.equal(await field.inputValue(), "50.000");
  assert.ok(await saveCash.isDisabled());
  await button("Pakai nominal sebelumnya").click();
  assert.ok(await field.evaluate((el) => document.activeElement === el));
  assert.ok(await saveCash.isEnabled());
  await field.fill("50,000.00");
  assert.equal(await field.inputValue(), "50.000");
  assert.ok(await button("Simpan uang masuk").isDisabled());
  // WebKit strips the trailing newline from the input but keeps it in the paste event.
  await cash.evaluate(() => {
    const source = document.createElement("textarea");
    source.id = "clipboard-source";
    source.value = "60000\n";
    document.querySelector("form").append(source);
    source.select();
  });
  await cash.keyboard.press("Control+c");
  await cash.locator("#clipboard-source").evaluate((el) => el.remove());
  await field.focus();
  await field.press("Control+a");
  await field.press("Control+v");
  assert.equal(await field.inputValue(), "60.000");
  assert.ok(await saveCash.isEnabled());
  await field.fill("Rp50.000,00 ");
  assert.equal(await field.inputValue(), "50.000");
  if (engine === "chromium") {
    // Use a real browser composition range, not a sequence of unrelated key presses.
    const session = await ctx.newCDPSession(cash);
    await field.fill("");
    for (const text of ["5", "50", "500", "5000", "50000"]) {
      await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      assert.equal(await field.inputValue(), text);
      assert.ok(await saveCash.isDisabled());
    }
    await session.send("Input.insertText", { text: "50000" });
    assert.equal(await field.inputValue(), "50.000");
    assert.ok(await saveCash.isEnabled());
    await session.detach();
  }
  const saved = cash.waitForResponse((r) => r.url().endsWith("/api/finance/manual"));
  await saveCash.click();
  const receipt = await saved;
  assert.equal(receipt.status(), 201);
  assert.equal(writes.length, 1);
  assert.equal(receipt.request().postDataJSON().amount, 50000);
  assert.equal((await (await api.get("/api/finance?period=all")).json()).total_in, 50000);
  // A 201 can arrive before the pending mutation is removed from browser storage.
  await field.waitFor({ state: "hidden" });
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

  // A second write during automatic recovery must not take down the whole screen.
  const busy = await ctx.newPage();
  let readsOfFirstPage = 0;
  await busy.route("**/api/finance?*", async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "2");
    const response = await route.fetch({ url: url.href });
    if (!url.searchParams.has("cursor") && ++readsOfFirstPage <= 2) {
      await post("finance/manual", { category: "mama_order_payment", account_id: 1,
        amount: 1000, occurred_at: Math.floor(Date.now() / 1000), note: "bersamaan" });
    }
    await route.fulfill({ response });
  });
  const secondCursorPage = busy.waitForResponse((response) => {
    const url = new URL(response.url());
    return readsOfFirstPage === 2 && url.pathname === "/api/finance" && url.searchParams.has("cursor");
  });
  await busy.goto("/#/kas");
  await secondCursorPage;
  await busy.getByText(/Catatan kas berubah/).waitFor();
  assert.equal(await busy.getByText(/Menampilkan data terakhir/).count(), 0);
  assert.equal(readsOfFirstPage, 2);
  assert.ok(await busy.getByLabel("Ringkasan buku kas").isVisible());
  assert.equal(await busy.getByLabel("Riwayat kas").count(), 0);
  await busy.getByRole("button", { name: "Filter", exact: true }).click();
  await busy.getByLabel("Kas / rekening").waitFor();
  await busy.getByRole("button", { name: "Catat Uang Keluar" }).click();
  await busy.getByLabel("Nominal (Rp)").waitFor();
  await busy.getByRole("button", { name: "Tutup" }).click();
  await busy.getByRole("button", { name: "Coba lagi" }).click();
  await busy.locator('ul[aria-label="Riwayat kas"] ul li').nth(4).waitFor();
  assert.equal(readsOfFirstPage, 3);
  assert.equal(await busy.getByText(/Catatan kas berubah/).count(), 0);
  await busy.close();
  console.log("CASH_CONCURRENT_REFRESH PASS");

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
  console.log("ORDER_TOTAL PASS");
  await detail.close();

  // Gunakan Selasa mendatang agar jadwal selalu valid, termasuk saat CI berjalan malam WIB.
  const tuesday = new Date(Date.now() + 7 * 3600_000);
  tuesday.setUTCDate(tuesday.getUTCDate() + 7 + 2 - tuesday.getUTCDay());
  tuesday.setUTCHours(18 - 7, 30, 0, 0);
  const scheduled = tuesday.getTime() / 1000;
  const pending = await post("orders", { customer_id: customer.id, owner: "Kyan", channel: "btc",
    payment_status: "unpaid", payment_method: "cash", confirmed_total: 85000, fulfillment_at: scheduled,
    items: [{ variant_id: model.motifs[0].variants[0].id, quantity: 1, expected_size: "M" }] });
  const page = await ctx.newPage();
  const pendingPath = "/api/orders/" + pending.id;
  await page.goto("/#/pesanan/" + pending.id);
  await page.getByRole("button", { name: /^Pending sampai/ }).click();
  await page.getByText(/Jadwal ambil.*bergeser satu hari/).waitFor();
  const savedPending = page.waitForResponse((r) => r.url().endsWith(pendingPath + "/actions"));
  await page.getByRole("button", { name: "Ya, Pending" }).click();
  assert.equal((await savedPending).status(), 200);
  await page.getByText(/Pending sudah dipakai/).waitFor();
  await page.reload();
  await page.getByText(/Pending sudah dipakai/).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Pending sampai/ }).count(), 0);
  const shifted = await (await api.get(pendingPath)).json();
  assert.equal(shifted.fulfillment_at, scheduled + 86400);
  assert.equal(shifted.keep_until, shifted.keep_initial_until + 86400);
  await page.getByRole("button", { name: "Edit info" }).click();
  const date = new Date((shifted.fulfillment_at + 7 * 3600) * 1000).toISOString().slice(0, 10);
  await page.getByLabel("Jadwal penerimaan (WIB)").fill(date + "T19:30");
  const savedEdit = page.waitForResponse((r) => r.url().endsWith(pendingPath + "/actions"));
  await page.getByRole("button", { name: "Simpan info" }).click();
  assert.equal((await savedEdit).status(), 200);
  await page.getByLabel("Jadwal penerimaan (WIB)").waitFor({ state: "hidden" });
  const edited = await (await api.get(pendingPath)).json();
  assert.equal(edited.fulfillment_at, shifted.fulfillment_at + 3600);
  assert.equal(edited.keep_until, shifted.keep_until);
  const wednesday = new Intl.DateTimeFormat("id-ID", {
    weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Jakarta",
  }).format(edited.fulfillment_at * 1000);
  for (const screen of ["pesanan", "siapkan"]) {
    await page.goto("/#/" + screen);
    await page.reload();
    await page.getByText(wednesday, { exact: true }).first().waitFor();
  }
  assert.deepEqual(errors, []);
  console.log("PENDING_SCHEDULE PASS");
} finally {
  await browser.close();
}
