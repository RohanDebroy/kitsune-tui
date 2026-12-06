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
  const aggregator = new Aggregator(registry, { timeoutMs: 20, searchTimeoutMs: 20 });

  const outcome = await aggregator.search("show", 1);
  expect(outcome.titles.map((t) => t.providerId)).toEqual(["fast"]);
  expect(outcome.titles[0]?.dto.name).toBe("Fast Show");

  const byId = new Map(outcome.errors.map((e) => [e.providerId, e.error]));
  expect(byId.get("slow")).toBeInstanceOf(ProviderTimeoutError);
  expect(byId.get("broken")?.message).toBe("boom");
  expect(nosearchCalled).toBe(false);
});

test("feeds aggregates specs across FEEDS-capable providers and collects errors", async () => {  const specs: FeedSpec[] = [{ id: "latest-release", title: "Latest Release" }];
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

test("a synchronously-throwing provider is captured as an error and does not poison the process", async () => {
  const syncThrower = fakeProvider({
    id: "syncthrow",
    search() {
      throw new Error("sync boom");
    },
  });
  const good = fakeProvider({ id: "good", search: async () => [dto("Good Show")] });
  const registry = new Registry([
    { provider: syncThrower, priority: 10, enabled: true },
    { provider: good, priority: 20, enabled: true },
  ]);
  const outcome = await new Aggregator(registry, { timeoutMs: 20 }).search("show", 1);
  expect(outcome.titles.map((t) => t.providerId)).toEqual(["good"]);
  expect(outcome.errors).toHaveLength(1);
  expect(outcome.errors[0]?.providerId).toBe("syncthrow");
  expect(outcome.errors[0]?.error.message).toBe("sync boom");
  // Give any orphaned timeout timer time to fire — with the bug, this rejects unhandled and kills the process.
  await new Promise((resolve) => setTimeout(resolve, 60));
});

test("a synchronously-throwing feeds() is captured as an error", async () => {
  const syncThrower = fakeProvider({
    id: "syncthrowfeeds",
    capabilities: new Set(["FEEDS"]),
    feeds() {
      throw new Error("sync feeds boom");
    },
  });
  const registry = new Registry([{ provider: syncThrower, priority: 10, enabled: true }]);
  const outcome = await new Aggregator(registry, { timeoutMs: 20 }).feeds();
  expect(outcome.specs).toEqual([]);
  expect(outcome.errors[0]?.error.message).toBe("sync feeds boom");
  await new Promise((resolve) => setTimeout(resolve, 60));
});

test("a provider fulfilling with a non-array is an error entry, not a crash; good results survive", async () => {
  const liar = fakeProvider({
    id: "liar",
    search: async () => null as unknown as TitleDTO[],
  });
  const good = fakeProvider({ id: "good", search: async () => [dto("Good Show")] });
  const registry = new Registry([
    { provider: liar, priority: 10, enabled: true },
    { provider: good, priority: 20, enabled: true },
  ]);
  const outcome = await new Aggregator(registry).search("show", 1);
  expect(outcome.titles.map((t) => t.providerId)).toEqual(["good"]);
  expect(outcome.errors).toHaveLength(1);
  expect(outcome.errors[0]?.providerId).toBe("liar");
  expect(outcome.errors[0]?.error.message).toMatch(/non-array/);
});

test("feeds fulfilling with a non-array is an error entry, not a crash", async () => {
  const liar = fakeProvider({
    id: "liarfeeds",
    capabilities: new Set(["FEEDS"]),
    feeds: async () => ({} as unknown as FeedSpec[]),
  });
  const registry = new Registry([{ provider: liar, priority: 10, enabled: true }]);
  const outcome = await new Aggregator(registry).feeds();
  expect(outcome.specs).toEqual([]);
  expect(outcome.errors[0]?.error.message).toMatch(/non-array/);
});
