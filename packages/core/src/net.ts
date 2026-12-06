import { NetworkError } from "./errors";

/** What adapters see (spec §3.1): no concrete fetcher, no browser. */
export interface PageData {
  status: number;
  finalUrl: string;
  html: string;
  headers: Record<string, string>;
}

export interface Fetcher {
  get(url: string): Promise<PageData>;
  /** POST a form body. Optional on the interface; FetchFetcher always implements it. */
  post?(url: string, body: string, contentType?: string): Promise<PageData>;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/**
 * Bun-fetch fetcher: browser UA, per-request timeout, per-origin cookie jar.
 * The Playwright browser fallback (Phase 2) will wrap/replace this behind the same interface.
 */
export class FetchFetcher implements Fetcher {
  readonly #userAgent: string;
  readonly #timeoutMs: number;
  readonly #extraHeaders: Record<string, string>;
  /** origin -> "name=value; name2=value2" */
  readonly #jar = new Map<string, string>();

  constructor(opts?: { userAgent?: string; timeoutMs?: number; headers?: Record<string, string> }) {
    this.#userAgent = opts?.userAgent ?? DEFAULT_UA;
    this.#timeoutMs = opts?.timeoutMs ?? 30_000;
    this.#extraHeaders = opts?.headers ?? {};
  }

  get(url: string): Promise<PageData> {
    return this.#request(url, { method: "GET" });
  }

  post(url: string, body: string, contentType?: string): Promise<PageData> {
    return this.#request(url, {
      method: "POST",
      body,
      headers: { "content-type": contentType ?? "application/x-www-form-urlencoded" },
    });
  }

  async #request(url: string, init: { method: string; body?: string; headers?: Record<string, string> }): Promise<PageData> {
    const origin = new URL(url).origin;
    const headers: Record<string, string> = {
      "user-agent": this.#userAgent,
      accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      ...this.#extraHeaders,
      ...init.headers,
    };
    const cookie = this.#jar.get(origin);
    if (cookie) headers.cookie = cookie;

    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method,
        body: init.body,
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new NetworkError(`fetch failed for ${url}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }

    this.#storeCookies(origin, response);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key.toLowerCase()] = value;
    });
    return { status: response.status, finalUrl: response.url || url, html: await response.text(), headers: responseHeaders };
  }

  #storeCookies(origin: string, response: Response): void {
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
    if (setCookies.length === 0) return;
    const jar = new Map<string, string>();
    const existing = this.#jar.get(origin);
    if (existing) {
      for (const pair of existing.split("; ")) {
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
    }
    for (const header of setCookies) {
      const first = header.split(";")[0] ?? "";
      const eq = first.indexOf("=");
      if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
    this.#jar.set(origin, [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; "));
  }
}
