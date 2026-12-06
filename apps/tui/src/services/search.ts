import type { Aggregator, AggregatorError } from "@tui-stream/core";
import type { TitleRepo, TitleRow } from "@tui-stream/storage";

/** Trailing-edge debounce (used at 300ms for search-as-you-type, spec §6). */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Search path (spec §3.3): aggregator fan-out -> upsert titles into SQLite ->
 * return rows read back from DB. The UI never sees provider DTOs.
 */
export class SearchService {
  readonly #aggregator: Aggregator;
  readonly #titles: TitleRepo;
  readonly #fallbackProviderId: string;
  #errors: AggregatorError[] = [];

  constructor(deps: { aggregator: Aggregator; titles: TitleRepo; providerId: string }) {
    this.#aggregator = deps.aggregator;
    this.#titles = deps.titles;
    this.#fallbackProviderId = deps.providerId;
  }

  async search(query: string, page = 1): Promise<TitleRow[]> {
    if (query.trim() === "") {
      this.#errors = [];
      return [];
    }
    const outcome = await this.#aggregator.search(query, page);
    this.#errors = [...outcome.errors];
    const rows: TitleRow[] = [];
    for (const { providerId, dto } of outcome.titles) {
      try {
        rows.push(this.#titles.upsertByProviderRef(providerId || this.#fallbackProviderId, dto));
      } catch (cause) {
        // One malformed DTO must not lose the good titles (spec §3.4 partials-always,
        // extended across the service boundary where Phase 2 scraped data lands).
        this.#errors.push({
          providerId: providerId || this.#fallbackProviderId,
          error: cause instanceof Error ? cause : new Error(String(cause)),
        });
      }
    }
    return rows;
  }

  lastErrors(): AggregatorError[] {
    return this.#errors;
  }
}
