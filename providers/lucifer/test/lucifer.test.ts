import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Fetcher, PageData } from "@tui-stream/core";
import { createLuciferProvider } from "../src/lucifer";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const ORIGIN = "https://luciferdonghua.in";
const EP35 = `${ORIGIN}/the-great-ruler-da-zhuzai-episode-35-subtitle/`;
const EP52 = `${ORIGIN}/the-great-ruler-da-zhuzai-episode-52-subtilte/`;
const HUB = `${ORIGIN}/anime/the-great-ruler-2023/`;

interface Route {
  method: "GET" | "POST";
  match: (url: string, body?: string) => boolean;
  page: PageData;
}

function page(url: string, html: string, status = 200): PageData {
  return { status, finalUrl: url, html, headers: {} };
}

class FakeFetcher implements Fetcher {
  calls: { method: string; url: string; body?: string }[] = [];
  constructor(private readonly routes: Route[]) {}
  async get(url: string): Promise<PageData> {
    this.calls.push({ method: "GET", url });
    const route = this.routes.find((r) => r.method === "GET" && r.match(url));
    return route ? route.page : page(url, "", 404);
  }
  async post(url: string, body: string): Promise<PageData> {
    this.calls.push({ method: "POST", url, body });
    const route = this.routes.find((r) => r.method === "POST" && r.match(url, body));
    return route ? route.page : page(url, "", 404);
  }
}

function standardRoutes(overrides?: { ajaxStatus?: number }): Route[] {
  return [
    {
      method: "POST",
      match: (url, body) => url.includes("/wp-admin/admin-ajax.php") && (body ?? "").includes("ts_ac_do_search"),
      page: page(`${ORIGIN}/wp-admin/admin-ajax.php`, fixture("live-search.json"), overrides?.ajaxStatus ?? 200),
    },
    {
      method: "GET",
      match: (url) => url.includes("/wp-json/wp/v2/search"),
      page: page(`${ORIGIN}/wp-json/wp/v2/search`, fixture("wp-search.json")),
    },
    {
      method: "GET",
      match: (url) => url === `${ORIGIN}/` || url === `${ORIGIN}`,
      page: page(`${ORIGIN}/`, fixture("home-page.html")),
    },
    {
      method: "GET",
      match: (url) => url.startsWith(`${ORIGIN}/?s=`),
      page: page(`${ORIGIN}/?s=great+ruler`, fixture("home-page.html")),
    },
    {
      method: "GET",
      match: (url) => url === EP35 || url === EP52,
      page: page(EP35, fixture("episode-page.html")),
    },
    {
      method: "GET",
      match: (url) => url === HUB,
      page: page(HUB, fixture("hub-page.html")),
    },
  ];
}

function provider(routes = standardRoutes()) {
  const fetcher = new FakeFetcher(routes);
  return { fetcher, provider: createLuciferProvider(fetcher) };
}

test("identity + capabilities unchanged", () => {
  const { provider: p } = provider();
  expect(p.id).toBe("lucifer-donghua");
  for (const cap of ["SEARCH", "FEEDS", "DETAILS", "PLAYABLES", "RESOLVE"] as const) {
    expect(p.capabilities.has(cap)).toBe(true);
  }
});

test("search page 1 uses live AJAX: genres, verbatim latest, resized poster, externalId", async () => {
  const { fetcher, provider: p } = provider();
  const results = await p.search!("great ruler", 1);
  expect(results).toHaveLength(2);
  expect(results[0]?.name).toBe("The Great Ruler [Da Zhuzai] (2023)");
  expect(results[0]?.externalId).toBe(HUB);
  expect(results[0]?.genres).toContain("Action");
  expect(results[0]?.latestEpisodeLabel).toBe("52");
  expect(results[0]?.poster).toContain("resize=247,350");
  expect(results[1]?.latestEpisodeLabel).toBe("50 [102] [4K]");
  expect(fetcher.calls.some((c) => c.method === "POST")).toBe(true);
});

test("search page 2 uses WP REST (no AJAX call)", async () => {
  const { fetcher, provider: p } = provider();
  const results = await p.search!("great ruler", 2);
  expect(results.map((r) => r.name)).toContain("Dubu Xiaoyao");
  expect(fetcher.calls.some((c) => c.method === "POST")).toBe(false);
  expect(fetcher.calls.some((c) => c.url.includes("/wp-json/wp/v2/search"))).toBe(true);
});

test("search falls back to REST when AJAX fails", async () => {
  const { provider: p } = provider(standardRoutes({ ajaxStatus: 500 }));
  const results = await p.search!("great ruler", 1);
  expect(results.length).toBeGreaterThan(0);
  expect(results[0]?.externalId).toContain("luciferdonghua.in");
});

test("feeds() returns the five spec shelves; feed('latest-release') maps items", async () => {
  const { provider: p } = provider();
  const feeds = await p.feeds!();
  expect(feeds.map((f) => f.id)).toEqual(["popular-today", "latest-release", "top-movies", "completed", "recommendation"]);

  const latest = await p.feed!("latest-release", 1);
  expect(latest.length).toBeGreaterThan(0);
  expect(latest[0]?.poster).toBeTruthy();
  expect(await p.feed!("no-such-feed", 1)).toEqual([]);
});

test("details() from episode page: series title stripped of episode suffix, wp-post-image poster", async () => {
  const { provider: p } = provider();
  const details = await p.details!(EP35);
  expect(details.name).toBe("The Great Ruler [Da Zhuzai]");
  expect(details.externalId).toBe(EP35);
  expect(details.poster).toContain("wp-content/uploads");
});

test("playables() from episode page: full epMap, sorted, verbatim URLs incl. 'subtilte'", async () => {
  const { provider: p } = provider();
  const eps = await p.playables!(EP35);
  // 49 numbered entries (04–52) + the site's single "1 to 3" combined entry, expanded to 3 rows = 52.
  expect(eps).toHaveLength(52);
  const numbers = eps.map((e) => e.number);
  expect(numbers).toEqual([...numbers].sort((a, b) => (a ?? 0) - (b ?? 0)));
  expect(eps.slice(0, 3).map((e) => e.number)).toEqual([1, 2, 3]);
  expect(eps.some((e) => e.label === "1 to 3")).toBe(false);
  const ep52 = eps.find((e) => e.number === 52);
  expect(ep52?.externalRef).toBe(EP52);
});

test("playables() hub fallback: hub page → newest episode → full epMap list", async () => {
  const { provider: p } = provider();
  const eps = await p.playables!(HUB);
  expect(eps.length).toBeGreaterThanOrEqual(50);
  expect(eps.some((e) => e.externalRef === EP52)).toBe(true);
});

test("playables() ep-cards fallback when epMap is absent", async () => {
  const noMap = fixture("episode-page.html").replace(/window\.luciferEpMap[\s\S]*?;\s*<\/script>/, "</script>");
  expect(noMap).not.toContain("luciferEpMap");
  const routes = standardRoutes().map((r) =>
    r.match(EP35) ? { ...r, page: page(EP35, noMap) } : r,
  );
  const { provider: p } = provider(routes);
  const eps = await p.playables!(EP35);
  // Cards (range card expands to 1/2/3, plus 51, 52) + the start episode itself (finish() includes the seed).
  expect(eps.map((e) => e.label)).toEqual(["1", "2", "3", "35", "51", "52"]);
});

test("resolve(): dailymotion candidate first, mirror servers after, deduped", async () => {  const { provider: p } = provider();
  const streams = await p.resolve!(EP35);
  expect(streams[0]?.provider).toBe("dailymotion");
  expect(streams[0]?.url).toContain("geo.dailymotion.com/player/xcj74.html?video=k1Gv7iBW1oYBBhzXTSi");
  const servers = streams.filter((s) => s.serverName !== undefined);
  expect(servers.map((s) => s.serverName)).toContain("ADS FREE");
  const urls = streams.map((s) => s.url);
  expect(new Set(urls).size).toBe(urls.length);
});

test("search REST fallback bounds the ?s= thumbnail enrichment (hanging page cannot eat results)", async () => {
  const hangingFetcher: Fetcher = {
    async post(url: string) {
      return page(url, "", 500);
    },
    async get(url: string) {
      if (url.includes("/wp-json/wp/v2/search")) return page(url, fixture("wp-search.json"));
      if (url.includes("?s=")) return new Promise<PageData>(() => {}); // hangs forever
      return page(url, "", 404);
    },
  };
  const p = createLuciferProvider(hangingFetcher, { enrichmentTimeoutMs: 50 });
  const started = Date.now();
  const results = await p.search!("great ruler", 1);
  expect(results.length).toBe(3);
  expect(Date.now() - started).toBeLessThan(2_000);
});
