import { NetworkError } from "./errors";

/** What adapters see (spec §3.1): no concrete fetcher, no browser. */
export interface PageData {
  status: number;
  finalUrl: string;
  html: string;
  headers: Record<string, string>;
  /** True when the HTML came from a real browser (post-JS DOM). */
  rendered?: boolean;
}

export interface Fetcher {
  get(url: string): Promise<PageData>;
  /** POST a form body. Optional on the interface; both implementations provide it. */
  post?(url: string, body: string, contentType?: string): Promise<PageData>;
  close?(): Promise<void>;
}

export interface CookieLike {
  name: string;
  value: string;
  domain?: string;
  path?: string;
}

const DEFAULT_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function splitSetCookieHeader(raw: string | null): string[] {
  if (!raw) return [];
  // Commas inside Expires dates are not followed by `name=`, so this is safe.
  return raw.split(/,(?=\s*[^;,=\s]+=)/);
}

/** Domain/path-aware cookie jar (port of the reference CookieJar). */
export class CookieJar {
  readonly #cookies = new Map<string, CookieLike & { domain?: string; path: string }>();

  constructor(initialHeader?: string) {
    if (initialHeader) this.addCookieHeader(initialHeader);
  }

  set(cookie: CookieLike): void {
    const domain = cookie.domain?.replace(/^\./, "").toLowerCase();
    const path = cookie.path || "/";
    const key = `${cookie.name}|${domain ?? ""}|${path}`;
    this.#cookies.set(key, { name: cookie.name, value: cookie.value, path, ...(domain ? { domain } : {}) });
  }

  absorb(cookies: CookieLike[]): void {
    for (const cookie of cookies) {
      if (!cookie.name) continue;
      this.set(cookie);
    }
  }

  addCookieHeader(header: string): void {
    const cleaned = header.replace(/^cookie:\s*/i, "");
    for (const part of cleaned.split(/;\s*/)) {
      const index = part.indexOf("=");
      if (index <= 0) continue;
      const name = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (name) this.set({ name, value });
    }
  }

  addSetCookieHeaders(headers: Headers, requestUrl?: string): void {
    const custom = headers as unknown as { getSetCookie?: () => string[] };
    const list =
      typeof custom.getSetCookie === "function" ? custom.getSetCookie() : splitSetCookieHeader(headers.get("set-cookie"));
    // Host-only cookies (no Domain attribute) are scoped to the response host —
    // never stored domain-less, where header() would send them to every origin.
    let hostOnlyDomain: string | undefined;
    if (requestUrl) {
      try {
        hostOnlyDomain = new URL(requestUrl).hostname.toLowerCase();
      } catch {
        hostOnlyDomain = undefined;
      }
    }
    for (const raw of list) this.addSetCookie(raw, hostOnlyDomain);
  }

  addSetCookie(raw: string, hostOnlyDomain?: string): void {
    const segments = raw.split(";");
    const first = segments.shift();
    if (!first) return;
    const index = first.indexOf("=");
    if (index <= 0) return;

    const cookie: CookieLike = {
      name: first.slice(0, index).trim(),
      value: first.slice(index + 1).trim(),
    };

    for (const segment of segments) {
      const eq = segment.indexOf("=");
      const key = (eq >= 0 ? segment.slice(0, eq) : segment).trim().toLowerCase();
      const value = eq >= 0 ? segment.slice(eq + 1).trim() : "";
      if (key === "domain" && value) cookie.domain = value;
      else if (key === "path" && value) cookie.path = value;
    }
    if (!cookie.domain && hostOnlyDomain) cookie.domain = hostOnlyDomain;

    this.set(cookie);
  }

  header(url: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return ""; // fail closed: never dump the whole jar at an unparseable URL
    }

    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname || "/";

    return [...this.#cookies.values()]
      .filter((cookie) => {
        if (cookie.domain) {
          const domain = cookie.domain;
          if (host !== domain && !host.endsWith(`.${domain}`)) return false;
        }
        if (cookie.path && !path.startsWith(cookie.path)) return false;
        return true;
      })
      .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
  }
}

/**
 * Bun-fetch fetcher: browser-like headers, per-request timeout, domain/path cookie jar.
 * Cloudflare handling lives in ResilientFetcher (net-resilient.ts) on top of this.
 */
export class FetchFetcher implements Fetcher {
  readonly #userAgent: string;
  readonly #timeoutMs: number;
  readonly #extraHeaders: Record<string, string>;
  readonly #jar = new CookieJar();

  constructor(opts?: { userAgent?: string; timeoutMs?: number; headers?: Record<string, string> }) {
    this.#userAgent = opts?.userAgent ?? DEFAULT_UA;
    this.#timeoutMs = opts?.timeoutMs ?? 30_000;
    this.#extraHeaders = opts?.headers ?? {};
  }

  /** Merge cookies harvested elsewhere (e.g. by the browser solver) into the jar. */
  absorbCookies(cookies: CookieLike[]): void {
    this.#jar.absorb(cookies);
  }

  get(url: string): Promise<PageData> {
    return this.#request(url, { method: "GET" });
  }

  post(url: string, body: string, contentType?: string): Promise<PageData> {
    return this.#request(url, {
      method: "POST",
      body,
      headers: {
        "content-type": contentType ?? "application/x-www-form-urlencoded; charset=UTF-8",
        "x-requested-with": "XMLHttpRequest",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
      },
    });
  }

  async #request(url: string, init: { method: string; body?: string; headers?: Record<string, string> }): Promise<PageData> {
    try {
      const origin = new URL(url).origin;
      const headers: Record<string, string> = {
        "user-agent": this.#userAgent,
        accept: DEFAULT_ACCEPT,
        "accept-language": "en-US,en;q=0.9",
        referer: `${origin}/`,
        ...this.#extraHeaders,
        ...init.headers,
      };
      const cookie = this.#jar.header(url);
      if (cookie) headers.cookie = cookie;

      const response = await fetch(url, {
        method: init.method,
        body: init.body,
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      const html = await response.text();
      this.#jar.addSetCookieHeaders(response.headers, response.url || url);

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key.toLowerCase()] = value;
      });
      return { status: response.status, finalUrl: response.url || url, html, headers: responseHeaders };
    } catch (cause) {
      if (cause instanceof NetworkError) throw cause;
      throw new NetworkError(`fetch failed for ${url}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
}
