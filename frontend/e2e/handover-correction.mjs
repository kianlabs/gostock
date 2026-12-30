// Run only against a fresh synthetic loopback instance.
import assert from "node:assert/strict";
import process from "node:process";

const [engine, baseURL] = process.argv.slice(2);
assert.match(baseURL ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await playwright[engine].launch();
try {
  const ctx = await browser.newContext({ baseURL, serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  const api = ctx.request;
  const errors = [];
  ctx.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  ctx.setDefaultTimeout(15000);
  assert.equal((await api.post("/api/auth/login", {data: {pin: process.env.FIXTURE_PIN}})).status(), 200);
  const get = async path => {
    const result = await api.get("/api/" + path);
    assert.equal(result.status(), 200, path);
    return result.json();
  };
  const post = async (path, data, status = 201) => {
    const result = await api.post("/api/" + path, {data, headers: {"Idempotency-Key": crypto.randomUUID()}});
    assert.equal(result.status(), status, path + ": " + await result.text());
    return result.json();
  };
  assert.equal((await get("products")).length, 0, "Fresh synthetic database required");
  const model = await post("products", {name:"Model sintetis",price:90000,initial_motif:{name:"Motif uji",variants:[{size:"M",stock:3}]}});
  const variant = model.motifs[0].variants[0];
  const customer = await post("customers", {name:"Pelanggan sintetis"});
  const schedule = Math.floor(Date.now()/1000) + 3*86400;
  const order = await post("orders",{fulfillment_at:schedule,customer_id:customer.id,owner:"Mama",channel:"btc",payment_status:"unpaid",payment_method:"cash",items:[{variant_id:variant.id,quantity:1}]});
  const detail = () => get("orders/" + order.id);
  const action = async (type, data = {}) => post("orders/" + order.id + "/actions", {action:type,expected_revision:(await detail()).revision,...data},200);
  await action("pay", {confirmed_total:90000,payment_method:"cash"});
  await action("prepare");
  await action("complete");
  await action("refund", {payments:[{account_id:1,amount:90000,reference:"refund-uji"}],refund_reason:"Salah input"});
  const before = await detail();
  assert.equal(before.payment_status,"refunded");
  const page = await ctx.newPage();
  assert.equal(before.fulfillment_at, schedule);
  assert.ok(before.handed_over_at > 0 && before.handed_over_at < schedule);
  const day = new Intl.DateTimeFormat("id-ID", {weekday:"long",day:"numeric",month:"long",timeZone:"Asia/Jakarta"});
  await page.goto("/#/pesanan");
  await page.getByRole("button",{name:"Selesai",exact:true}).click();
  await page.getByRole("button",{name:"Filter",exact:true}).click();
  const actualDate = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Jakarta"}).format(before.handed_over_at * 1000);
  await page.locator('input[type="date"]').fill(actualDate);
  await page.getByRole("button",{name:"Lihat pesanan",exact:true}).click();
  await page.getByRole("button",{name:day.format(before.handed_over_at * 1000)}).click();
  assert.equal(await page.getByRole("button",{name:day.format(schedule * 1000)}).count(),0);
  await page.getByRole("button",{name:/Stok sendiri/}).click();
  await page.locator('a[href="#/pesanan/' + order.id + '"]').click();
  await page.getByText("Serah terima",{exact:true}).first().waitFor();
  await page.getByRole("button",{name:"Koreksi salah serah terima",exact:true}).click();
  const submit = page.getByRole("button",{name:"Koreksi pesanan",exact:true});
  assert.equal(await submit.isDisabled(),true);
  await page.getByLabel("Alasan koreksi").fill("Barang belum diserahkan");
  assert.equal(await submit.isEnabled(),true);
  await submit.click();
  await page.getByRole("button",{name:/Catat pembayaran.*90/}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Koreksi salah serah terima",exact:true}).count(),0);
  const after = await detail();
  assert.deepEqual([after.status,after.payment_status,after.outstanding_amount,after.amount_paid,after.amount_refunded],["prepared","unpaid",90000,90000,90000]);
  assert.equal(after.handed_over_at,undefined);
  assert.equal(after.fulfillment_at,schedule);
  assert.deepEqual(after.payments,before.payments);
  assert.equal(after.events.filter(event=>event.kind==="undo_handover").length,1);
  const stock = (await get("products")).find(product=>product.id===model.id).motifs[0].variants[0];
  assert.deepEqual([stock.stock,stock.reserved,stock.available],[3,1,2]);
  assert.deepEqual(errors,[]);
  console.log("HANDOVER_CORRECTION PASS",engine);
} finally {
  await browser.close();
}
