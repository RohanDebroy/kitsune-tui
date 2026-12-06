import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations } from "../src/db";
import { FeedCacheRepo, ProviderStateRepo } from "../src/feeds";
import { PlayableRepo, TitleRepo } from "../src/titles";

function fresh() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-feeds-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  return { db, titles: new TitleRepo(db), playables: new PlayableRepo(db) };
}

test("replaceForTitle stamps fetched_at; latestFetchedAt returns it; refresh replaces stamp", () => {
  const { titles, playables } = fresh();
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Stamped Show",
    externalId: "https://x/stamped",
  });
  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }], "2026-12-06T10:00:00.000Z");
  expect(playables.latestFetchedAt(title.id)).toBe("2026-12-06T10:00:00.000Z");
  expect(playables.listForTitle(title.id)[0]?.fetchedAt).toBe("2026-12-06T10:00:00.000Z");

  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/ep-2/", label: "2", number: 2 }], "2026-12-06T11:00:00.000Z");
  expect(playables.latestFetchedAt(title.id)).toBe("2026-12-06T11:00:00.000Z");
  expect(playables.listForTitle(title.id)).toHaveLength(1);
});

test("latestFetchedAt is null when no playables; findByProviderRef + setDetailsFetchedAt round-trip", () => {
  const { titles, playables } = fresh();
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Fresh Show",
    externalId: "https://x/fresh",
  });
  expect(playables.latestFetchedAt(title.id)).toBeNull();
  expect(titles.findByProviderRef("lucifer-donghua", "https://x/fresh")?.id).toBe(title.id);
  expect(titles.findByProviderRef("lucifer-donghua", "https://x/nope")).toBeNull();

  titles.setDetailsFetchedAt(title.id, "2026-12-06T09:30:00.000Z");
  expect(titles.get(title.id)?.detailsFetchedAt).toBe("2026-12-06T09:30:00.000Z");
});

test("FeedCacheRepo set/get round-trip; overwrite replaces payload + timestamp", () => {
  const { db } = fresh();
  const repo = new FeedCacheRepo(db);
  expect(repo.get("lucifer-donghua", "latest-release", 1)).toBeNull();
  repo.set("lucifer-donghua", "latest-release", 1, "[{\"a\":1}]", 1800, "2026-12-06T10:00:00.000Z");
  expect(repo.get("lucifer-donghua", "latest-release", 1)).toEqual({
    payload: "[{\"a\":1}]",
    fetchedAt: "2026-12-06T10:00:00.000Z",
    ttlSec: 1800,
  });
  repo.set("lucifer-donghua", "latest-release", 1, "[]", 1800, "2026-12-06T11:00:00.000Z");
  expect(repo.get("lucifer-donghua", "latest-release", 1)?.payload).toBe("[]");
  expect(repo.get("lucifer-donghua", "latest-release", 2)).toBeNull();
});

test("ProviderStateRepo upsert creates then patches; get returns typed row or null", () => {
  const { db } = fresh();
  const repo = new ProviderStateRepo(db);
  expect(repo.get("lucifer-donghua")).toBeNull();
  const created = repo.upsert("lucifer-donghua", { failureCount: 2, cooldownUntil: "2026-12-06T10:01:00.000Z" });
  expect(created.failureCount).toBe(2);
  expect(created.cooldownUntil).toBe("2026-12-06T10:01:00.000Z");
  expect(created.enabled).toBe(true);
  const patched = repo.upsert("lucifer-donghua", { failureCount: 0, cooldownUntil: null });
  expect(patched.failureCount).toBe(0);
  expect(patched.cooldownUntil).toBeNull();
  expect(repo.get("lucifer-donghua")?.failureCount).toBe(0);
});

test("FeedCacheRepo.clear removes all rows and returns the count", () => {
  const { db } = fresh();
  const repo = new FeedCacheRepo(db);
  repo.set("lucifer-donghua", "latest-release", 1, "[]", 60);
  repo.set("lucifer-donghua", "popular-today", 1, "[]", 60);
  expect(repo.clear()).toBe(2);
  expect(repo.get("lucifer-donghua", "latest-release", 1)).toBeNull();
  expect(repo.clear()).toBe(0);
});

test("ProviderStateRepo.list returns all rows ordered by provider", () => {
  const { db } = fresh();
  const repo = new ProviderStateRepo(db);
  expect(repo.list()).toEqual([]);
  repo.upsert("zzz-provider", { failureCount: 1 });
  repo.upsert("aaa-provider", { failureCount: 2 });
  expect(repo.list().map((r) => r.provider)).toEqual(["aaa-provider", "zzz-provider"]);
});
