import { expect, test } from "bun:test";
import { luciferProvider } from "../src/index";

test("declares all five capabilities and lucifer identity", () => {
  expect(luciferProvider.id).toBe("lucifer-donghua");
  expect(luciferProvider.name).toBe("Lucifer Donghua");
  for (const cap of ["SEARCH", "FEEDS", "DETAILS", "PLAYABLES", "RESOLVE"] as const) {
    expect(luciferProvider.capabilities.has(cap)).toBe(true);
  }
});

test("search matches by substring, empty page 2", async () => {
  const hits = await luciferProvider.search!("great ruler", 1);
  expect(hits).toHaveLength(1);
  expect(hits[0]?.name).toMatch(/Great Ruler/);
  expect(await luciferProvider.search!("great ruler", 2)).toEqual([]);
  expect(await luciferProvider.search!("no such show", 1)).toEqual([]);
});

test("feeds/feed return the five spec shelves", async () => {
  const feeds = await luciferProvider.feeds!();
  expect(feeds.map((f) => f.id)).toEqual([
    "latest-release",
    "popular-today",
    "top-movies",
    "completed",
    "recommendation",
  ]);
  const latest = await luciferProvider.feed!("latest-release", 1);
  expect(latest.length).toBeGreaterThan(0);
  expect(await luciferProvider.feed!("top-movies", 1)).toEqual([]);
});

test("playables(ref) returns sorted fixture episodes with verbatim URLs", async () => {
  const hits = await luciferProvider.search!("great ruler", 1);
  const eps = await luciferProvider.playables!(hits[0]!.externalId);
  expect(eps.map((e) => e.number)).toEqual([1, 2, 3]);
  // Verbatim site URL (including the site's own "subtilte" typo) — never synthesized.
  expect(eps[2]?.externalRef).toContain("-subtilte/");
});

test("details(ref) returns the title; unknown ref throws", async () => {
  const hits = await luciferProvider.search!("martial universe", 1);
  const details = await luciferProvider.details!(hits[0]!.externalId);
  expect(details.name).toMatch(/Martial Universe/);
  await expect(luciferProvider.details!("https://nope.example/")).rejects.toThrow(/unknown fixture ref/);
});

test("resolve returns ordered candidates: media first, mirror second", async () => {
  const streams = await luciferProvider.resolve!("https://luciferdonghua.in/whatever-episode-1/");
  expect(streams[0]?.provider).toBe("dailymotion");
  expect(streams[1]?.serverName).toBe("ADS FREE");
});
