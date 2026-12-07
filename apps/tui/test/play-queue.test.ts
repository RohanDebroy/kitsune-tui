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
  expect(SCHEMA_VERSION).toBe(5);
  expect(repo.load()).toEqual({ entries, currentIndex: 1 });
});

test("pre-fix v4 database (state table without current_playable_id) migrates and loads", () => {
  const { db, titleId, eps } = seeded();
  const entries = eps.map((e) => ({ titleId, playableId: e.id }));
  new PlayQueueRepo(db).save(entries, 1);
  // Rebuild the exact shape shipped by the original v4 migration: no identity
  // column, version stamped 4. This is the user DB that failed at startup with
  // "no such column: current_playable_id".
  db.exec(`
    DROP TABLE play_queue_state;
    CREATE TABLE play_queue_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      current_index INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO play_queue_state(id, current_index) VALUES (1, 1);
    INSERT OR REPLACE INTO settings(key, value) VALUES('schema_version', '4');
  `);
  runMigrations(db);
  const repo = new PlayQueueRepo(db);
  expect(repo.load()).toEqual({ entries, currentIndex: 1 });
  repo.save(entries, 2); // identity column writable after migration
  expect(repo.load()).toEqual({ entries, currentIndex: 2 });
});
