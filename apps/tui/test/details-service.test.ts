import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, Registry, type Provider, type TitleDTO } from "@tui-stream/core";
import { openDb, runMigrations, PlayableRepo, ProgressRepo, ProviderRefRepo, TitleRepo, WatchedRepo } from "@tui-stream/storage";
import { DetailsService } from "../src/services/details";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function fakeProvider(over: Partial<Provider>): Provider {
  return {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async (ref: string) => ({ kind: "anime", name: "Great Show", externalId: ref }),
    playables: async () => [
      { externalRef: "https://x/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/ep-2/", label: "2", number: 2 },
    ],
    ...over,
  };
}

function setup(provider: Provider) {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-details-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const watched = new WatchedRepo(db);
  const progress = new ProgressRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Great Show",
    externalId: "https://x/show",
  });
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
    watched,
    progress,
    now: () => NOW,
  });
  return { service, titles, refs, playables, watched, progress, title };
}

test("cache younger than 5min is served without any provider call", async () => {
  let calls = 0;
  const counting = fakeProvider({
    details: async (ref: string) => {
      calls++;
      return { kind: "anime", name: "Great Show", externalId: ref };
    },
    playables: async () => {
      calls++;
      return [];
    },
  });
  const { service, titles, playables, title } = setup(counting);
  titles.setDetailsFetchedAt(title.id, iso(NOW - 60_000)); // 1min old
  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }], iso(NOW - 60_000));

  const view = await service.getDetails(title.id);
  expect(view.stale).toBe(false);
  expect(view.playables).toHaveLength(1);
  expect(calls).toBe(0);
});

test("cache older than 5min refreshes in the background and then serves fresh", async () => {
  let calls = 0;
  const counting = fakeProvider({
    details: async (ref: string) => {
      calls++;
      return { kind: "anime", name: "Great Show", externalId: ref };
    },
    playables: async () => {
      calls++;
      return [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }];
    },
  });
  const { service, titles, playables, title } = setup(counting);
  titles.setDetailsFetchedAt(title.id, iso(NOW - 6 * 60_000)); // 6min old
  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }], iso(NOW - 6 * 60_000));

  const view = await service.getDetails(title.id);
  expect(view.stale).toBe(true);
  await service.refresh(title.id); // joins the in-flight background refresh
  expect(calls).toBe(2);

  const after = await service.getDetails(title.id);
  expect(after.stale).toBe(false);
  expect(calls).toBe(2);
});

test("empty playables → stale=true and refresh populates DB (deduped in-flight)", async () => {
  let playablesCalls = 0;
  const counting = fakeProvider({
    playables: async () => {
      playablesCalls++;
      await new Promise((r) => setTimeout(r, 20));
      return [
        { externalRef: "https://x/ep-1/", label: "1", number: 1 },
        { externalRef: "https://x/ep-2/", label: "2", number: 2 },
      ];
    },
  });
  const { service, playables, title } = setup(counting);

  const first = await service.getDetails(title.id);
  expect(first.stale).toBe(true);
  expect(first.playables).toEqual([]);

  await Promise.all([service.refresh(title.id), service.refresh(title.id)]);
  expect(playablesCalls).toBe(1); // deduped
  expect(playables.listForTitle(title.id)).toHaveLength(2);
  expect(playables.latestFetchedAt(title.id)).toBe(iso(NOW));

  const after = await service.getDetails(title.id);
  expect(after.stale).toBe(false);
  expect(after.playables).toHaveLength(2);
});

test("expired stamps (>1h) → background refresh updates title + playables", async () => {
  const renamed = fakeProvider({
    details: async (ref: string) => ({ kind: "anime", name: "Great Show S2", externalId: ref }),
  });
  const { service, titles, playables, title } = setup(renamed);
  titles.setDetailsFetchedAt(title.id, iso(NOW - 2 * 3_600_000));
  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/old/", label: "99", number: 99 }], iso(NOW - 2 * 3_600_000));

  const view = await service.getDetails(title.id);
  expect(view.stale).toBe(true);
  expect(view.title.name).toBe("Great Show"); // cached served immediately

  await service.refresh(title.id);
  expect(titles.get(title.id)?.name).toBe("Great Show S2");
  expect(playables.listForTitle(title.id).map((p) => p.label)).toEqual(["1", "2"]);
});

test("refresh failure → cached view still returned, lastError set, no throw", async () => {
  const down = fakeProvider({
    details: async () => {
      throw new Error("site down");
    },
  });
  const { service, playables, title } = setup(down);
  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }], iso(NOW - 2 * 3_600_000));

  const view = await service.getDetails(title.id); // stale (old stamp) but cached exists
  expect(view.playables).toHaveLength(1);
  await service.refresh(title.id).catch(() => {}); // refresh may reject; getDetails must not
  expect(service.lastError()?.message).toBe("site down");
  const again = await service.getDetails(title.id);
  expect(again.playables).toHaveLength(1);
});

test("refresh preserves richer stored metadata when the details DTO is sparse", async () => {
  const sparse = fakeProvider({
    details: async (ref: string) => ({ kind: "anime", name: "Unknown title", externalId: ref, poster: null }),
  });
  const { service, titles, title } = setup(sparse);
  // Richer metadata learned earlier (e.g. from search): movie kind, genres, poster, real name.
  titles.upsertByProviderRef("lucifer-donghua", {
    kind: "movie",
    name: "Great Show: The Movie",
    genres: ["Drama"],
    poster: "https://x/poster.webp",
    externalId: "https://x/show",
  });

  await service.refresh(title.id);
  const row = titles.get(title.id)!;
  expect(row.genres).toEqual(["Drama"]);
  expect(row.poster).toBe("https://x/poster.webp");
  expect(row.kind).toBe("movie");
  expect(row.name).toBe("Great Show: The Movie");
});

test("manual provider_ref wins over automatic when both exist", async () => {
  const seen: string[] = [];
  const recording = fakeProvider({
    details: async (ref: string) => {
      seen.push(ref);
      return { kind: "anime", name: "Great Show", externalId: ref } as TitleDTO;
    },
  });
  const { service, refs, title } = setup(recording);
  refs.upsert(title.id, "lucifer-donghua", "https://x/manual-ref", 1, true);
  await service.refresh(title.id);
  expect(seen).toEqual(["https://x/manual-ref"]);
});

async function seededEps(w: ReturnType<typeof setup>) {
  await w.service.refresh(w.title.id);
  return w.playables.listForTitle(w.title.id);
}

test("toggleWatched marks unwatched targets and clears their progress", async () => {
  const w = setup(fakeProvider({}));
  const eps = await seededEps(w);
  w.progress.upsert(w.title.id, eps[0]!.id, 100, 1400);
  w.progress.upsert(w.title.id, eps[1]!.id, 50, 1400);
  expect(w.service.toggleWatched(w.title.id, eps.map((e) => e.id))).toEqual({ watched: true, count: 2 });
  expect([...w.watched.watchedIdsForTitle(w.title.id)].sort()).toEqual(eps.map((e) => e.id).sort());
  expect(w.progress.getByTitle(w.title.id)).toBeNull();
});

test("toggleWatched with a mixed set marks all watched", async () => {
  const w = setup(fakeProvider({}));
  const eps = await seededEps(w);
  w.watched.mark(w.title.id, eps[0]!.id);
  expect(w.service.toggleWatched(w.title.id, eps.map((e) => e.id))).toEqual({ watched: true, count: 2 });
  expect([...w.watched.watchedIdsForTitle(w.title.id)].sort()).toEqual(eps.map((e) => e.id).sort());
});

test("toggleWatched with all watched unmarks all and leaves progress", async () => {
  const w = setup(fakeProvider({}));
  const eps = await seededEps(w);
  for (const ep of eps) w.watched.mark(w.title.id, ep.id);
  w.progress.upsert(w.title.id, eps[0]!.id, 100, 1400);
  expect(w.service.toggleWatched(w.title.id, eps.map((e) => e.id))).toEqual({ watched: false, count: 2 });
  expect(w.watched.watchedIdsForTitle(w.title.id).size).toBe(0);
  expect(w.progress.getByTitle(w.title.id)?.playableId).toBe(eps[0]!.id);
});

test("toggleWatched ignores unknown ids", async () => {
  const w = setup(fakeProvider({}));
  await seededEps(w);
  expect(w.service.toggleWatched(w.title.id, [999_999])).toEqual({ watched: false, count: 0 });
  expect(w.watched.watchedIdsForTitle(w.title.id).size).toBe(0);
});
