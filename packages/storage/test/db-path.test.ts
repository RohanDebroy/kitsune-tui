import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDbPath } from "../src/db";

function fakeHome(): string {
  return mkdtempSync(join(tmpdir(), "kitsune-dbpath-"));
}

test("resolveDbPath migrates the legacy tui-stream database directory on first run", () => {
  const home = fakeHome();
  const legacyDir = join(home, ".local", "share", "tui-stream");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "app.db"), "legacy-db-bytes");
  writeFileSync(join(legacyDir, "app.db-wal"), "wal-bytes");

  const resolved = resolveDbPath(home);

  expect(resolved).toBe(join(home, ".local", "share", "kitsune", "app.db"));
  expect(readFileSync(resolved, "utf8")).toBe("legacy-db-bytes");
  expect(readFileSync(`${resolved}-wal`, "utf8")).toBe("wal-bytes");
  expect(existsSync(legacyDir)).toBe(false); // moved, not copied
});

test("resolveDbPath leaves an existing kitsune database (and any legacy dir) untouched", () => {
  const home = fakeHome();
  const newDir = join(home, ".local", "share", "kitsune");
  const legacyDir = join(home, ".local", "share", "tui-stream");
  mkdirSync(newDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(newDir, "app.db"), "current-db-bytes");
  writeFileSync(join(legacyDir, "app.db"), "legacy-db-bytes");

  const resolved = resolveDbPath(home);

  expect(readFileSync(resolved, "utf8")).toBe("current-db-bytes");
  expect(readFileSync(join(legacyDir, "app.db"), "utf8")).toBe("legacy-db-bytes");
});

test("resolveDbPath returns the default path and creates nothing when there is no legacy database", () => {
  const home = fakeHome();

  const resolved = resolveDbPath(home);

  expect(resolved).toBe(join(home, ".local", "share", "kitsune", "app.db"));
  expect(existsSync(join(home, ".local", "share", "kitsune"))).toBe(false);
});
