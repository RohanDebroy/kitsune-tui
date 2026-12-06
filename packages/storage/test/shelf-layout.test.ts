import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, ShelfLayoutRepo } from "../src/index";

function freshDb() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-shelves-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  return { db, path };
}

test("getLayout seeds the 8 default shelves enabled, in order", () => {
  const { db } = freshDb();
  const layout = new ShelfLayoutRepo(db).getLayout();
  expect(layout.map((s) => s.shelfId)).toEqual([
    "continue-watching",
    "new-episodes",
    "watchlist",
    "latest-release",
    "popular-today",
    "top-movies",
    "completed",
    "recommendation",
  ]);
  expect(layout.every((s) => s.enabled)).toBe(true);
  expect(layout.map((s) => s.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
});

test("setEnabled persists across reopen", () => {
  const { db, path } = freshDb();
  new ShelfLayoutRepo(db).setEnabled("latest-release", false);
  db.close();
  const db2 = openDb(path);
  runMigrations(db2);
  const layout = new ShelfLayoutRepo(db2).getLayout();
  expect(layout.find((s) => s.shelfId === "latest-release")?.enabled).toBe(false);
  expect(layout.find((s) => s.shelfId === "popular-today")?.enabled).toBe(true);
  db2.close();
});

test("setOrder repositions shelves", () => {
  const { db } = freshDb();
  const repo = new ShelfLayoutRepo(db);
  const ids = repo.getLayout().map((s) => s.shelfId);
  repo.setOrder([...ids.slice(3), ...ids.slice(0, 3)]);
  expect(repo.getLayout().map((s) => s.shelfId).slice(0, 2)).toEqual(["latest-release", "popular-today"]);
});

test("move swaps a shelf with its neighbour (down then up)", () => {
  const { db } = freshDb();
  const repo = new ShelfLayoutRepo(db);
  repo.move("continue-watching", 1);
  expect(repo.getLayout().map((s) => s.shelfId).slice(0, 3)).toEqual([
    "new-episodes",
    "continue-watching",
    "watchlist",
  ]);
  repo.move("continue-watching", -1);
  expect(repo.getLayout().map((s) => s.shelfId).slice(0, 3)).toEqual([
    "continue-watching",
    "new-episodes",
    "watchlist",
  ]);
});

test("move at bounds and for unknown ids is a no-op", () => {
  const { db } = freshDb();
  const repo = new ShelfLayoutRepo(db);
  const before = repo.getLayout().map((s) => s.shelfId);
  repo.move("continue-watching", -1); // first, up
  repo.move("recommendation", 1); // last, down
  repo.move("no-such-shelf", 1);
  expect(repo.getLayout().map((s) => s.shelfId)).toEqual(before);
});
