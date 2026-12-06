import type { FeedSpec, PlayableDTO, StreamDTO, TitleDTO } from "./domain";
import { CircuitOpenError, ProviderTimeoutError } from "./errors";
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

export interface CircuitState {
  failures: number;
  cooldownUntil: number | null;
}

/** Persistence hook for circuit state (wired to `provider_state` in the composition root; core stays storage-free). */
export interface CircuitStore {
  load(id: string): CircuitState | undefined;
  save(id: string, state: CircuitState): void;
}

type Tracked<T> = { ok: true; value: T } | { ok: false; error: Error };

/**
 * Fan-out over registered providers (spec §3.4): parallel calls with a per-provider
 * timeout; partial results always. Circuit breaker: after `circuitThreshold`
 * consecutive failures a provider is skipped (CircuitOpenError) until the cooldown
 * expires. Single-provider passthroughs (detailsFor, …) share the same machinery.
 */
export class Aggregator {
  readonly #registry: Registry;
  readonly #timeoutMs: number;
  readonly #searchTimeoutMs: number;
  readonly #callTimeoutMs: number;
  readonly #circuit: CircuitStore | undefined;
  readonly #circuitThreshold: number;
  readonly #circuitCooldownMs: number;
  readonly #now: () => number;
  readonly #states = new Map<string, CircuitState>();

  constructor(
    registry: Registry,
    opts?: {
      timeoutMs?: number;
      searchTimeoutMs?: number;
      callTimeoutMs?: number;
      circuit?: CircuitStore;
      circuitThreshold?: number;
      circuitCooldownMs?: number;
      now?: () => number;
    },
  ) {
    this.#registry = registry;
    this.#timeoutMs = opts?.timeoutMs ?? 5_000;
    // Search gets a larger budget: a challenged search waits on a browser solve
    // (goto + CF wait, up to ~30s) before the fetcher can retry/fall back.
    this.#searchTimeoutMs = opts?.searchTimeoutMs ?? 35_000;
    // Passthroughs (details/playables/feed/resolve) chain multiple fetches and may
    // involve a browser solve (10–30s), so they get a larger budget than fan-out.
    this.#callTimeoutMs = opts?.callTimeoutMs ?? 30_000;
    this.#circuit = opts?.circuit;
    this.#circuitThreshold = opts?.circuitThreshold ?? 3;
    this.#circuitCooldownMs = opts?.circuitCooldownMs ?? 60_000;
    this.#now = opts?.now ?? Date.now;
  }

  async search(query: string, page: number): Promise<SearchOutcome> {
    const titles: SearchOutcome["titles"] = [];
    const errors: AggregatorError[] = [];
    const providers = this.#registry.list("SEARCH").filter((p) => p.search);
    const results = await Promise.all(providers.map((p) => this.#tracked(p.id, () => p.search!(query, page), this.#searchTimeoutMs)));
    results.forEach((result, i) => {
      const provider = providers[i]!;
      if (!result.ok) {
        errors.push({ providerId: provider.id, error: result.error });
        return;
      }
      if (!Array.isArray(result.value)) {
        errors.push({ providerId: provider.id, error: new Error(`${provider.id} returned a non-array result`) });
        return;
      }
      for (const dto of result.value) titles.push({ providerId: provider.id, dto });
    });
    return { titles, errors };
  }

  async feeds(): Promise<FeedsOutcome> {
    const specs: FeedsOutcome["specs"] = [];
    const errors: AggregatorError[] = [];
    const providers = this.#registry.list("FEEDS").filter((p) => p.feeds);
    const results = await Promise.all(providers.map((p) => this.#tracked(p.id, () => p.feeds!())));
    results.forEach((result, i) => {
      const provider = providers[i]!;
      if (!result.ok) {
        errors.push({ providerId: provider.id, error: result.error });
        return;
      }
      if (!Array.isArray(result.value)) {
        errors.push({ providerId: provider.id, error: new Error(`${provider.id} returned a non-array result`) });
        return;
      }
      for (const spec of result.value) specs.push({ providerId: provider.id, spec });
    });
    return { specs, errors };
  }

  async detailsFor(providerId: string, ref: string): Promise<TitleDTO> {
    const provider = this.#providerFor(providerId, "details");
    return this.#callOrThrow(providerId, () => provider.details!(ref));
  }

  async playablesFor(providerId: string, ref: string): Promise<PlayableDTO[]> {
    const provider = this.#providerFor(providerId, "playables");
    return this.#callOrThrow(providerId, () => provider.playables!(ref));
  }

  async feedFor(providerId: string, feedId: string, page: number): Promise<TitleDTO[]> {
    const provider = this.#providerFor(providerId, "feed");
    return this.#callOrThrow(providerId, () => provider.feed!(feedId, page));
  }

  async resolveFor(providerId: string, playableRef: string): Promise<StreamDTO[]> {
    const provider = this.#providerFor(providerId, "resolve");
    return this.#callOrThrow(providerId, () => provider.resolve!(playableRef));
  }

  #providerFor(providerId: string, method: "details" | "playables" | "feed" | "resolve") {
    const registration = this.#registry.get(providerId);
    if (!registration || !registration.enabled) throw new Error(`unknown provider: ${providerId}`);
    const provider = registration.provider;
    if (!provider[method]) throw new Error(`provider ${providerId} does not support ${method}`);
    return provider;
  }

  async #callOrThrow<T>(providerId: string, run: () => Promise<T>): Promise<T> {
    const result = await this.#tracked(providerId, run, this.#callTimeoutMs);
    if (!result.ok) throw result.error;
    return result.value;
  }

  async #tracked<T>(providerId: string, run: () => Promise<T>, timeoutMs: number = this.#timeoutMs): Promise<Tracked<T>> {
    if (this.#isOpen(providerId)) {
      return { ok: false, error: new CircuitOpenError(`${providerId} circuit is open (cooling down)`) };
    }
    try {
      const value = await this.#withTimeout(providerId, run, timeoutMs);
      this.#recordSuccess(providerId);
      return { ok: true, value };
    } catch (cause) {
      const error = toError(cause);
      // Timeouts don't count toward the circuit: a slow browser warm-up must not
      // lock out the very cookie it just earned (review Focus #1/#4 interaction).
      if (!(error instanceof ProviderTimeoutError)) this.#recordFailure(providerId);
      return { ok: false, error };
    }
  }

  #state(providerId: string): CircuitState {
    let state = this.#states.get(providerId);
    if (!state) {
      state = this.#circuit?.load(providerId) ?? { failures: 0, cooldownUntil: null };
      this.#states.set(providerId, { ...state });
    }
    return state;
  }

  #isOpen(providerId: string): boolean {
    const state = this.#state(providerId);
    return state.cooldownUntil !== null && state.cooldownUntil > this.#now();
  }

  #recordSuccess(providerId: string): void {
    const state = this.#state(providerId);
    if (state.failures === 0 && state.cooldownUntil === null) return;
    const next: CircuitState = { failures: 0, cooldownUntil: null };
    this.#states.set(providerId, next);
    this.#circuit?.save(providerId, { ...next });
  }

  #recordFailure(providerId: string): void {
    const state = this.#state(providerId);
    const failures = state.failures + 1;
    const next: CircuitState = {
      failures,
      cooldownUntil: failures >= this.#circuitThreshold ? this.#now() + this.#circuitCooldownMs : state.cooldownUntil,
    };
    this.#states.set(providerId, next);
    this.#circuit?.save(providerId, { ...next });
  }

  async #withTimeout<T>(providerId: string, run: () => Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ProviderTimeoutError(`${providerId} timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    // Invoke via a microtask so a synchronously-throwing provider becomes a handled
    // rejection instead of escaping before the race/timer exists (orphan-timer crash).
    const work = Promise.resolve().then(run);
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
