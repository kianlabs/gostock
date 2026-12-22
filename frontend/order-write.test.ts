import assert from "node:assert/strict";
import test from "node:test";
import { isUncertainMutationError } from "./src/api/inventory.ts";
import { orderWrite } from "./src/api/orders.ts";

test("only a valid order receipt confirms a write", async (t) => {
  const save = () => orderWrite("/api/orders/7/actions", { action: "prepare", expected_revision: 1 }, "prepare-7");
  const responses = [new Response(null, { status: 204 }), ...[null, {}, { id: 0 }, { id: "7" }, { id: 7.5 }, { id: 7 }].map((body) => Response.json(body))];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  while (responses.length > 1) {
    await assert.rejects(save(), isUncertainMutationError);
  }
  assert.deepEqual(await save(), { id: 7 });
});
