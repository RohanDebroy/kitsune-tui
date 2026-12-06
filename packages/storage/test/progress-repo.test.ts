import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, PlayableRepo, TitleRepo, ProgressRepo, WatchedRepo } from "../src/index";

function setup() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-progress-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Progress Show",
    externalId: "https://x/show",
  });
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
  ]);
  const eps = playables.listForTitle(title.id);
  return { progress: new ProgressRepo(db), watched: new WatchedRepo(db), titleId: title.id, ep1: eps[0]!.id, ep2: eps[1]!.id };
}

test("upsert/get round-trip; overwrite keeps latest position", () => {
  const { progress, titleId, ep1 } = setup();
  progress.upsert(titleId, ep1, 120, 1440);
  expect(progress.getByTitle(titleId)).toMatchObject({ playableId: ep1, positionSec: 120, duration: 1440 });
  progress.upsert(titleId, ep1, 300, 1440);
  expect(progress.getByTitle(titleId)?.positionSec).toBe(300);
});

test("getByTitle returns latest updated when several progress rows exist", () => {
  const { progress, titleId, ep1, ep2 } = setup();
  progress.upsert(titleId, ep1, 100, 1440);
  progress.upsert(titleId, ep2, 200, 1440);
  expect(progress.getByTitle(titleId)?.playableId).toBe(ep2);
});

test("deleteForPlayable removes the row", () => {
  const { progress, titleId, ep1 } = setup();
  progress.upsert(titleId, ep1, 100, 1440);
  progress.deleteForPlayable(ep1);
  expect(progress.getByTitle(titleId)).toBeNull();
});

test("listRecent joins title/episode names, newest first", () => {
  const { progress, titleId, ep1, ep2 } = setup();
  progress.upsert(titleId, ep1, 100, 1440);
  progress.upsert(titleId, ep2, 200, 1440);
  const recent = progress.listRecent(10);
  expect(recent).toHaveLength(2);
  expect(recent[0]?.playableId).toBe(ep2);
  expect(recent[0]?.titleName).toBe("Progress Show");
  expect(recent[0]?.epLabel).toBe("2");
});

test("watched mark is idempotent; has + watchedIdsForTitle", () => {
  const { watched, titleId, ep1, ep2 } = setup();
  expect(watched.has(ep1)).toBe(false);
  watched.mark(titleId, ep1);
  watched.mark(titleId, ep1);
  watched.mark(titleId, ep2);
  expect(watched.has(ep1)).toBe(true);
  expect(watched.watchedIdsForTitle(titleId)).toEqual(new Set([ep1, ep2]));
  expect(watched.watchedIdsForTitle(9999)).toEqual(new Set());
});
