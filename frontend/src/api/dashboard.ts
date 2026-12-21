import { inventoryRequest } from "./inventory";

export interface DashboardSummary {
  ready: number;
  keep: number;
  physical: number;
  models: number;
  motifs: number;
  active: number;
  unpaid: number;
  unpaid_amount: number;
  prepared: number;
  expiring: number;
}

export const dashboardKey = ["dashboard"] as const;
export function fetchDashboardSummary(signal?: AbortSignal) {
  return inventoryRequest<DashboardSummary>("/api/dashboard", { signal }, 15_000);
}
