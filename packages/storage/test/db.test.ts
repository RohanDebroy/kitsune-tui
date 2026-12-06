import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations } from "../src/db";

const TABLES = [
  "title",
  "provider_ref",
  "playable",
  "feed_cache",
  "provider_state",
  "shelf_layout",
  "progress",
  "watched",
  "watchlist",
  "downloads",
  "settings",
];

function tmpDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "tui-stream-test-"));
  return join(dir, "a", "b", "app.db"); // nested: openDb must create dirs
}

test("openDb creates nested dirs and WAL mode; runMigrations creates all tables", () => {
  const db = openDb(tmpDbPath());
  const mode = db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get();
  expect(mode?.journal_mode).toBe("wal");

  runMigrations(db);
  const names = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name);
  for (const t of TABLES) expect(names).toContain(t);

  const version = db
    .query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?")
    .get("schema_version");
  expect(version?.value).toBe("2");
  db.close();
});

test("runMigrations is idempotent on an existing DB (data preserved)", () => {
  const path = tmpDbPath();
  let db = openDb(path);
  runMigrations(db);
  db.query("INSERT INTO settings(key, value) VALUES(?, ?)").run("keep-me", "yes");
  db.close();

  db = openDb(path);
  runMigrations(db);
  const row = db
    .query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?")
    .get("keep-me");
  expect(row?.value).toBe("yes");
  db.close();
});

test("runMigrations throws on a newer schema_version", () => {
  const db = openDb(tmpDbPath());
  runMigrations(db);
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run("schema_version", "99");
  expect(() => runMigrations(db)).toThrow(/unsupported schema version/);
  db.close();
});

test("runMigrations throws a clear error on garbage schema_version values", () => {
  for (const garbage of ["abc", "", "1.5", "-3"]) {
    const db = openDb(tmpDbPath());
    runMigrations(db);
    db.query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)").run("schema_version", garbage);
    expect(() => runMigrations(db)).toThrow(/schema version/);
    db.close();
  }
});

// Database re-exported type check: openDb returns a bun:sqlite Database (compile-time only).
export type { Database };
