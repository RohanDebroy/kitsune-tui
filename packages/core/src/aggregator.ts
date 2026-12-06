import type { FeedSpec, TitleDTO } from "./domain";
import { ProviderTimeoutError } from "./errors";
import type { Registry } from "./registry";

export interface AggregatorError {
  providerId: string;
  error: Error;
}

export interface SearchOutcome {
  titles: { providerId: string; dto: TitleDTO }[];
  errors: AggregatorError[];
}

export interface FeedsOutcome {
  specs: { providerId: string; spec: FeedSpec }[];
  errors: AggregatorError[];
}

/**
 * Fan-out over registered providers (spec §3.4): parallel calls with a per-provider
 * timeout; partial results always — one slow/failing provider never blanks a screen.
 * Circuit breaker / TTL stale-while-revalidate arrive in Phase 2.
 */
export class Aggregator {
  readonly #registry: Registry;
  readonly #timeoutMs: number;

  constructor(registry: Registry, opts?: { timeoutMs?: number }) {
    this.#registry = registry;
    this.#timeoutMs = opts?.timeoutMs ?? 5_000;
  }

  async search(query: string, page: number): Promise<SearchOutcome> {
    const titles: SearchOutcome["titles"] = [];
    const errors: AggregatorError[] = [];
    const providers = this.#registry.list("SEARCH").filter((p) => p.search);
    const results = await Promise.allSettled(providers.map((p) => this.#withTimeout(p.id, () => p.search!(query, page))));
    results.forEach((result, i) => {
      const provider = providers[i]!;
      if (result.status === "fulfilled") {
        if (!Array.isArray(result.value)) {
          errors.push({ providerId: provider.id, error: new Error(`${provider.id} returned a non-array result`) });
          return;
        }
        for (const dto of result.value) titles.push({ providerId: provider.id, dto });
      } else {
        errors.push({ providerId: provider.id, error: toError(result.reason) });
      }
    });
    return { titles, errors };
  }

  async feeds(): Promise<FeedsOutcome> {
    const specs: FeedsOutcome["specs"] = [];
    const errors: AggregatorError[] = [];
    const providers = this.#registry.list("FEEDS").filter((p) => p.feeds);
    const results = await Promise.allSettled(providers.map((p) => this.#withTimeout(p.id, () => p.feeds!())));
    results.forEach((result, i) => {
      const provider = providers[i]!;
      if (result.status === "fulfilled") {
        if (!Array.isArray(result.value)) {
          errors.push({ providerId: provider.id, error: new Error(`${provider.id} returned a non-array result`) });
          return;
        }
        for (const spec of result.value) specs.push({ providerId: provider.id, spec });
      } else {
        errors.push({ providerId: provider.id, error: toError(result.reason) });
      }
    });
    return { specs, errors };
  }

  async #withTimeout<T>(providerId: string, run: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ProviderTimeoutError(`${providerId} timed out after ${this.#timeoutMs}ms`)), this.#timeoutMs);
    });
    // Invoke via a microtask so a synchronously-throwing provider becomes a handled
    // rejection instead of escaping before the race/timer exists (orphan-timer crash).
    const work = Promise.resolve().then(run);
    // If the timeout wins, the provider promise may reject later — keep it handled.
    work.catch(() => {});
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}
