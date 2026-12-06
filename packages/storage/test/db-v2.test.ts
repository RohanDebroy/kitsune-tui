import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, MIGRATION_V1_SQL } from "../src/db";
import { TitleRepo } from "../src/titles";

function tmpPath(): string {
  return join(mkdtempSync(join(tmpdir(), "tui-stream-v2-")), "app.db");
}

test("v1 DB upgrades to v2 preserving rows; new columns null on old rows", () => {
  const path = tmpPath();
  let db = openDb(path);
  db.exec(MIGRATION_V1_SQL);
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES('schema_version', '1')").run();
  db.query(
    "INSERT INTO title(kind, name, match_key) VALUES('anime', 'Old Show', 'old show')",
  ).run();
  db.close();

  db = openDb(path);
  runMigrations(db);
  const version = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("schema_version");
  expect(version?.value).toBe("3");

  const titles = new TitleRepo(db);
  const row = titles.list()[0];
  expect(row?.name).toBe("Old Show");
  expect(row?.detailsFetchedAt).toBeNull();

  const cols = db.query<{ name: string }, []>("PRAGMA table_info(playable)").all().map((c) => c.name);
  expect(cols).toContain("fetched_at");
  db.close();
});

test("fresh DB lands directly at v2 shape (columns exist)", () => {
  const db = openDb(tmpPath());
  runMigrations(db);
  const titleCols = db.query<{ name: string }, []>("PRAGMA table_info(title)").all().map((c) => c.name);
  expect(titleCols).toContain("details_fetched_at");
  const version = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("schema_version");
  expect(version?.value).toBe("3");
  db.close();
});

test("partial v2 (column added, version still 1 — simulated crash mid-migration) recovers on next run", () => {
  const path = tmpPath();
  let db = openDb(path);
  db.exec(MIGRATION_V1_SQL);
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES('schema_version', '1')").run();
  // Simulate ahalf-applied v2 from the old non-atomic runner:
  db.exec("ALTER TABLE title ADD COLUMN details_fetched_at TEXT");
  db.close();

  db = openDb(path);
  expect(() => runMigrations(db)).not.toThrow();
  const version = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("schema_version");
  expect(version?.value).toBe("3");
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(playable)").all().map((c) => c.name);
  expect(cols).toContain("fetched_at");
  db.close();
});

test("runMigrations is idempotent at v2 (second run preserves data)", () => {  const db = openDb(tmpPath());
  runMigrations(db);
  runMigrations(db);
  const titles = new TitleRepo(db);
  titles.upsertByProviderRef("p", { kind: "anime", name: "Keep Me", externalId: "https://x/keep" });
  runMigrations(db);
  expect(titles.list()).toHaveLength(1);
  db.close();
});
