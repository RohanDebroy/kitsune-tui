import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, Registry, type Provider, type TitleDTO } from "@tui-stream/core";
import { openDb, runMigrations, TitleRepo } from "@tui-stream/storage";
import { SearchService } from "../src/services/search";

const fakeProvider: Provider = {
  id: "lucifer-donghua",
  name: "Lucifer Donghua",
  kinds: new Set(["anime"]),
  capabilities: new Set(["SEARCH"]),
  async search(query: string) {
    return query.toLowerCase().includes("great ruler")
      ? [{ kind: "anime", name: "The Great Ruler [Da Zhuzai]", externalId: "https://luciferdonghua.in/anime/the-great-ruler-2023/" }]
      : [];
  },
};

function makeService() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-search-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const registry = new Registry([{ provider: fakeProvider, priority: 10, enabled: true }]);
  const aggregator = new Aggregator(registry);
  return { service: new SearchService({ aggregator, titles, providerId: "lucifer-donghua" }), titles };
}

test("search('great ruler') returns DB rows and upserts titles (second call reuses ids)", async () => {
  const { service, titles } = makeService();
  const first = await service.search("great ruler");
  expect(first).toHaveLength(1);
  expect(first[0]?.name).toMatch(/Great Ruler/);

  const second = await service.search("great ruler");
  expect(second[0]?.id).toBe(first[0]?.id); // upsert, not duplicate insert
  expect(titles.list()).toHaveLength(1);
  expect(service.lastErrors()).toEqual([]);
});

test("search('   ') returns [] and never calls the aggregator", async () => {  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-search-ws-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  let calls = 0;
  const spyProvider: Provider = {
    ...fakeProvider,
    search: async () => {
      calls++;
      return [];
    },
  };
  const aggregator = new Aggregator(new Registry([{ provider: spyProvider, priority: 1, enabled: true }]));
  const service = new SearchService({ aggregator, titles: new TitleRepo(db), providerId: "lucifer-donghua" });

  expect(await service.search("   ")).toEqual([]);
  expect(calls).toBe(0);
});

test("one malformed DTO does not lose the good titles (partial results at the service boundary)", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-search-baddto-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const mixedProvider: Provider = {
    ...fakeProvider,
    search: async () => [
      { kind: "anime", name: "Good Show", externalId: "https://x/good" },
      // Malformed (name is null at runtime) — upsert throws in normalizeTitleKey.
      { kind: "anime", name: null, externalId: "https://x/bad" },
    ] as unknown as TitleDTO[],
  };
  const aggregator = new Aggregator(new Registry([{ provider: mixedProvider, priority: 1, enabled: true }]));
  const service = new SearchService({ aggregator, titles: new TitleRepo(db), providerId: "lucifer-donghua" });

  const rows = await service.search("show");
  expect(rows.map((r) => r.name)).toEqual(["Good Show"]);
  expect(service.lastErrors()).toHaveLength(1);
  expect(service.lastErrors()[0]?.providerId).toBe("lucifer-donghua");
});
