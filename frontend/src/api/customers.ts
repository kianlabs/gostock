import { inventoryRequest } from "./inventory";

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

export function fetchCustomers(q: string, after = 0, signal?: AbortSignal) {
  const params = new URLSearchParams({ q });
  if (after) params.set("after", String(after));
  return inventoryRequest<{ customers: CustomerSummary[]; next: number }>(`/api/customers?${params}`, { signal });
}

export function fetchCustomer(id: number, signal?: AbortSignal) {
  return inventoryRequest<Customer>(`/api/customers/${id}`, { signal });
}

export function saveCustomer(input: CustomerInput, expected?: Customer) {
  const id = expected?.id;
  return inventoryRequest<Customer>(id ? `/api/customers/${id}` : "/api/customers", {
    method: id ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, expected: expected && { name: expected.name, phone: expected.phone, address: expected.address, notes: expected.notes } }),
  });
}
