import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, TitleRepo, WatchlistRepo } from "../src/index";

function setup() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-watchlist-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const a = titles.upsertByProviderRef("p", { kind: "anime", name: "Show A", externalId: "https://x/a" });
  const b = titles.upsertByProviderRef("p", { kind: "anime", name: "Show B", externalId: "https://x/b" });
  return { db, watchlist: new WatchlistRepo(db), a: a.id, b: b.id };
}

test("add/has/remove round-trip; add is idempotent", () => {
  const { watchlist, a } = setup();
  expect(watchlist.has(a)).toBe(false);
  watchlist.add(a);
  watchlist.add(a);
  expect(watchlist.has(a)).toBe(true);
  expect(watchlist.listIds()).toEqual([a]);
  watchlist.remove(a);
  expect(watchlist.has(a)).toBe(false);
  expect(watchlist.listIds()).toEqual([]);
});

test("listTitles joins and orders newest-added first", () => {
  const { watchlist, a, b } = setup();
  watchlist.add(a);
  watchlist.add(b);
  expect(watchlist.listTitles().map((t) => t.name)).toEqual(["Show B", "Show A"]);
  expect(watchlist.listIds()).toEqual([b, a]);
});
