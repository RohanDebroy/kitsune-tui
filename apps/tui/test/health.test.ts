import { expect, test } from "bun:test";
import type { ProviderStateRow } from "@tui-stream/storage";
import { deriveProviderHealth } from "../src/services/health";

const NOW = Date.parse("2026-12-06T12:00:00Z");

function row(patch: Partial<ProviderStateRow>): ProviderStateRow {
  return {
    provider: "lucifer-donghua",
    enabled: true,
    priority: 10,
    failureCount: 0,
    cooldownUntil: null,
    ...patch,
  };
}

test("null row (never failed) → healthy, zero cooldown", () => {
  const h = deriveProviderHealth(null, "lucifer-donghua", "lucifer", NOW);
  expect(h).toMatchObject({ status: "healthy", cooldownRemainingSec: 0, label: "lucifer" });
});

test("failures without cooldown → degraded", () => {
  const h = deriveProviderHealth(row({ failureCount: 2 }), "lucifer-donghua", "lucifer", NOW);
  expect(h.status).toBe("degraded");
  expect(h.cooldownRemainingSec).toBe(0);
});

test("active cooldown → open with remaining seconds (ceil)", () => {
  const until = new Date(NOW + 90_500).toISOString();
  const h = deriveProviderHealth(row({ failureCount: 3, cooldownUntil: until }), "lucifer-donghua", "lucifer", NOW);
  expect(h.status).toBe("open");
  expect(h.cooldownRemainingSec).toBe(91);
});

test("expired cooldown falls back to failure-based status", () => {
  const past = new Date(NOW - 1_000).toISOString();
  expect(deriveProviderHealth(row({ cooldownUntil: past }), "x", "x", NOW).status).toBe("healthy");
  expect(deriveProviderHealth(row({ failureCount: 1, cooldownUntil: past }), "x", "x", NOW).status).toBe("degraded");
});

test("unparseable cooldownUntil is ignored (no NaN)", () => {
  const h = deriveProviderHealth(row({ cooldownUntil: "soon" }), "x", "x", NOW);
  expect(h.status).toBe("healthy");
  expect(Number.isNaN(h.cooldownRemainingSec)).toBe(false);
});
