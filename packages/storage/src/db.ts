import { Database } from "bun:sqlite";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Current schema version; bump + add a migration step in runMigrations when tables change. */
export const SCHEMA_VERSION = 5;

/** Default DB location (spec §4). Env `KITSUNE_DB` override is applied by the caller (main). */
export const DEFAULT_DB_PATH = join(homedir(), ".local", "share", "kitsune", "app.db");

/**
 * Resolve the default DB path under `homeDir`, migrating the pre-rename
 * `tui-stream` data directory on first run: when no kitsune DB exists yet but
 * the legacy one does, the whole directory (db + wal/shm/lock) is moved over
 * so watch history, queue and downloads state carry across. Best-effort —
 * failures fall back to the default path.
 */
export function resolveDbPath(homeDir: string = homedir()): string {
  const target = join(homeDir, ".local", "share", "kitsune", "app.db");
  const legacy = join(homeDir, ".local", "share", "tui-stream", "app.db");
  try {
    if (!existsSync(target) && existsSync(legacy)) {
      mkdirSync(dirname(target), { recursive: true });
      renameSync(dirname(legacy), dirname(target));
    }
  } catch {}
  return target;
}

export interface DbLockHandle {
  path: string;
  release(): void;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === "EPERM"; // exists, owned by someone else
  }
}

/**
 * Single-instance guard (spec §4 assumes one process): two TUIs on one DB would
 * double-spawn downloads during reconcile. The lock file holds the owner pid;
 * a lock whose holder is dead (or garbage) is taken over.
 */
export function acquireDbLock(dbPath: string): DbLockHandle {
  mkdirSync(dirname(dbPath), { recursive: true });
  const lockPath = `${dbPath}.lock`;
  const mine = `${process.pid}\n${new Date().toISOString()}\n`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        writeFileSync(fd, mine);
      } finally {
        closeSync(fd);
      }
      return {
        path: lockPath,
        release: () => {
          try {
            if (readFileSync(lockPath, "utf8").startsWith(`${process.pid}\n`)) unlinkSync(lockPath);
          } catch {}
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
      let holderPid = Number.NaN;
      try {
        holderPid = Number(readFileSync(lockPath, "utf8").split("\n")[0]);
      } catch {}
      if (Number.isInteger(holderPid) && holderPid > 0 && pidAlive(holderPid)) {
        throw new Error(
          `kitsune is already running (pid ${holderPid}) — quit the other instance first (lock: ${lockPath})`,
        );
      }
      try {
        unlinkSync(lockPath);
      } catch {}
    }
  }
  throw new Error(`could not acquire instance lock ${lockPath}`);
}

/** Open (creating parent dirs) a SQLite DB in WAL mode. */
export function openDb(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

export const MIGRATION_V1_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS title (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  match_key  TEXT NOT NULL,
  aliases    TEXT NOT NULL DEFAULT '[]',
  year       INTEGER,
  synopsis   TEXT,
  poster     TEXT,
  banner     TEXT,
  genres     TEXT NOT NULL DEFAULT '[]',
  status     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_title_match_key ON title(match_key);
CREATE TABLE IF NOT EXISTS provider_ref (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title_id    INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  external_id TEXT NOT NULL,
  confidence  REAL NOT NULL DEFAULT 1,
  manual      INTEGER NOT NULL DEFAULT 0,
  UNIQUE(provider, external_id)
);
CREATE INDEX IF NOT EXISTS idx_provider_ref_title ON provider_ref(title_id);
CREATE TABLE IF NOT EXISTS playable (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title_id     INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  label        TEXT NOT NULL,
  number       INTEGER,
  name         TEXT,
  duration     INTEGER,
  air_date     TEXT,
  UNIQUE(title_id, provider, external_ref)
);
CREATE INDEX IF NOT EXISTS idx_playable_title ON playable(title_id);
CREATE TABLE IF NOT EXISTS feed_cache (
  provider   TEXT NOT NULL,
  feed_id    TEXT NOT NULL,
  page       INTEGER NOT NULL,
  payload    TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  ttl_sec    INTEGER NOT NULL,
  PRIMARY KEY(provider, feed_id, page)
);
CREATE TABLE IF NOT EXISTS provider_state (
  provider       TEXT PRIMARY KEY,
  enabled        INTEGER NOT NULL DEFAULT 1,
  priority       INTEGER NOT NULL DEFAULT 100,
  failure_count  INTEGER NOT NULL DEFAULT 0,
  cooldown_until TEXT
);
CREATE TABLE IF NOT EXISTS shelf_layout (
  shelf_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  enabled  INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS progress (
  title_id    INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  playable_id INTEGER NOT NULL REFERENCES playable(id) ON DELETE CASCADE,
  position_sec INTEGER NOT NULL,
  duration    INTEGER,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(title_id, playable_id)
);
CREATE TABLE IF NOT EXISTS watched (
  title_id    INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  playable_id INTEGER NOT NULL REFERENCES playable(id) ON DELETE CASCADE,
  watched_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(title_id, playable_id)
);
CREATE TABLE IF NOT EXISTS watchlist (
  title_id   INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  added_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(title_id)
);
CREATE TABLE IF NOT EXISTS downloads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title_id    INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  playable_id INTEGER NOT NULL REFERENCES playable(id) ON DELETE CASCADE,
  path        TEXT,
  status      TEXT NOT NULL DEFAULT 'queued',
  bytes_done  INTEGER NOT NULL DEFAULT 0,
  bytes_total INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

/** v2 (Phase 2): freshness timestamps for details/playables TTL (spec §3.4). Additive only.
 * Applied column-by-column with existence guards (see runMigrations) so a crash
 * mid-step can never brick startup with "duplicate column". */
function addColumnIfMissing(db: Database, table: string, column: string, type = "TEXT"): void {
  const cols = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

/**
 * Idempotent migrations, one transaction per version step (step + its version
 * write commit together — a crash between steps re-runs only the missing step).
 * Throws if the DB was written by a newer schema version than this build understands.
 */
export function runMigrations(db: Database): void {
  // The settings table may not exist on a brand-new DB yet.
  db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("schema_version");
  let existing = 0;
  if (row) {
    const raw = row.value;
    const parsed = Number(raw);
    if (raw.trim() === "" || !Number.isInteger(parsed) || parsed < 0) {
      throw new Error(`corrupt schema version "${raw}"`);
    }
    if (parsed > SCHEMA_VERSION) {
      throw new Error(`unsupported schema version ${parsed} (this build supports <= ${SCHEMA_VERSION})`);
    }
    existing = parsed;
  }

  const setVersion = (v: number) =>
    db.query("INSERT OR REPLACE INTO settings(key, value) VALUES('schema_version', ?)").run(String(v));

  if (existing < 1) {
    db.transaction(() => {
      db.exec(MIGRATION_V1_SQL);
      setVersion(1);
    })();
  }
  if (existing < 2) {
    db.transaction(() => {
      addColumnIfMissing(db, "title", "details_fetched_at");
      addColumnIfMissing(db, "playable", "fetched_at");
      setVersion(2);
    })();
  }
  if (existing < 3) {
    // v3 (Phase 6): detached download child pid for relaunch reconciliation.
    db.transaction(() => {
      addColumnIfMissing(db, "downloads", "pid", "INTEGER");
      setVersion(3);
    })();
  }
  if (existing < 4) {
    // v4 (Spotify player): persisted play queue.
    db.transaction(() => {
      db.exec(`
CREATE TABLE IF NOT EXISTS play_queue (
  position INTEGER PRIMARY KEY,
  title_id INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
  playable_id INTEGER NOT NULL REFERENCES playable(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS play_queue_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  current_index INTEGER NOT NULL DEFAULT 0,
  current_playable_id INTEGER
);
`);
      setVersion(4);
    })();
  }
  if (existing < 5) {
    // v5: playhead identity column. The original v4 migration shipped without
    // it (added later to the v4 CREATE TABLE), so DBs already stamped v4 lack
    // the column — guarded add fixes them in place; fresh DBs no-op.
    db.transaction(() => {
      addColumnIfMissing(db, "play_queue_state", "current_playable_id", "INTEGER");
      setVersion(5);
    })();
  }
}
