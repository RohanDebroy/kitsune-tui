import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, PlayableRepo, PlayQueueRepo, SCHEMA_VERSION, TitleRepo } from "@tui-stream/storage";

function seeded() {
  const dir = mkdtempSync(join(tmpdir(), "tui-stream-pq-"));
  const db = openDb(join(dir, "app.db"));
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Queue Show",
    externalId: "https://x/qshow/",
  });
  playables.replaceForTitle(
    title.id,
    "lucifer-donghua",
    [1, 2, 3].map((n) => ({ externalRef: `https://x/qshow/ep-${n}/`, label: String(n), number: n })),
    new Date().toISOString(),
  );
  const eps = playables.listForTitle(title.id);
  const repo = new PlayQueueRepo(db);
  return { db, repo, titleId: title.id, eps };
}

test("play queue round-trips entries and playhead", () => {
  const { repo, titleId, eps } = seeded();
  const entries = eps.map((e) => ({ titleId, playableId: e.id }));
  repo.save(entries, 1);
  expect(repo.load()).toEqual({ entries, currentIndex: 1 });
});

test("play queue save replaces previous state", () => {
  const { repo, titleId, eps } = seeded();
  repo.save(eps.map((e) => ({ titleId, playableId: e.id })), 2);
  const second = [{ titleId, playableId: eps[2]!.id }];
  repo.save(second, 0);
  expect(repo.load()).toEqual({ entries: second, currentIndex: 0 });
});

test("play queue clear empties entries and resets index", () => {
  const { repo, titleId, eps } = seeded();
  repo.save(eps.map((e) => ({ titleId, playableId: e.id })), 2);
  repo.clear();
  expect(repo.load()).toEqual({ entries: [], currentIndex: 0 });
});

test("migration to v4 is idempotent on an existing database", () => {
  const { db, repo, titleId, eps } = seeded();
  const entries = eps.map((e) => ({ titleId, playableId: e.id }));
  repo.save(entries, 1);
  runMigrations(db);
  expect(SCHEMA_VERSION).toBe(4);
  expect(repo.load()).toEqual({ entries, currentIndex: 1 });
});
