import { apiRequest, generateRequestKey } from "./inventory.ts";

export interface PaymentAccount {
  id: number;
  label: string;
  bank_name: string;
  holder_name: string;
  kind: "cash" | "bank" | "unknown";
  active: boolean;
  is_system: boolean;
  created_at: number;
  updated_at: number;
}

export interface PaymentEntryInput {
  account_id: number;
  amount: number;
  reference?: string;
}

export interface PaymentRecord {
  id: number;
  kind: "payment" | "refund";
  amount: number;
  account_id: number;
  account_label: string;
  method: "cash" | "transfer" | "unknown";
  reason?: string;
  reference?: string;
  is_historical: boolean;
  created_at: number;
}

export const paymentAccountsKey = ["payment-accounts"] as const;

export function fetchPaymentAccounts(activeOnly = false, signal?: AbortSignal) {
  return apiRequest<{ accounts: PaymentAccount[] }>(
    `/api/payment-accounts${activeOnly ? "?active=1" : ""}`, { signal }, 15_000);
}

export function createPaymentAccount(input: { label: string; bank_name: string; holder_name: string; kind: "bank" | "cash" }, key = generateRequestKey()) {
  return apiRequest<PaymentAccount>("/api/payment-accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(input),
  });
}

export function updatePaymentAccount(id: number, input: Partial<{ label: string; bank_name: string; holder_name: string; kind: "bank" | "cash"; active: boolean }>) {
  return apiRequest<PaymentAccount>(`/api/payment-accounts/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}
