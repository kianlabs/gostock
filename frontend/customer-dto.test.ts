import assert from "node:assert/strict";
import test from "node:test";

const { toCustomerInput, toCustomerPayload } = await import("./src/api/customers.ts");

test("toCustomerInput strips runtime extra properties such as id and summary fields", () => {
  const runtimeCustomer = {
    id: 42,
    name: "Budi Test",
    phone: "6281234567890",
    address: "Jl. Mawar 1",
    notes: "Langganan",
    order_count: 5,
    active_count: 1,
    overdue: false,
    unknown_field: "should-not-leak",
  };
  const dto = toCustomerInput(runtimeCustomer);
  assert.deepEqual(Object.keys(dto).sort(), ["address", "name", "notes", "phone"]);
  assert.equal("id" in dto, false);
  assert.deepEqual(dto, {
    name: "Budi Test",
    phone: "6281234567890",
    address: "Jl. Mawar 1",
    notes: "Langganan",
  });
});

test("toCustomerPayload excludes id on create and edit including expected", () => {
  const runtimeDraft = {
    id: 42,
    name: "Budi Baru",
    phone: "081234567890",
    address: "Jl. Melati 2",
    notes: "Update",
    extra: 123,
  };
  const expected = {
    id: 42,
    name: "Budi Lama",
    phone: "6281234567890",
    address: "Jl. Mawar 1",
    notes: "Awal",
    order_count: 3,
  };

  const createPayload = toCustomerPayload(runtimeDraft);
  assert.deepEqual(Object.keys(createPayload).sort(), ["address", "name", "notes", "phone"]);
  assert.equal("id" in createPayload, false);
  assert.equal("expected" in createPayload, false);

  const editPayload = toCustomerPayload(runtimeDraft, expected);
  assert.deepEqual(Object.keys(editPayload).sort(), ["address", "expected", "name", "notes", "phone"]);
  assert.equal("id" in editPayload, false);
  assert.deepEqual(Object.keys(editPayload.expected!).sort(), ["address", "name", "notes", "phone"]);
  assert.equal("id" in editPayload.expected!, false);
});
