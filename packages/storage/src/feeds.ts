import type { Database } from "bun:sqlite";

/** Cached remote-feed payloads (spec §4 `feed_cache`), served stale-while-revalidate by services. */
export interface FeedCacheEntry {
  payload: string;
  fetchedAt: string;
  ttlSec: number;
}

export class FeedCacheRepo {
  constructor(readonly db: Database) {}

  get(provider: string, feedId: string, page: number): FeedCacheEntry | null {
    const row = this.db
      .query<{ payload: string; fetched_at: string; ttl_sec: number }, [string, string, number]>(
        "SELECT payload, fetched_at, ttl_sec FROM feed_cache WHERE provider = ? AND feed_id = ? AND page = ?",
      )
      .get(provider, feedId, page);
    if (!row) return null;
    return { payload: row.payload, fetchedAt: row.fetched_at, ttlSec: row.ttl_sec };
  }

  set(provider: string, feedId: string, page: number, payload: string, ttlSec: number, fetchedAtIso: string = new Date().toISOString()): void {
    this.db
      .query(
        `INSERT INTO feed_cache(provider, feed_id, page, payload, fetched_at, ttl_sec) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider, feed_id, page) DO UPDATE SET payload = excluded.payload,
           fetched_at = excluded.fetched_at, ttl_sec = excluded.ttl_sec`,
      )
      .run(provider, feedId, page, payload, fetchedAtIso, ttlSec);
  }

  /** Delete every cached feed row; returns how many were removed. */
  clear(): number {
    const r = this.db.query("DELETE FROM feed_cache").run();
    return Number(r.changes);
  }
}

export interface ProviderStateRow {
  provider: string;
  enabled: boolean;
  priority: number;
  failureCount: number;
  cooldownUntil: string | null;
}

interface ProviderStateDbRow {
  provider: string;
  enabled: number;
  priority: number;
  failure_count: number;
  cooldown_until: string | null;
}

function toRow(r: ProviderStateDbRow): ProviderStateRow {
  return {
    provider: r.provider,
    enabled: r.enabled === 1,
    priority: r.priority,
    failureCount: r.failure_count,
    cooldownUntil: r.cooldown_until,
  };
}

/** Persisted per-provider health/config (spec §4 `provider_state`): circuit-breaker state lives here. */
export class ProviderStateRepo {
  constructor(readonly db: Database) {}

  get(provider: string): ProviderStateRow | null {
    const row = this.db
      .query<ProviderStateDbRow, [string]>(
        "SELECT provider, enabled, priority, failure_count, cooldown_until FROM provider_state WHERE provider = ?",
      )
      .get(provider);
    return row ? toRow(row) : null;
  }

  list(): ProviderStateRow[] {
    return this.db
      .query<ProviderStateDbRow, []>(
        "SELECT provider, enabled, priority, failure_count, cooldown_until FROM provider_state ORDER BY provider",
      )
      .all()
      .map(toRow);
  }

  /** Patch-style upsert: creates with defaults (enabled, priority 100) when absent. */
  upsert(
    provider: string,
    patch: { enabled?: boolean; priority?: number; failureCount?: number; cooldownUntil?: string | null },
  ): ProviderStateRow {
    const current = this.get(provider);
    const next: ProviderStateRow = {
      provider,
      enabled: patch.enabled ?? current?.enabled ?? true,
      priority: patch.priority ?? current?.priority ?? 100,
      failureCount: patch.failureCount ?? current?.failureCount ?? 0,
      cooldownUntil: patch.cooldownUntil !== undefined ? patch.cooldownUntil : (current?.cooldownUntil ?? null),
    };
    this.db
      .query(
        `INSERT INTO provider_state(provider, enabled, priority, failure_count, cooldown_until) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET enabled = excluded.enabled, priority = excluded.priority,
           failure_count = excluded.failure_count, cooldown_until = excluded.cooldown_until`,
      )
      .run(provider, next.enabled ? 1 : 0, next.priority, next.failureCount, next.cooldownUntil);
    return next;
  }
}
