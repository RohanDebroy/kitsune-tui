import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDbLock } from "../src/db";

function dbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "tui-stream-lock-")), "app.db");
}

test("acquire creates lock with own pid; second acquire while held throws", () => {
  const path = dbPath();
  const lock = acquireDbLock(path);
  expect(readFileSync(lock.path, "utf8").startsWith(`${process.pid}\n`)).toBe(true);
  expect(() => acquireDbLock(path)).toThrow(/already running/);
  lock.release();
  expect(existsSync(lock.path)).toBe(false);
  // Re-acquire after release works.
  const again = acquireDbLock(path);
  again.release();
});

test("stale lock from a dead pid is taken over", () => {
  const path = dbPath();
  const dead = Bun.spawnSync(["true"]);
  const lockPath = `${path}.lock`;
  writeFileSync(lockPath, `${dead.pid}\n2026-01-01T00:00:00.000Z\n`);
  const lock = acquireDbLock(path);
  expect(readFileSync(lock.path, "utf8").startsWith(`${process.pid}\n`)).toBe(true);
  lock.release();
});

test("release does not delete another holder's lock file", () => {
  const path = dbPath();
  const lock = acquireDbLock(path);
  writeFileSync(lock.path, "999999\n2026-01-01T00:00:00.000Z\n"); // someone else's lock now
  lock.release();
  expect(existsSync(lock.path)).toBe(true);
});
