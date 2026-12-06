/** Browser solver: drives a real Chromium through playwright-extra + stealth. Used only when fast fetch is challenged. Ported from the reference core. */

import { looksLikeChallenge } from "./challenge";
import type { CookieLike, PageData } from "./net";

export type { CookieLike } from "./net";

export interface BrowserSolver {
  solve(url: string): Promise<PageData>;
  cookies(): CookieLike[];
  close?(): Promise<void>;
}

export interface BrowserFetcherOptions {
  userAgent?: string;
  timeoutMs?: number;
  headless?: boolean;
  log?: (message: string) => void;
  /** Test seam: inject a fake launcher instead of playwright-extra. Production code never sets this. */
  launchBrowser?: () => Promise<unknown>;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class BrowserFetcher implements BrowserSolver {
  readonly #userAgent: string;
  readonly #timeoutMs: number;
  readonly #headless: boolean;
  readonly #log: (message: string) => void;
  readonly #launchBrowser: (() => Promise<unknown>) | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  #browser: any = null;
  #browserPromise: Promise<unknown> | null = null;
  #stealthApplied = false;
  #cookies: CookieLike[] = [];

  constructor(opts?: BrowserFetcherOptions) {
    this.#userAgent = opts?.userAgent ?? DEFAULT_UA;
    this.#timeoutMs = opts?.timeoutMs ?? 30_000;
    this.#headless = opts?.headless ?? true;
    this.#log = opts?.log ?? (() => {});
    this.#launchBrowser = opts?.launchBrowser;
  }

  cookies(): CookieLike[] {
    return [...this.#cookies];
  }

  async #ensureBrowser(): Promise<unknown> {
    if (this.#browser) return this.#browser;
    // Memoize the in-flight launch: concurrent solves share ONE browser process.
    this.#browserPromise ??= this.#launchOnce().catch((cause: unknown) => {
      this.#browserPromise = null; // allow a later retry after a failed launch
      throw cause;
    });
    return this.#browserPromise;
  }

  async #launchOnce(): Promise<unknown> {
    if (this.#launchBrowser) {
      this.#browser = await this.#launchBrowser();
      return this.#browser;
    }

    let module: Record<string, unknown>;
    try {
      module = (await import("playwright-extra")) as Record<string, unknown>;
    } catch {
      throw new Error(
        "Browser provider needs playwright-extra. Run: bun add playwright playwright-extra puppeteer-extra-plugin-stealth",
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chromium: any = module.chromium ?? (module.default as { chromium?: unknown } | undefined)?.chromium;
    if (!chromium) throw new Error("playwright-extra did not expose chromium");

    if (!this.#stealthApplied) {
      try {
        const stealthModule = (await import("puppeteer-extra-plugin-stealth")) as Record<string, unknown>;
        const StealthPlugin = (stealthModule.default ?? stealthModule) as () => unknown;
        chromium.use(StealthPlugin());
      } catch (error) {
        this.#log(`[browser] stealth plugin unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.#stealthApplied = true;
    }

    this.#browser = await this.#launch(chromium);
    return this.#browser;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async #launch(chromium: any): Promise<unknown> {
    const baseOptions = {
      headless: this.#headless,
      args: ["--disable-blink-features=AutomationControlled"],
    };

    const channel = process.env.PLAYWRIGHT_CHANNEL;
    if (channel) return chromium.launch({ ...baseOptions, channel });

    // Prefer a real, locally installed Chrome: stealth works better and it
    // avoids downloading a separate bundled Chromium.
    try {
      return await chromium.launch({ ...baseOptions, channel: "chrome" });
    } catch (error) {
      this.#log(
        `[browser] system Chrome unavailable (${error instanceof Error ? error.message.split("\n")[0] : String(error)}); trying bundled Chromium`,
      );
    }

    try {
      return await chromium.launch(baseOptions);
    } catch (error) {
      throw new Error(
        `Could not launch a browser. Install Chrome or run: bunx playwright install chromium\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async solve(url: string): Promise<PageData> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const browser: any = await this.#ensureBrowser();
    const context = await browser.newContext({
      userAgent: this.#userAgent,
      locale: "en-US",
      viewport: { width: 1366, height: 900 },
      timezoneId: "America/New_York",
      extraHTTPHeaders: { "accept-language": "en-US,en;q=0.9" },
    });

    try {
      const page = await context.newPage();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let response: any = null;
      try {
        response = await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: this.#timeoutMs,
          referer: new URL(url).origin + "/",
        });
      } catch (error) {
        this.#log(`[browser] navigation warning: ${error instanceof Error ? error.message : String(error)}`);
      }

      await this.#waitUntilClear(page);

      try {
        await page.waitForLoadState("networkidle", { timeout: 8_000 });
      } catch {
        // Long-polling pages never go idle; the DOM is good enough.
      }

      const html = (await page.content()) as string;
      const finalUrl = (page.url() as string) || url;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawCookies = (await context.cookies()) as any[];
      this.#cookies = rawCookies.map((cookie) => ({
        name: cookie.name as string,
        value: cookie.value as string,
        ...(cookie.domain ? { domain: cookie.domain as string } : {}),
        ...(cookie.path ? { path: cookie.path as string } : {}),
      }));

      return { status: response?.status() ?? 200, finalUrl, html, headers: {}, rendered: true };
    } finally {
      await context.close().catch(() => {});
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async #waitUntilClear(page: any): Promise<void> {
    const deadline = Date.now() + Math.min(this.#timeoutMs, 30_000);
    while (Date.now() < deadline) {
      const [title, html] = await Promise.all([
        page.title().catch(() => ""),
        page.content().catch(() => ""),
      ]);
      if (!looksLikeChallenge(`${title}\n${html}`)) return;
      await sleep(1_500);
    }
  }

  async close(): Promise<void> {
    // Await any in-flight launch first — otherwise a browser that finishes
    // launching after close() would leak forever.
    if (this.#browserPromise) {
      await this.#browserPromise.catch(() => {});
      this.#browserPromise = null;
    }
    if (!this.#browser) return;
    const browser = this.#browser;
    this.#browser = null;
    await browser.close().catch(() => {});
  }
}
