import { expect, test } from "bun:test";
import type { TitleDTO } from "../src/domain";
import { CircuitOpenError, ProviderTimeoutError } from "../src/errors";
import type { Provider } from "../src/provider";
import { Registry } from "../src/registry";
import { Aggregator, type CircuitStore } from "../src/aggregator";

const dto = (name: string): TitleDTO => ({ kind: "anime", name, externalId: `https://x/${name}` });

function fakeProvider(over: Partial<Provider>): Provider {
  return {
    id: "fake",
    name: "fake",
    kinds: new Set(["anime"]),
    capabilities: new Set(["SEARCH", "DETAILS", "PLAYABLES", "RESOLVE", "FEEDS"]),
    search: async () => [dto("Show")],
    details: async (ref: string) => ({ kind: "anime", name: "Show", externalId: ref }),
    playables: async () => [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }],
    feed: async () => [dto("Feed Show")],
    resolve: async () => [{ provider: "dailymotion", url: "https://dm/embed/1" }],
    ...over,
  };
}

class MapStore implements CircuitStore {
  data = new Map<string, { failures: number; cooldownUntil: number | null }>();
  load(id: string) {
    const v = this.data.get(id);
    return v ? { ...v } : undefined;
  }
  save(id: string, state: { failures: number; cooldownUntil: number | null }) {
    this.data.set(id, { ...state });
  }
}

test("opens after 3 consecutive failures; 4th call skipped with CircuitOpenError (provider not invoked)", async () => {
  let calls = 0;
  const bad = fakeProvider({
    id: "bad",
    search: async () => {
      calls++;
      throw new Error("down");
    },
  });
  const store = new MapStore();
  const agg = new Aggregator(new Registry([{ provider: bad, priority: 1, enabled: true }]), {
    circuit: store,
    now: () => 1_000_000,
  });

  for (let i = 0; i < 3; i++) await agg.search("q", 1);
  expect(calls).toBe(3);
  expect(store.data.get("bad")?.failures).toBe(3);
  expect(store.data.get("bad")?.cooldownUntil).toBe(1_000_000 + 60_000);

  const fourth = await agg.search("q", 1);
  expect(calls).toBe(3); // not invoked while open
  expect(fourth.titles).toEqual([]);
  expect(fourth.errors[0]?.error).toBeInstanceOf(CircuitOpenError);
});

test("after cooldown (fake now advances) the provider is tried again", async () => {
  let now = 2_000_000;
  let calls = 0;
  const flaky = fakeProvider({
    id: "flaky",
    search: async () => {
      calls++;
      if (calls <= 3) throw new Error("down");
      return [dto("Back")];
    },
  });
  const agg = new Aggregator(new Registry([{ provider: flaky, priority: 1, enabled: true }]), {
    circuit: new MapStore(),
    now: () => now,
  });
  for (let i = 0; i < 3; i++) await agg.search("q", 1);
  const blocked = await agg.search("q", 1);
  expect(blocked.errors[0]?.error).toBeInstanceOf(CircuitOpenError);

  now += 61_000;
  const recovered = await agg.search("q", 1);
  expect(recovered.titles.map((t) => t.dto.name)).toEqual(["Back"]);
});

test("success resets the failure count (fail,fail,ok,fail,fail → still closed)", async () => {
  const outcomes = [false, false, true, false, false];
  let i = 0;
  const flaky = fakeProvider({
    id: "flaky2",
    search: async () => {
      const ok = outcomes[i++]!;
      if (!ok) throw new Error("down");
      return [dto("Show")];
    },
  });
  const store = new MapStore();
  const agg = new Aggregator(new Registry([{ provider: flaky, priority: 1, enabled: true }]), {
    circuit: store,
    now: () => 3_000_000,
  });
  for (let k = 0; k < 5; k++) await agg.search("q", 1);
  expect(store.data.get("flaky2")?.failures).toBe(2);
  expect(store.data.get("flaky2")?.cooldownUntil).toBeNull();
  const sixth = await agg.search("q", 1); // provider still invoked (not open)
  expect(sixth.errors[0]?.error).not.toBeInstanceOf(CircuitOpenError);
});

test("detailsFor passthrough returns DTO and applies timeout", async () => {
  const good = fakeProvider({ id: "good" });
  const slow = fakeProvider({
    id: "slow",
    capabilities: new Set(["DETAILS"]),
    details: () => new Promise<TitleDTO>(() => {}),
  });
  const agg = new Aggregator(
    new Registry([
      { provider: good, priority: 1, enabled: true },
      { provider: slow, priority: 2, enabled: true },
    ]),
    { timeoutMs: 20, callTimeoutMs: 20 },
  );
  expect((await agg.detailsFor("good", "https://x/show")).name).toBe("Show");
  await expect(agg.detailsFor("slow", "https://x/show")).rejects.toBeInstanceOf(ProviderTimeoutError);
  await expect(agg.detailsFor("missing", "https://x/show")).rejects.toThrow(/unknown provider/);
});

test("playablesFor/feedFor/resolveFor passthroughs return provider data", async () => {
  const agg = new Aggregator(new Registry([{ provider: fakeProvider({ id: "p" }), priority: 1, enabled: true }]));
  expect((await agg.playablesFor("p", "https://x/show"))[0]?.number).toBe(1);
  expect((await agg.feedFor("p", "latest-release", 1))[0]?.name).toBe("Feed Show");
  expect((await agg.resolveFor("p", "https://x/ep-1/"))[0]?.provider).toBe("dailymotion");
});

test("passthroughs use callTimeoutMs (30s default class), not the 5s fan-out timeout", async () => {  const slowish = fakeProvider({
    id: "slowish",
    capabilities: new Set(["DETAILS"]),
    details: async (ref: string) => {
      await new Promise((r) => setTimeout(r, 60));
      return { kind: "anime", name: "Slow Show", externalId: ref };
    },
  });
  const agg = new Aggregator(new Registry([{ provider: slowish, priority: 1, enabled: true }]), {
    timeoutMs: 20, // fan-out budget — would kill this call if passthroughs shared it
    callTimeoutMs: 1_000,
  });
  expect((await agg.detailsFor("slowish", "https://x/show")).name).toBe("Slow Show");
});

test("open circuit makes passthroughs throw CircuitOpenError without invoking the provider", async () => {
  let detailsCalls = 0;
  const bad = fakeProvider({
    id: "bad",
    details: async () => {
      detailsCalls++;
      throw new Error("down");
    },
  });
  const agg = new Aggregator(new Registry([{ provider: bad, priority: 1, enabled: true }]), {
    circuit: new MapStore(),
    now: () => 4_000_000,
    circuitThreshold: 1,
  });
  await expect(agg.detailsFor("bad", "https://x/show")).rejects.toThrow("down");
  await expect(agg.detailsFor("bad", "https://x/show")).rejects.toBeInstanceOf(CircuitOpenError);
  expect(detailsCalls).toBe(1);
});

test("search uses the larger searchTimeoutMs budget (browser-solve latency fits)", async () => {
  const slowSearch = fakeProvider({
    id: "slowsearch",
    capabilities: new Set(["SEARCH"]),
    search: async () => {
      await new Promise((r) => setTimeout(r, 80));
      return [dto("Slow Results")];
    },
  });
  const agg = new Aggregator(new Registry([{ provider: slowSearch, priority: 1, enabled: true }]), {
    timeoutMs: 20,
    searchTimeoutMs: 1_000,
  });
  const outcome = await agg.search("q", 1);
  expect(outcome.titles.map((t) => t.dto.name)).toEqual(["Slow Results"]);
  expect(outcome.errors).toEqual([]);
});

test("timeouts do not count toward the circuit (warm-up timeouts must not lock out a warmed cookie)", async () => {
  let calls = 0;
  const hanging = fakeProvider({
    id: "hanging",
    capabilities: new Set(["SEARCH"]),
    search: () => {
      calls++;
      return new Promise<TitleDTO[]>(() => {});
    },
  });
  const agg = new Aggregator(new Registry([{ provider: hanging, priority: 1, enabled: true }]), {
    searchTimeoutMs: 20,
    circuit: new MapStore(),
    circuitThreshold: 2,
    now: () => 5_000_000,
  });
  for (let i = 0; i < 3; i++) {
    const outcome = await agg.search("q", 1);
    expect(outcome.errors[0]?.error).toBeInstanceOf(ProviderTimeoutError);
  }
  expect(calls).toBe(3); // never skipped as circuit-open
});
