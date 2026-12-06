/** Cloudflare-aware fetcher chain: fast fetch (+retries/backoff) → browser solver → cookied retry. Ported semantics from the reference HttpClient "auto" mode. */

import { looksLikeChallenge } from "./challenge";
import { ChallengeFailedError } from "./errors";
import type { FetchFetcher, Fetcher, PageData } from "./net";
import type { BrowserSolver } from "./net-browser";

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ResilientFetcher implements Fetcher {
  readonly #inner: FetchFetcher;
  readonly #solver: BrowserSolver | null;
  readonly #retries: number;
  readonly #forceBrowser: boolean;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(
    inner: FetchFetcher,
    solver: BrowserSolver | null,
    opts?: { retries?: number; forceBrowser?: boolean; sleep?: (ms: number) => Promise<void> },
  ) {
    this.#inner = inner;
    this.#solver = solver;
    this.#retries = opts?.retries ?? 2;
    this.#forceBrowser = opts?.forceBrowser ?? false;
    this.#sleep = opts?.sleep ?? defaultSleep;
  }

  async get(url: string): Promise<PageData> {
    if (this.#forceBrowser) return this.#solveOrThrow(url);

    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.#retries; attempt++) {
      try {
        const page = await this.#inner.get(url);
        if (!looksLikeChallenge(page.html, page.status)) return page;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < this.#retries) await this.#sleep(this.#backoff(attempt));
        continue;
      }

      const solved = await this.#trySolve(url);
      if (solved && !looksLikeChallenge(solved.html, solved.status)) return solved;

      lastError = new ChallengeFailedError(url);
      if (attempt < this.#retries) await this.#sleep(this.#backoff(attempt));
    }

    throw lastError ?? new ChallengeFailedError(url);
  }

  /** POST: on challenge, warm cookies via the solver, then retry once. Not cached. */
  async post(url: string, body: string, contentType?: string): Promise<PageData> {
    if (this.#forceBrowser) {
      await this.#trySolve(url);
    }
    let page = await this.#inner.post(url, body, contentType);
    if (looksLikeChallenge(page.html, page.status) && this.#solver) {
      await this.#trySolve(url);
      page = await this.#inner.post(url, body, contentType);
    }
    return page;
  }

  async close(): Promise<void> {
    await this.#solver?.close?.();
  }

  async #solveOrThrow(url: string): Promise<PageData> {
    const solved = await this.#trySolve(url);
    if (solved && !looksLikeChallenge(solved.html, solved.status)) return solved;
    throw new ChallengeFailedError(url);
  }

  /** Run the solver (if any), absorb its cookies into the fetch jar, return its page or null on failure. */
  async #trySolve(url: string): Promise<PageData | null> {
    if (!this.#solver) return null;
    try {
      const page = await this.#solver.solve(url);
      this.#inner.absorbCookies(this.#solver.cookies());
      return page;
    } catch {
      return null;
    }
  }

  #backoff(attempt: number): number {
    return Math.min(1_000 * 2 ** attempt, 15_000) + Math.random() * 500;
  }
}
