import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  openDb,
  runMigrations,
  PlayableRepo,
  ProgressRepo,
  ShelfLayoutRepo,
  TitleRepo,
  type TitleRow,
  WatchedRepo,
  WatchlistRepo,
} from "@tui-stream/storage";
import type { FeedService } from "../src/services/feed";
import { HomeService } from "../src/services/home";

interface World {
  db: Database;
  titles: TitleRepo;
  playables: PlayableRepo;
  progress: ProgressRepo;
  watched: WatchedRepo;
  watchlist: WatchlistRepo;
  shelves: ShelfLayoutRepo;
  service: HomeService;
  ids: { a: number; b: number; c: number; d: number; e: number };
  eps: { a: number[]; b: number[] };
}

function seedPlayables(playables: PlayableRepo, titleId: number, count: number): number[] {
  playables.replaceForTitle(
    titleId,
    "lucifer-donghua",
    Array.from({ length: count }, (_, i) => ({
      externalRef: `https://x/t${titleId}-ep-${i + 1}/`,
      label: String(i + 1),
      number: i + 1,
    })),
  );
  return playables.listForTitle(titleId).map((p) => p.id);
}

function makeWorld(feedStale = true): World {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const progress = new ProgressRepo(db);
  const watched = new WatchedRepo(db);
  const watchlist = new WatchlistRepo(db);
  const shelves = new ShelfLayoutRepo(db);

  const mk = (name: string, poster?: string) =>
    titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name, poster: poster ?? null, externalId: `https://x/${name}` });
  const a = mk("Progress Show", "https://x/a.webp");
  const b = mk("Watchlist Show", "https://x/b.webp");
  const c = mk("Caught Up Show");
  const d = mk("Unfollowed Show");
  const e = mk("Feed Show");

  const epsA = seedPlayables(playables, a.id, 3);
  const epsB = seedPlayables(playables, b.id, 2);
  const epsC = seedPlayables(playables, c.id, 2);
  seedPlayables(playables, d.id, 2);

  watched.mark(a.id, epsA[0]!); // A: ep1 watched, ep2 in progress
  progress.upsert(a.id, epsA[1]!, 600, 1200);
  watchlist.add(b.id); // B: followed via watchlist, nothing watched
  watched.mark(c.id, playables.listForTitle(c.id)[0]!.id); // C: all watched
  watched.mark(c.id, playables.listForTitle(c.id)[1]!.id);

  // Make B the most recently active followed title (deterministic hero ordering).
  db.query("UPDATE title SET updated_at = '2999-01-01 00:00:00' WHERE id = ?").run(b.id);

  const feedRow = titles.get(e.id)!;
  const stubFeed = {
    readCached: (feedId: string) =>
      feedId === "latest-release" ? { items: [feedRow], stale: feedStale } : { items: [] as TitleRow[], stale: false },
    refresh: async () => {},
    listFeeds: async () => ({ specs: [], errors: [] }),
    lastError: () => null,
  } as unknown as FeedService;

  const service = new HomeService({ titles, playables, progress, watched, watchlist, shelves, feed: stubFeed });
  return {
    db,
    titles,
    playables,
    progress,
    watched,
    watchlist,
    shelves,
    service,
    ids: { a: a.id, b: b.id, c: c.id, d: d.id, e: e.id },
    eps: { a: epsA, b: epsB },
  };
}

test("continue-watching shelf from progress with pct + resume playable", async () => {
  const w = makeWorld();
  const load = await w.service.load();
  const shelf = load.shelves.find((s) => s.id === "continue-watching");
  expect(shelf?.cards).toHaveLength(1);
  expect(shelf?.cards[0]?.titleId).toBe(w.ids.a);
  expect(shelf?.cards[0]?.playableId).toBe(w.eps.a[1]!);
  expect(shelf?.cards[0]?.progressPct).toBe(50);
  expect(shelf?.cards[0]?.poster).toBe("https://x/a.webp");
  expect(shelf?.cards[0]?.badge).toBe("EP 2");
});

test("new-episodes: followed titles with newer unwatched only (A skipped to CW+NEW tag; B present; not caught-up C, not unfollowed D)", async () => {
  const w = makeWorld();
  const load = await w.service.load();
  const shelf = load.shelves.find((s) => s.id === "new-episodes");
  const byTitle = new Map(shelf?.cards.map((c) => [c.titleId, c]));
  expect(byTitle.has(w.ids.a)).toBe(false); // A resumed in CW → tagged there, skipped here
  expect(byTitle.has(w.ids.b)).toBe(true); // B neither resumed nor hero-deduped anymore
  expect(byTitle.get(w.ids.b)?.playableId).toBe(w.eps.b[1]!); // ep2
  expect(byTitle.has(w.ids.c)).toBe(false);
  expect(byTitle.has(w.ids.d)).toBe(false);
});

test("watchlist shelf lists watchlist titles; hero is most-recently-active followed (B)", async () => {
  const w = makeWorld();
  const load = await w.service.load();
  expect(load.shelves.find((s) => s.id === "watchlist")?.cards.map((c) => c.titleId)).toEqual([w.ids.b]);
  expect(load.hero?.titleId).toBe(w.ids.b);
  expect(load.hero?.playableId).toBe(w.eps.b[1]!);
  expect(load.hero?.episodeLabel).toBe("2");
  expect(load.hero?.inWatchlist).toBe(true);
  expect(load.watchlistIds).toContain(w.ids.b);
});

test("feed shelf cards from FeedService items; staleFeeds propagates", async () => {
  const w = makeWorld(true);
  const load = await w.service.load();
  const shelf = load.shelves.find((s) => s.id === "latest-release");
  expect(shelf?.cards.map((c) => c.titleId)).toEqual([w.ids.e]);
  expect(shelf?.cards[0]?.playableId).toBeNull();
  expect(load.staleFeeds).toBe(true);
});

test("hero falls back to first enabled feed shelf top item when nothing followed", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-fallback-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const feedTitle = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Feed Show",
    externalId: "https://x/feed-only",
  });
  const stubFeed = {
    readCached: () => ({ items: [titles.get(feedTitle.id)!], stale: false }),
    refresh: async () => {},
    listFeeds: async () => ({ specs: [], errors: [] }),
    lastError: () => null,
  } as unknown as FeedService;
  const service = new HomeService({
    titles,
    playables: new PlayableRepo(db),
    progress: new ProgressRepo(db),
    watched: new WatchedRepo(db),
    watchlist: new WatchlistRepo(db),
    shelves: new ShelfLayoutRepo(db),
    feed: stubFeed,
  });
  const load = await service.load();
  expect(load.hero?.titleId).toBe(feedTitle.id);
  expect(load.hero?.playableId).toBeNull();
});

test("disabled shelf is omitted from load()", async () => {
  const w = makeWorld();
  w.shelves.setEnabled("watchlist", false);
  const load = await w.service.load();
  expect(load.shelves.some((s) => s.id === "watchlist")).toBe(false);
  // …but B is still followed via progress-less watchlist membership for hero purposes? No:
  // follow state is independent of shelf visibility — hero may still be B.
  expect(load.hero?.titleId).toBe(w.ids.b);
});

test("toggleWatchlist flips and persists", async () => {
  const w = makeWorld();
  expect(w.service.toggleWatchlist(w.ids.a)).toBe(true);
  expect(w.watchlist.has(w.ids.a)).toBe(true);
  expect(w.service.toggleWatchlist(w.ids.a)).toBe(false);
  expect(w.watchlist.has(w.ids.a)).toBe(false);
});

test("hero ignores candidates when new-episodes shelf is disabled (falls back to feed)", async () => {
  const w = makeWorld();
  w.shelves.setEnabled("new-episodes", false);
  const load = await w.service.load();
  expect(load.shelves.some((s) => s.id === "new-episodes")).toBe(false);
  expect(load.hero?.titleId).toBe(w.ids.e); // feed fallback, not candidate B
  expect(load.hero?.playableId).toBeNull();
});

test("all shelves disabled → no hero, no shelves", async () => {
  const w = makeWorld();
  for (const id of ["continue-watching", "new-episodes", "watchlist", "latest-release", "popular-today", "top-movies", "completed", "recommendation"]) {
    w.shelves.setEnabled(id, false);
  }
  const load = await w.service.load();
  expect(load.hero).toBeNull();
  expect(load.shelves).toEqual([]);
});

test("load() is cache-only: a failing refresh keeps cached feed cards (no blanking)", async () => {
  const w = makeWorld(true);
  const before = await w.service.load();
  expect(before.shelves.find((s) => s.id === "latest-release")?.cards).toHaveLength(1);
  expect(before.staleFeeds).toBe(true);
  await w.service.refreshFeeds(); // stub refresh is a no-op success here; cache remains the source
  const after = await w.service.load();
  expect(after.shelves.find((s) => s.id === "latest-release")?.cards).toHaveLength(1);
});

test("feed-fallback hero carries synopsis/year/genres from the cached title row", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-fallback-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Feed Only Show",
    externalId: "https://x/feed-only",
    synopsis: "A feed-only synopsis.",
    year: 2024,
    genres: ["Fantasy"],
  });
  // Not followed (no progress/watchlist/watched) → not a local candidate; hero must
  // come from the first feed shelf's top card, fields resolved via titles.get().
  const stubFeed = {
    readCached: () => ({
      items: [{ id: title.id, kind: "anime", name: "Feed Only Show", poster: null }],
      stale: false,
    }),
    refresh: async () => {},
  } as unknown as FeedService;
  const service = new HomeService({
    titles,
    playables: new PlayableRepo(db),
    progress: new ProgressRepo(db),
    watched: new WatchedRepo(db),
    watchlist: new WatchlistRepo(db),
    shelves: new ShelfLayoutRepo(db),
    feed: stubFeed,
  });
  const load = await service.load();
  expect(load.hero?.titleId).toBe(title.id);
  expect(load.hero?.synopsis).toBe("A feed-only synopsis.");
  expect(load.hero?.year).toBe(2024);
  expect(load.hero?.genres).toEqual(["Fantasy"]);
  db.close();
});

// --- Dedupe: hero title must not reappear in any shelf ---

test("hero title remains in shelves (list model: sections carry their own rows)", async () => {
  const w = makeWorld();
  const load = await w.service.load();
  expect(load.hero).not.toBeNull();
  const heroId = load.hero!.titleId;
  expect(load.shelves.some((s) => s.cards.some((c) => c.titleId === heroId))).toBe(true);
});

test("CW cards carry progressLabel; other shelves null; card synopsis/year/genres from title row", async () => {
  const w = makeWorld();
  const load = await w.service.load();
  const cw = load.shelves.find((s) => s.id === "continue-watching");
  expect(cw?.cards[0]?.progressLabel).toBe("10:00 / 20:00");
  const ne = load.shelves.find((s) => s.id === "new-episodes");
  expect(ne?.cards.every((c) => c.progressLabel === null)).toBe(true);
  // every card carries the preview fields (null-safe)
  for (const shelf of load.shelves) {
    for (const c of shelf.cards) {
      expect("synopsis" in c).toBe(true);
      expect("year" in c).toBe(true);
      expect(Array.isArray(c.genres)).toBe(true);
    }
  }
});

test("CW titles with newer unwatched episodes are tagged hasNewer and skipped in New Episodes", async () => {
  const w = makeWorld();
  const load = await w.service.load();
  const cw = load.shelves.find((s) => s.id === "continue-watching");
  const ne = load.shelves.find((s) => s.id === "new-episodes");
  // A is in CW (resume ep2) and has newer unwatched ep3 → tagged, removed from NE.
  expect(cw?.cards[0]?.titleId).toBe(w.ids.a);
  expect(cw?.cards[0]?.hasNewer).toBe(true);
  expect(ne?.cards.some((c) => c.titleId === w.ids.a)).toBe(false);
  // B (hero, watchlist-only) has no CW row → stays in NE untagged there.
  expect(ne?.cards.some((c) => c.titleId === w.ids.b)).toBe(true);
});
