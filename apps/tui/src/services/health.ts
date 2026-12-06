/** Provider health derivation from persisted circuit-breaker state (Phase 7, spec §3.2/§8). */

import type { ProviderStateRow } from "@tui-stream/storage";

export type ProviderHealthStatus = "healthy" | "degraded" | "open";

export interface ProviderHealth {
  id: string;
  label: string;
  status: ProviderHealthStatus;
  cooldownRemainingSec: number;
}

export function deriveProviderHealth(
  row: ProviderStateRow | null,
  id: string,
  label: string,
  nowMs: number,
): ProviderHealth {
  if (!row) return { id, label, status: "healthy", cooldownRemainingSec: 0 };
  if (row.cooldownUntil) {
    const until = Date.parse(row.cooldownUntil);
    if (!Number.isNaN(until) && until > nowMs) {
      return { id, label, status: "open", cooldownRemainingSec: Math.max(0, Math.ceil((until - nowMs) / 1000)) };
    }
  }
  if (row.failureCount > 0) return { id, label, status: "degraded", cooldownRemainingSec: 0 };
  return { id, label, status: "healthy", cooldownRemainingSec: 0 };
}
