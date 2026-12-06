import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Fetcher, PageData } from "@tui-stream/core";
import { openDb, runMigrations, DownloadRepo, PlayableRepo, TitleRepo, WatchedRepo } from "@tui-stream/storage";
import { buildServices } from "../src/main";

const deadFetcher: Fetcher = {
  async get(url: string): Promise<PageData> {
    return { status: 404, finalUrl: url, html: "", headers: {} };
  },
  async post(url: string): Promise<PageData> {
    return { status: 404, finalUrl: url, html: "", headers: {} };
  },
};

test("composition root wires watched+downloads into DetailsService (icons/states live)", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-composition-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Wiring Show",
    externalId: "https://x/wiring",
  });
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
  ]);
  const eps = playables.listForTitle(title.id);
  new WatchedRepo(db).mark(title.id, eps[0]!.id);
  const downloads = new DownloadRepo(db);
  const row = downloads.enqueue(title.id, eps[1]!.id);
  downloads.update(row.id, { status: "done", path: "/dl/Wiring Show EP2.mp4" });

  const services = buildServices(db, deadFetcher);
  const view = await services.details.getDetails(title.id);
  expect(view.watchedIds).toContain(eps[0]!.id);
  expect(view.downloadStatusByPlayableId[eps[1]!.id]).toBe("done");
  db.close();
});
