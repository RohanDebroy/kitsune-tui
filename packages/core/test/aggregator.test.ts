import { expect, test } from "bun:test";
import type { FeedSpec, TitleDTO } from "../src/domain";
import { ProviderTimeoutError } from "../src/errors";
import { Registry } from "../src/registry";
import { Aggregator } from "../src/aggregator";
import type { Provider } from "../src/provider";

const dto = (name: string): TitleDTO => ({ kind: "anime", name, externalId: `https://x/${name}` });

function fakeProvider(over: Partial<Provider>): Provider {
  return {
    id: "fake",
    name: "fake",
    kinds: new Set(["anime"]),
    capabilities: new Set(["SEARCH"]),
    ...over,
  };
}

test("search returns partial results, typed timeout for slow, error for broken, skips incapable", async () => {
  let nosearchCalled = false;
  const fast = fakeProvider({ id: "fast", search: async () => [dto("Fast Show")] });
  const slow = fakeProvider({
    id: "slow",
    search: () => new Promise<TitleDTO[]>((resolve) => setTimeout(() => resolve([dto("Slow Show")]), 60)),
  });
  const broken = fakeProvider({
    id: "broken",
    search: async () => {
      throw new Error("boom");
    },
  });
  const nosearch = fakeProvider({
    id: "nosearch",
    capabilities: new Set(["FEEDS"]),
    search: async () => {
      nosearchCalled = true;
      return [dto("Should Not Appear")];
    },
  });
  const registry = new Registry([
    { provider: fast, priority: 10, enabled: true },
    { provider: slow, priority: 20, enabled: true },
    { provider: broken, priority: 30, enabled: true },
    { provider: nosearch, priority: 1, enabled: true },
  ]);
  const aggregator = new Aggregator(registry, { timeoutMs: 20 });

  const outcome = await aggregator.search("show", 1);
  expect(outcome.titles.map((t) => t.providerId)).toEqual(["fast"]);
  expect(outcome.titles[0]?.dto.name).toBe("Fast Show");

  const byId = new Map(outcome.errors.map((e) => [e.providerId, e.error]));
  expect(byId.get("slow")).toBeInstanceOf(ProviderTimeoutError);
  expect(byId.get("broken")?.message).toBe("boom");
  expect(nosearchCalled).toBe(false);
});

test("feeds aggregates specs across FEEDS-capable providers and collects errors", async () => {
  const specs: FeedSpec[] = [{ id: "latest-release", title: "Latest Release" }];
  const feeds = fakeProvider({ id: "feeds", capabilities: new Set(["FEEDS"]), feeds: async () => specs });
  const broken = fakeProvider({
    id: "badfeeds",
    capabilities: new Set(["FEEDS"]),
    feeds: async () => {
      throw new Error("nope");
    },
  });
  const searchOnly = fakeProvider({ id: "searchonly", capabilities: new Set(["SEARCH"]) });
  const registry = new Registry([
    { provider: feeds, priority: 10, enabled: true },
    { provider: broken, priority: 20, enabled: true },
    { provider: searchOnly, priority: 1, enabled: true },
  ]);

  const outcome = await new Aggregator(registry).feeds();
  expect(outcome.specs).toEqual([{ providerId: "feeds", spec: specs[0]! }]);
  expect(outcome.errors.map((e) => e.providerId)).toEqual(["badfeeds"]);
});
