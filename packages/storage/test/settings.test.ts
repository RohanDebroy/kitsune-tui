import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations } from "../src/db";
import { SettingsRepo } from "../src/settings";

function freshRepo(): { repo: SettingsRepo; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-settings-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  return { repo: new SettingsRepo(db), path };
}

test("get() returns defaults on empty DB", () => {
  const { repo } = freshRepo();
  const s = repo.get();
  expect(s.autoplayNext).toBe(true);
  expect(s.watchedAtPct).toBe(90);
  expect(s.prefetchAtPct).toBe(90);
  expect("posterSize" in s).toBe(false); // retired field (homepage redesign)
  expect(s.imageMode).toBe("auto");
  expect(s.cacheLimitMb).toBe(500);
  expect(s.showBanner).toBe(true);
  expect(s.downloadDir).toContain("Videos/anime");
});

test("set() persists across a reopened DB", () => {
  const { repo, path } = freshRepo();
  repo.set({ watchedAtPct: 85, autoplayNext: false });

  const db2 = openDb(path);
  runMigrations(db2);
  const s = new SettingsRepo(db2).get();
  expect(s.watchedAtPct).toBe(85);
  expect(s.autoplayNext).toBe(false);
  expect(s.imageMode).toBe("auto"); // untouched fields keep defaults
  db2.close();
});

test("garbage watchedAtPct falls back / clamps", () => {
  const { repo } = freshRepo();
  const db = (repo as unknown as { db: import("bun:sqlite").Database }).db;
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run(
    "app",
    JSON.stringify({ watchedAtPct: "abc" }),
  );
  expect(repo.get().watchedAtPct).toBe(90);

  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run(
    "app",
    JSON.stringify({ watchedAtPct: 140 }),
  );
  expect(repo.get().watchedAtPct).toBe(100);
});

test("invalid enum values fall back to defaults", () => {
  const { repo } = freshRepo();
  const db = (repo as unknown as { db: import("bun:sqlite").Database }).db;
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run(
    "app",
    JSON.stringify({ posterSize: "huge", imageMode: "telepathy" }),
  );
  expect("posterSize" in repo.get()).toBe(false); // legacy key ignored, not carried
  expect(repo.get().imageMode).toBe("auto");
});

test("a null or unparseable settings blob falls back to defaults (app must still start)", () => {
  const { repo } = freshRepo();
  const db = (repo as unknown as { db: import("bun:sqlite").Database }).db;
  for (const blob of ["null", "not json at all", "[1,2]", "42"]) {
    db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run("app", blob);
    expect(repo.get().watchedAtPct).toBe(90);
    expect("posterSize" in repo.get()).toBe(false);
  }
});

test("set() persists the sanitized merge, not the raw patch", () => {
  const { repo } = freshRepo();
  const db = (repo as unknown as { db: import("bun:sqlite").Database }).db;
  repo.set({ watchedAtPct: 140 });
  const raw = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("app")?.value ?? "";
  expect((JSON.parse(raw) as { watchedAtPct: number }).watchedAtPct).toBe(100);
  expect(repo.get().watchedAtPct).toBe(100);
});

test("legacy stored posterSize key is tolerated on read and dropped on write", () => {
  const { repo } = freshRepo();
  const db = (repo as unknown as { db: import("bun:sqlite").Database }).db;
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run(
    "app",
    JSON.stringify({ posterSize: "large", watchedAtPct: 85 }),
  );
  const s = repo.get();
  expect(s.watchedAtPct).toBe(85);
  expect("posterSize" in s).toBe(false);

  repo.set({ autoplayNext: false });
  const raw = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("app")?.value ?? "";
  expect(raw).not.toContain("posterSize");
});

test("prefetchAtPct falls back to 90 and clamps numeric garbage", () => {
  const { repo } = freshRepo();
  const db = (repo as unknown as { db: import("bun:sqlite").Database }).db;
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run(
    "app",
    JSON.stringify({ prefetchAtPct: "soon" }),
  );
  expect(repo.get().prefetchAtPct).toBe(90);

  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run(
    "app",
    JSON.stringify({ prefetchAtPct: 140 }),
  );
  expect(repo.get().prefetchAtPct).toBe(100);

  repo.set({ prefetchAtPct: 70 });
  expect(repo.get().prefetchAtPct).toBe(70);
});
