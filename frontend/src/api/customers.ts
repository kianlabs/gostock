import { apiRequest } from "./inventory.ts";

export interface CustomerInput {
  name: string;
  phone: string;
  address: string;
  notes: string;
}

export interface Customer extends CustomerInput { id: number }

interface CustomerSummary extends Customer {
  order_count: number;
  active_count: number;
  overdue: boolean;
  last_order_id: number;
  last_order_at: number;
}

export const customerKey = ["customers"] as const;

export function toCustomerInput(input: CustomerInput): CustomerInput {
  return {
    name: input.name,
    phone: input.phone,
    address: input.address,
    notes: input.notes,
  };
}

export function toCustomerPayload(input: CustomerInput, expected?: Customer) {
  return {
    ...toCustomerInput(input),
    ...(expected ? { expected: toCustomerInput(expected) } : {}),
  };
}

export function fetchCustomers(q: string, after = 0, signal?: AbortSignal) {
  const params = new URLSearchParams({ q });
  if (after) params.set("after", String(after));
  return apiRequest<{ customers: CustomerSummary[]; next: number }>(`/api/customers?${params}`, { signal }, 15_000);
}

export function fetchCustomer(id: number, signal?: AbortSignal) {
  return apiRequest<Customer>(`/api/customers/${id}`, { signal }, 15_000);
}

export function saveCustomer(input: CustomerInput, expected: Customer | undefined, key: string) {
  const id = expected?.id;
  return apiRequest<Customer>(id ? `/api/customers/${id}` : "/api/customers", {
    method: id ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json", ...(id ? {} : { "Idempotency-Key": key }) },
    body: JSON.stringify(toCustomerPayload(input, expected)),
  });
}
