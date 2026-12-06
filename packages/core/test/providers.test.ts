import { expect, test } from "bun:test";
import {
  crawlNeighbourhood,
  dedupeEpisodes,
  episodeNumber,
  extractGenericEpisodeLinks,
  extractMirrorOptions,
  extractNextUrl,
  extractPrevUrl,
  sortEpisodes,
} from "../src/providers/episodes";
import { absolutize, attr, stripTags } from "../src/providers/html";
import { extractMediaLinks, mergeStreamCandidates } from "../src/providers/media";
import { parseLiveSearchResults, parseWordPressSearch } from "../src/providers/search";
import { parseHomeSections } from "../src/providers/home";
import { looksLikeChallenge } from "../src/challenge";
import type { Fetcher, PageData } from "../src/net";

test("html helpers: stripTags decodes entities, attr reads quoted/unquoted, absolutize resolves", () => {
  expect(stripTags("<p>Hello &amp; <b>World</b></p>")).toBe("Hello & World");
  expect(attr('<a href="https://x/1" title=\'Hi\'>', "title")).toBe("Hi");
  expect(attr("<a href=/rel>", "href")).toBe("/rel");
  expect(absolutize("/ep-1", "https://x/a/b")).toBe("https://x/ep-1");
  expect(absolutize("#frag", "https://x/")).toBeNull();
});

test("episodeNumber parses labels and urls", () => {
  expect(episodeNumber("Ep 03", "https://x/")).toBe(3);
  expect(episodeNumber("", "https://x/the-great-ruler-episode-52-subtilte/")).toBe(52);
  expect(episodeNumber("12", "https://x/")).toBe(12);
  expect(episodeNumber("Special", "https://x/watch")).toBeUndefined();
});

test("extractGenericEpisodeLinks finds episode links, skips share hosts, dedupes", () => {
  const html = `
    <a href="/show-episode-2-subtitle/">Episode 2</a>
    <a href="https://luciferdonghua.in/show-episode-1-subtitle/">Episode 1</a>
    <a href="https://luciferdonghua.in/show-episode-1-subtitle/">dup</a>
    <a href="https://www.facebook.com/sharer?u=episode-9">share</a>
    <a href="/about/">About</a>`;
  const eps = extractGenericEpisodeLinks(html, "https://luciferdonghua.in/");
  expect(eps.map((e) => e.number)).toEqual([2, 1]); // extraction order (sort applied by callers)
  expect(eps[0]?.externalRef).toBe("https://luciferdonghua.in/show-episode-2-subtitle/");
});

test("dedupeEpisodes + sortEpisodes: dedupe by normalized url, unnumbered last, stable", () => {
  const eps = dedupeEpisodes([
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
    { externalRef: "https://x/ep-2", label: "2", number: 2 },
    { externalRef: "https://x/special", label: "Special" },
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
  ]);
  expect(sortEpisodes(eps).map((e) => e.label)).toEqual(["1", "2", "Special"]);
});

test("dedupeEpisodes keeps same-URL rows with different numbers (range-entry expansions)", () => {
  const eps = dedupeEpisodes([
    { externalRef: "https://x/ep-1-3/#ep1", label: "1", number: 1 },
    { externalRef: "https://x/ep-1-3/#ep2", label: "2", number: 2 },
    { externalRef: "https://x/ep-1-3/#ep3", label: "3", number: 3 },
    { externalRef: "https://x/ep-1-3/#ep1", label: "1", number: 1 },
  ]);
  expect(sortEpisodes(eps).map((e) => e.number)).toEqual([1, 2, 3]);
});

test("extractMirrorOptions reads the mirror select with absolutized urls", () => {
  const html = `<select class="mirror" name="mirror">
      <option value="https://luciferdonghua.in/v/1/">Server A</option>
      <option value="/v/2/">ADS FREE</option>
    </select>
    <select class="unrelated"><option value="https://x/no">No</option></select>`;
  const servers = extractMirrorOptions(html, "https://luciferdonghua.in/watch/ep-1/");
  expect(servers).toEqual([
    { name: "Server A", url: "https://luciferdonghua.in/v/1/" },
    { name: "ADS FREE", url: "https://luciferdonghua.in/v/2/" },
  ]);
});

test("extractNextUrl/PrevUrl honour rel and class markers", () => {
  const html = `<link rel="next" href="/ep-2/"><a class="episode-prev" href="/ep-0/">prev</a>`;
  expect(extractNextUrl(html, "https://x/")).toBe("https://x/ep-2/");
  expect(extractPrevUrl(html, "https://x/")).toBe("https://x/ep-0/");
});

test("extractMediaLinks: dailymotion data-video script → geo player candidate; dedupe via merge", () => {
  const html = `
    <script src="https://geo.dailymotion.com/player/xcj74.js" data-video="k1Gv7iBW1oYBBhzXTSi"></script>
    <iframe src="https://geo.dailymotion.com/player/xcj74.html?video=k1Gv7iBW1oYBBhzXTSi"></iframe>
    <iframe src="https://example.com/ad.html"></iframe>`;
  const links = extractMediaLinks(html, "https://luciferdonghua.in/ep-35/");
  expect(links).toHaveLength(1);
  expect(links[0]?.provider).toBe("dailymotion");
  expect(links[0]?.url).toContain("geo.dailymotion.com/player/xcj74.html?video=k1Gv7iBW1oYBBhzXTSi");
  expect(mergeStreamCandidates(links, links)).toHaveLength(1);
});

test("parseLiveSearchResults maps groups: genres split, latest verbatim, poster resized, kind mapped", () => {
  const payload = {
    anime: [
      {
        all: [
          {
            ID: 1,
            post_title: "The Great Ruler Season 2 (2026)",
            post_link: "https://luciferdonghua.in/anime/the-great-ruler-season-2/",
            post_image: "https://i0.wp.com/img/p.webp?resize=56,80",
            post_genres: "Action, Fantasy, Romance",
            post_type: "TV",
            post_latest: "50 [102] [4K]",
          },
        ],
      },
    ],
  };
  const results = parseLiveSearchResults(payload, "https://luciferdonghua.in");
  expect(results).toHaveLength(1);
  expect(results[0]?.kind).toBe("anime");
  expect(results[0]?.genres).toEqual(["Action", "Fantasy", "Romance"]);
  expect(results[0]?.latestEpisodeLabel).toBe("50 [102] [4K]");
  expect(results[0]?.poster).toContain("resize=247,350");
  expect(results[0]?.externalId).toBe("https://luciferdonghua.in/anime/the-great-ruler-season-2/");
});

test("parseWordPressSearch: non-array → [], junk items skipped, subtype mapped", () => {
  expect(parseWordPressSearch({ nope: true }, "https://x")).toEqual([]);
  const results = parseWordPressSearch(
    [
      { id: 5, title: "Some Show", url: "https://x/anime/some/", subtype: "anime" },
      { title: "", url: "https://x/skip" },
      { title: "No URL" },
      "junk",
    ],
    "https://x",
  );
  expect(results).toHaveLength(1);
  expect(results[0]?.kind).toBe("anime");
  expect(results[0]?.externalId).toBe("https://x/anime/some/");
});

test("parseHomeSections: allowlisted headings only, items capped, badge/kind captured", () => {
  const card = (slug: string, badge: string, kind: string) => `
    <a itemprop="url" href="https://luciferdonghua.in/anime/${slug}/" title="Title ${slug}">
      <img src="https://img/${slug}.webp">
      <span class="epx"><i class="s"></i> ${badge}</span><div class="typez">${kind}</div>
    </a>`;
  const html = `<h2>Popular Today</h2>${card("a", "Ep 12", "TV")}${card("b", "Ep 3", "ONA")}
    <h3>Random Heading</h3>${card("c", "Ep 1", "TV")}
    <h3>Top Movies</h3>${card("d", "", "MOVIE")}`;
  const sections = parseHomeSections(html, "https://luciferdonghua.in");
  expect(sections.map((s) => s.title)).toEqual(["Popular Today", "Top Movies"]);
  expect(sections[0]?.items).toHaveLength(2);
  expect(sections[0]?.items[0]?.badge).toContain("Ep 12");
  expect(sections[1]?.items[0]?.kind).toBe("MOVIE");
});

test("looksLikeChallenge detects CF pages and passes normal content", () => {
  expect(looksLikeChallenge("<html><head><title>Just a moment...</title></head>")).toBe(true);
  expect(looksLikeChallenge('<form id="challenge-form">x</form>')).toBe(true);
  expect(looksLikeChallenge("<html><head><title>Episode 35</title></head><body>watch</body></html>", 200)).toBe(false);
});

test("crawlNeighbourhood walks next links and stops at maxPages", async () => {
  const pages = new Map<string, string>([
    ["https://x/ep-1/", '<a rel="next" href="https://x/ep-2/">n</a>'],
    ["https://x/ep-2/", '<a rel="next" href="https://x/ep-3/">n</a>'],
    ["https://x/ep-3/", '<a rel="next" href="https://x/ep-4/">n</a>'],
    ["https://x/ep-4/", "end"],
  ]);
  let fetched = 0;
  const fetcher: Fetcher = {
    async get(url: string): Promise<PageData> {
      fetched++;
      return { status: 200, finalUrl: url, html: pages.get(url) ?? "", headers: {} };
    },
  };
  const eps = await crawlNeighbourhood(fetcher, "https://x/ep-1/", { maxPages: 3 });
  expect(fetched).toBe(3);
  // Ep 4 appears as a generic link on ep3's page even though it is never fetched (maxPages bound).
  expect(eps.map((e) => e.number)).toEqual([1, 2, 3, 4]);
});
