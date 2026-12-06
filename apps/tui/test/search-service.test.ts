import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, Registry } from "@tui-stream/core";
import { luciferProvider } from "@tui-stream/provider-lucifer";
import { openDb, runMigrations, TitleRepo } from "@tui-stream/storage";
import { SearchService } from "../src/services/search";

function makeService() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-search-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const registry = new Registry([{ provider: luciferProvider, priority: 10, enabled: true }]);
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

test("search('   ') returns [] and never calls the aggregator", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-search-ws-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  let calls = 0;
  const spyProvider = {
    ...luciferProvider,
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
