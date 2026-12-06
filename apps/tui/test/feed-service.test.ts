import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import { openDb, runMigrations, FeedCacheRepo, TitleRepo } from "@tui-stream/storage";
import { FeedService } from "../src/services/feed";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function fakeProvider(over: Partial<Provider>): Provider {
  return {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["FEEDS"]),
    feeds: async () => [{ id: "latest-release", title: "Latest Release" }],
    feed: async () => [
      { kind: "anime", name: "Feed Show", externalId: "https://x/feed-show", latestEpisodeLabel: "Ep 12" },
    ],
    ...over,
  };
}

function setup(provider: Provider) {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-feed-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const feedCache = new FeedCacheRepo(db);
  const service = new FeedService({
    aggregator: new Aggregator(new Registry([{ provider, priority: 1, enabled: true }])),
    titles,
    feedCache,
    providerId: "lucifer-donghua",
    now: () => NOW,
  });
  return { service, titles, feedCache };
}

test("missing cache → awaits refresh, upserts titles, returns rows; second call within TTL makes no provider call", async () => {
  let feedCalls = 0;
  const counting = fakeProvider({
    feed: async () => {
      feedCalls++;
      return [{ kind: "anime", name: "Feed Show", externalId: "https://x/feed-show" }];
    },
  });
  const { service, titles } = setup(counting);

  const first = await service.getItems("latest-release");
  expect(first.stale).toBe(false);
  expect(first.items.map((r) => r.name)).toEqual(["Feed Show"]);
  expect(titles.list()).toHaveLength(1);

  const second = await service.getItems("latest-release");
  expect(second.stale).toBe(false);
  expect(second.items).toHaveLength(1);
  expect(feedCalls).toBe(1);
});

test("stale cache → returns cached rows immediately with stale=true and refreshes in background", async () => {
  let feedCalls = 0;
  const counting = fakeProvider({
    feed: async () => {
      feedCalls++;
      return [{ kind: "anime", name: "Feed Show", externalId: "https://x/feed-show" }];
    },
  });
  const { service, feedCache } = setup(counting);
  // Seed an expired cache + matching title row via a first fetch, then backdate the stamp.
  await service.getItems("latest-release");
  feedCache.set("lucifer-donghua", "latest-release", 1, feedCache.get("lucifer-donghua", "latest-release", 1)?.payload ?? "[]", 1800, iso(NOW - 2 * 3_600_000));

  const view = await service.getItems("latest-release");
  expect(view.stale).toBe(true);
  expect(view.items).toHaveLength(1);

  // Background refresh completes asynchronously; give it a tick.
  await new Promise((r) => setTimeout(r, 30));
  expect(feedCalls).toBe(2);
  const fresh = await service.getItems("latest-release");
  expect(fresh.stale).toBe(false);
});

test("listFeeds flattens aggregator specs", async () => {
  const { service } = setup(fakeProvider({}));
  const { specs, errors } = await service.listFeeds();
  expect(errors).toEqual([]);
  expect(specs.map((s) => s.id)).toEqual(["latest-release"]);
});
