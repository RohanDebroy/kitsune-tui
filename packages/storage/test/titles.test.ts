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

test("corrupt aliases/genres JSON cells read back as empty arrays instead of throwing", () => {
  const { db, titles } = freshRepos();
  const title = titles.upsertByProviderRef("lucifer-donghua", dto());
  db.query("UPDATE title SET aliases = 'not-json', genres = '{broken' WHERE id = ?").run(title.id);
  const row = titles.get(title.id);
  expect(row?.aliases).toEqual([]);
  expect(row?.genres).toEqual([]);
  expect(titles.list()).toHaveLength(1);
});
