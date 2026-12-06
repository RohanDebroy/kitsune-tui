import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TitleDTO } from "@tui-stream/core";
import { openDb, runMigrations } from "../src/db";
import { PlayableRepo, ProviderRefRepo, TitleRepo } from "../src/titles";

function freshRepos() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-titles-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  return { db, titles: new TitleRepo(db), refs: new ProviderRefRepo(db), playables: new PlayableRepo(db) };
}

const dto = (over: Partial<TitleDTO> = {}): TitleDTO => ({
  kind: "anime",
  name: "The Great Ruler [Da Zhuzai]",
  genres: ["Action"],
  externalId: "https://luciferdonghua.in/anime/the-great-ruler-2023/",
  ...over,
});

test("upsertByProviderRef inserts then updates same title (stable id, ref reused)", () => {
  const { titles, refs } = freshRepos();
  const first = titles.upsertByProviderRef("lucifer-donghua", dto());
  const second = titles.upsertByProviderRef(
    "lucifer-donghua",
    dto({ name: "The Great Ruler Season 2", poster: "https://x/p.webp", latestEpisodeLabel: "52" }),
  );
  expect(second.id).toBe(first.id);
  expect(second.name).toBe("The Great Ruler Season 2");
  expect(second.poster).toBe("https://x/p.webp");
  expect(titles.list()).toHaveLength(1);
  expect(refs.listForTitle(first.id)).toEqual([
    { provider: "lucifer-donghua", externalId: dto().externalId, confidence: 1, manual: false },
  ]);
  expect(titles.findByNameKey("the great ruler season 2")?.id).toBe(first.id);
  expect(titles.get(first.id)?.genres).toEqual(["Action"]);
});

test("replaceForTitle replaces atomically and listForTitle sorts by number", () => {  const { titles, playables } = freshRepos();
  const title = titles.upsertByProviderRef("lucifer-donghua", dto());
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-2", label: "2", number: 2 },
    { externalRef: "https://x/ep-1", label: "1", number: 1 },
    { externalRef: "https://x/special", label: "Special" },
  ]);
  expect(playables.listForTitle(title.id).map((p) => p.label)).toEqual(["1", "2", "Special"]);

  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-9", label: "9", number: 9 },
  ]);
  expect(playables.listForTitle(title.id).map((p) => p.label)).toEqual(["9"]);
});

test("replaceForTitle preserves playable ids for surviving refs (progress/watched survive refresh)", async () => {
  const { db, titles, playables } = freshRepos();
  const { ProgressRepo, WatchedRepo } = await import("../src/progress");
  const progress = new ProgressRepo(db);
  const watched = new WatchedRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", dto());
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
  ]);
  const before = playables.listForTitle(title.id);
  const ep1 = before.find((p) => p.number === 1)!;
  const ep2 = before.find((p) => p.number === 2)!;
  progress.upsert(title.id, ep1.id, 300, 1200);
  watched.mark(title.id, ep1.id);

  // Refresh with same refs (changed labels) + ep2 removed, ep3 added.
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1 (remaster)", number: 1 },
    { externalRef: "https://x/ep-3/", label: "3", number: 3 },
  ]);
  const after = playables.listForTitle(title.id);
  expect(after.map((p) => p.number)).toEqual([1, 3]);
  expect(after.find((p) => p.number === 1)?.id).toBe(ep1.id); // id preserved
  expect(after.find((p) => p.number === 1)?.label).toBe("1 (remaster)");
  expect(progress.getByTitle(title.id)?.playableId).toBe(ep1.id); // progress survived
  expect(watched.has(ep1.id)).toBe(true); // watched survived
  expect(watched.has(ep2.id)).toBe(false); // removed episode's marks are gone with the row
});

test("corrupt aliases/genres JSON cells read back as empty arrays instead of throwing", () => {
  const { db, titles } = freshRepos();
  const title = titles.upsertByProviderRef("lucifer-donghua", dto());
  db.query("UPDATE title SET aliases = 'not-json', genres = '{broken' WHERE id = ?").run(title.id);
  const row = titles.get(title.id);
  expect(row?.aliases).toEqual([]);
  expect(row?.genres).toEqual([]);
  expect(titles.list()).toHaveLength(1);
});
