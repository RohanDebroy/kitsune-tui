import type { Aggregator, AggregatorError, FeedSpec, TitleDTO } from "@tui-stream/core";
import type { FeedCacheRepo, TitleRepo, TitleRow } from "@tui-stream/storage";

export const FEED_TTL_MS = 30 * 60_000; // 30m (spec §3.4)

/**
 * Feed shelves read path (spec §3.3): serve `feed_cache` immediately (even stale),
 * refresh in the background when older than the TTL. Titles are upserted on refresh
 * so feed items are openable from the DB in later phases.
 */
export class FeedService {
  readonly #aggregator: Aggregator;
  readonly #titles: TitleRepo;
  readonly #feedCache: FeedCacheRepo;
  readonly #providerId: string;
  readonly #now: () => number;
  readonly #inflight = new Map<string, Promise<void>>();
  #lastError: Error | null = null;

  constructor(deps: {
    aggregator: Aggregator;
    titles: TitleRepo;
    feedCache: FeedCacheRepo;
    providerId: string;
    now?: () => number;
  }) {
    this.#aggregator = deps.aggregator;
    this.#titles = deps.titles;
    this.#feedCache = deps.feedCache;
    this.#providerId = deps.providerId;
    this.#now = deps.now ?? Date.now;
  }

  async listFeeds(): Promise<{ specs: FeedSpec[]; errors: AggregatorError[] }> {
    const outcome = await this.#aggregator.feeds();
    return { specs: outcome.specs.map((s) => s.spec), errors: outcome.errors };
  }

  /**
   * Cache-only read (no network): rows from feed_cache plus staleness by TTL.
   * Used for the instant first paint; callers refresh in the background when stale.
   */
  readCached(feedId: string, page = 1): { items: TitleRow[]; stale: boolean } {
    const entry = this.#feedCache.get(this.#providerId, feedId, page);
    if (!entry) return { items: [], stale: true };
    const fetchedAt = Date.parse(entry.fetchedAt);
    const stale = Number.isNaN(fetchedAt) || this.#now() - fetchedAt > entry.ttlSec * 1000;
    return { items: this.#rowsFor(entry.payload), stale };
  }

  async getItems(feedId: string, page = 1): Promise<{ items: TitleRow[]; stale: boolean }> {
    const entry = this.#feedCache.get(this.#providerId, feedId, page);
    if (!entry) {
      try {
        await this.refresh(feedId, page);
      } catch {
        return { items: [], stale: true }; // lastError recorded by refresh()
      }
      return this.#readCached(feedId, page);
    }

    const rows = this.#rowsFor(entry.payload);
    const fetchedAt = Date.parse(entry.fetchedAt);
    const stale = Number.isNaN(fetchedAt) || this.#now() - fetchedAt > entry.ttlSec * 1000;
    if (stale) {
      void this.refresh(feedId, page).catch(() => {});
    }
    return { items: rows, stale };
  }

  /** Deduped refresh for one (feed, page). Rejects on failure (and records lastError). */
  refresh(feedId: string, page = 1): Promise<void> {
    const key = `${feedId}:${page}`;
    const existing = this.#inflight.get(key);
    if (existing) return existing;
    const promise = this.#doRefresh(feedId, page).finally(() => {
      this.#inflight.delete(key);
    });
    this.#inflight.set(key, promise);
    return promise;
  }

  lastError(): Error | null {
    return this.#lastError;
  }

  async #doRefresh(feedId: string, page: number): Promise<void> {
    try {
      const dtos = await this.#aggregator.feedFor(this.#providerId, feedId, page);
      for (const dto of dtos) {
        try {
          this.#titles.upsertByProviderRef(this.#providerId, dto);
        } catch {
          // one bad DTO must not lose the rest of the feed (same rule as SearchService)
        }
      }
      this.#feedCache.set(
        this.#providerId,
        feedId,
        page,
        JSON.stringify(dtos),
        FEED_TTL_MS / 1000,
        new Date(this.#now()).toISOString(),
      );
      this.#lastError = null;
    } catch (cause) {
      this.#lastError = cause instanceof Error ? cause : new Error(String(cause));
      throw this.#lastError;
    }
  }

  #readCached(feedId: string, page: number): { items: TitleRow[]; stale: boolean } {
    const entry = this.#feedCache.get(this.#providerId, feedId, page);
    if (!entry) return { items: [], stale: true };
    return { items: this.#rowsFor(entry.payload), stale: false };
  }

  #rowsFor(payload: string): TitleRow[] {
    let dtos: TitleDTO[];
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (!Array.isArray(parsed)) return [];
      dtos = parsed as TitleDTO[];
    } catch {
      return [];
    }
    const rows: TitleRow[] = [];
    for (const dto of dtos) {
      const row = dto.externalId ? this.#titles.findByProviderRef(this.#providerId, dto.externalId) : null;
      if (row) rows.push(row);
    }
    return rows;
  }
}
