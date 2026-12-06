import { expect, test } from "bun:test";
import { ChallengeFailedError } from "../src/errors";
import { FetchFetcher, type PageData } from "../src/net";
import { BrowserFetcher, type BrowserSolver, type CookieLike } from "../src/net-browser";
import { ResilientFetcher } from "../src/net-resilient";

const CHALLENGE_HTML = "<html><head><title>Just a moment...</title></head><body>cf-chl</body></html>";

async function serveFixture() {
  let protectedHits = 0;
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const cookie = req.headers.get("cookie") ?? "";
      const cleared = cookie.includes("cf_clearance=Good");
      if (url.pathname === "/open") return new Response("open content");
      if (url.pathname === "/protected") {
        protectedHits++;
        return cleared ? new Response("real content") : new Response(CHALLENGE_HTML, { status: 403 });
      }
      if (url.pathname === "/form") {
        return cleared
          ? req.text().then((body) => new Response(body))
          : new Response(CHALLENGE_HTML, { status: 403 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, base: `http://127.0.0.1:${server.port}`, hits: () => protectedHits };
}

class FakeSolver implements BrowserSolver {
  calls = 0;
  constructor(
    private readonly domain: string,
    private readonly mode: "warm" | "clear-page" | "never",
  ) {}
  async solve(url: string): Promise<PageData> {
    this.calls++;
    if (this.mode === "clear-page") {
      return { status: 200, finalUrl: url, html: "browser content", headers: {}, rendered: true };
    }
    return { status: 403, finalUrl: url, html: CHALLENGE_HTML, headers: {}, rendered: true };
  }
  cookies(): CookieLike[] {
    return this.mode === "never" ? [] : [{ name: "cf_clearance", value: "Good", domain: this.domain, path: "/" }];
  }
}

const instant = async () => {};

function resilient(base: string, solver: BrowserSolver | null, opts?: { retries?: number; forceBrowser?: boolean }) {
  return new ResilientFetcher(new FetchFetcher(), solver, { sleep: instant, ...opts });
}

test("GET challenged → solver warms cookie → fetch retry succeeds with real content", async () => {
  const { server, base } = await serveFixture();
  try {
    const solver = new FakeSolver(new URL(base).hostname, "warm");
    const fetcher = resilient(base, solver);
    const page = await fetcher.get(`${base}/protected`);
    expect(page.html).toBe("real content");
    expect(solver.calls).toBe(1);
  } finally {
    server.stop(true);
  }
});

test("GET challenged → solver returns a clear page → that page is returned", async () => {
  const { server, base } = await serveFixture();
  try {
    const solver = new FakeSolver(new URL(base).hostname, "clear-page");
    const page = await resilient(base, solver).get(`${base}/protected`);
    expect(page.html).toBe("browser content");
    expect(solver.calls).toBe(1);
  } finally {
    server.stop(true);
  }
});

test("GET challenged and solver never clears → ChallengeFailedError after retries", async () => {
  const { server, base } = await serveFixture();
  try {
    const solver = new FakeSolver(new URL(base).hostname, "never");
    const fetcher = resilient(base, solver, { retries: 2 });
    await expect(fetcher.get(`${base}/protected`)).rejects.toBeInstanceOf(ChallengeFailedError);
    expect(solver.calls).toBeGreaterThan(0);
  } finally {
    server.stop(true);
  }
});

test("POST challenged → solver warms cookies → retried POST returns body", async () => {
  const { server, base } = await serveFixture();
  try {
    const solver = new FakeSolver(new URL(base).hostname, "warm");
    const fetcher = resilient(base, solver);
    const page = await fetcher.post!(`${base}/form`, "q=hello");
    expect(page.html).toBe("q=hello");
  } finally {
    server.stop(true);
  }
});

test("no challenge → solver never called (fast path)", async () => {
  const { server, base } = await serveFixture();
  try {
    const solver = new FakeSolver(new URL(base).hostname, "warm");
    const page = await resilient(base, solver).get(`${base}/open`);
    expect(page.html).toBe("open content");
    expect(solver.calls).toBe(0);
  } finally {
    server.stop(true);
  }
});

test("forceBrowser with null solver → ChallengeFailedError without any fetch", async () => {
  const { server, base, hits } = await serveFixture();
  try {
    const fetcher = resilient(base, null, { forceBrowser: true });
    await expect(fetcher.get(`${base}/protected`)).rejects.toBeInstanceOf(ChallengeFailedError);
    expect(hits()).toBe(0);
  } finally {
    server.stop(true);
  }
});

test("BrowserFetcher exports a solver shape without launching anything on construction", () => {
  const browser = new BrowserFetcher();
  expect(typeof browser.solve).toBe("function");
  expect(browser.cookies()).toEqual([]);
});
