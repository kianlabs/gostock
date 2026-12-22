import assert from "node:assert/strict";
import test from "node:test";
import { isUncertainMutationError } from "./src/api/inventory.ts";
import { orderWrite } from "./src/api/orders.ts";
import { isValidDeviceId } from "./src/lib/device-id.ts";

test("only a valid order receipt confirms a write", async (t) => {
  const save = () => orderWrite("/api/orders/7/actions", { action: "prepare", expected_revision: 1 }, "prepare-7");
  const responses = [new Response(null, { status: 204 }), ...[null, {}, { id: 0 }, { id: "7" }, { id: 7.5 }, { id: 8 }, { id: 7 }].map((body) => Response.json(body))];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  while (responses.length > 1) {
    await assert.rejects(save(), isUncertainMutationError);
  }
  assert.deepEqual(await save(), { id: 7 });
});

test("create accepts the new order ID assigned by the server", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: 8 }, { status: 201 }));
  const result = await orderWrite("/api/orders", {
    customer_id: 1, owner: "Mama", channel: "btc", delivery_address: "", shipping_fee: 0,
    notes: "", payment_status: "unpaid", payment_method: "cash", items: [{ variant_id: 1, quantity: 1 }],
  }, "create-order");
  assert.deepEqual(result, { id: 8 });
});

test("mutasi pesanan mengirim X-Device-ID yang sama pada retry", async (t) => {
  const headers: Record<string, string>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    headers.push(init.headers as Record<string, string>);
    return Response.json({ id: 7 });
  });
  const save = () => orderWrite("/api/orders/7/actions", { action: "pay", expected_revision: 1 }, "pay-7");
  await save();
  await save();
  assert.equal(isValidDeviceId(headers[0]["X-Device-ID"]), true);
  assert.equal(headers[1]["X-Device-ID"], headers[0]["X-Device-ID"]);
});
