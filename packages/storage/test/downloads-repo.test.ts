import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, runMigrations, DownloadRepo, PlayableRepo, TitleRepo } from "../src/index";

function setup() {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-dl-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const downloads = new DownloadRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Download Show",
    externalId: "https://x/show",
  });
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
    { externalRef: "https://x/ep-3/", label: "3", number: 3 },
  ]);
  const eps = playables.listForTitle(title.id);
  return { db, downloads, titleId: title.id, eps };
}

test("enqueue creates queued row; dedupe while active; done returned as-is; failed resets to queued", () => {
  const { downloads, titleId, eps } = setup();
  const first = downloads.enqueue(titleId, eps[0]!.id);
  expect(first.status).toBe("queued");
  const again = downloads.enqueue(titleId, eps[0]!.id);
  expect(again.id).toBe(first.id);

  downloads.update(first.id, { status: "done", path: "/dl/show-ep1.mp4" });
  const afterDone = downloads.enqueue(titleId, eps[0]!.id);
  expect(afterDone.id).toBe(first.id);
  expect(afterDone.status).toBe("done");

  const second = downloads.enqueue(titleId, eps[1]!.id);
  downloads.update(second.id, { status: "failed", error: "boom" });
  const retried = downloads.enqueue(titleId, eps[1]!.id);
  expect(retried.id).toBe(second.id);
  expect(retried.status).toBe("queued");
  expect(retried.error).toBeNull();
});

test("update round-trips pid/bytes/path/error; list joins names in queue order", () => {
  const { downloads, titleId, eps } = setup();
  const a = downloads.enqueue(titleId, eps[0]!.id);
  const b = downloads.enqueue(titleId, eps[1]!.id);
  downloads.update(a.id, { status: "downloading", pid: 4242, bytesDone: 500, bytesTotal: 1000 });
  const listed = downloads.list();
  expect(listed.map((r) => r.id)).toEqual([a.id, b.id]);
  expect(listed[0]).toMatchObject({ status: "downloading", pid: 4242, bytesDone: 500, bytesTotal: 1000, titleName: "Download Show", epLabel: "1" });
  expect(listed[1]?.epLabel).toBe("2");
});

test("move swaps created_at with neighbour (queue order follows)", async () => {
  const { downloads, titleId, eps } = setup();
  const a = downloads.enqueue(titleId, eps[0]!.id);
  await new Promise((r) => setTimeout(r, 5));
  const b = downloads.enqueue(titleId, eps[1]!.id);
  await new Promise((r) => setTimeout(r, 5));
  const c = downloads.enqueue(titleId, eps[2]!.id);
  downloads.move(c.id, -1);
  expect(downloads.list().map((r) => r.id)).toEqual([a.id, c.id, b.id]);
  downloads.move(a.id, 1);
  expect(downloads.list().map((r) => r.id)).toEqual([c.id, a.id, b.id]);
  downloads.move(a.id, 1);
  expect(downloads.list().map((r) => r.id)).toEqual([c.id, b.id, a.id]);
  downloads.move(a.id, 1); // already last: no-op, no throw
  expect(downloads.list().map((r) => r.id)).toEqual([c.id, b.id, a.id]);
});

test("clearDone removes done+cancelled only; activeForPlayable/donePathForPlayable", () => {
  const { downloads, titleId, eps } = setup();
  const done = downloads.enqueue(titleId, eps[0]!.id);
  downloads.update(done.id, { status: "done", path: "/dl/ep1.mp4" });
  const cancelled = downloads.enqueue(titleId, eps[1]!.id);
  downloads.update(cancelled.id, { status: "cancelled" });
  const queued = downloads.enqueue(titleId, eps[2]!.id);

  expect(downloads.donePathForPlayable(eps[0]!.id)).toBe("/dl/ep1.mp4");
  expect(downloads.donePathForPlayable(eps[1]!.id)).toBeNull();
  expect(downloads.activeForPlayable(eps[2]!.id)?.id).toBe(queued.id);

  downloads.clearDone();
  expect(downloads.list().map((r) => r.id)).toEqual([queued.id]);
  expect(downloads.donePathForPlayable(eps[0]!.id)).toBeNull();
});
