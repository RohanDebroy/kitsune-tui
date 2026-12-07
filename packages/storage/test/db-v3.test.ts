import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, MIGRATION_V1_SQL } from "../src/db";
import { DownloadRepo } from "../src/downloads";

test("v2 DB upgrades to current (v5) preserving download rows; pid defaults null", () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-v3-")), "app.db");
  let db = openDb(path);
  db.exec(MIGRATION_V1_SQL);
  db.exec("ALTER TABLE title ADD COLUMN details_fetched_at TEXT");
  db.exec("ALTER TABLE playable ADD COLUMN fetched_at TEXT");
  db.query("INSERT OR REPLACE INTO settings(key, value) VALUES('schema_version', '2')").run();
  db.query("INSERT INTO title(kind, name, match_key) VALUES('anime', 'Old Show', 'old show')").run();
  db.query("INSERT INTO playable(title_id, provider, external_ref, label, number) VALUES(1, 'p', 'https://x/ep-1/', '1', 1)").run();
  db.query("INSERT INTO downloads(title_id, playable_id, status, bytes_done) VALUES(1, 1, 'queued', 42)").run();
  db.close();

  db = openDb(path);
  runMigrations(db);
  const version = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("schema_version");
  expect(version?.value).toBe("5");
  const repo = new DownloadRepo(db);
  const rows = repo.list();
  expect(rows).toHaveLength(1);
  expect(rows[0]?.status).toBe("queued");
  expect(rows[0]?.pid).toBeNull();
  expect(rows[0]?.bytesDone).toBe(42);
  db.close();
});

test("fresh DB lands at v5 with pid column", () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-v3fresh-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(downloads)").all().map((c) => c.name);
  expect(cols).toContain("pid");
  const version = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("schema_version");
  expect(version?.value).toBe("5");
  db.close();
});
