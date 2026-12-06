import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import {
  openDb,
  runMigrations,
  PlayableRepo,
  ProgressRepo,
  ShelfLayoutRepo,
  TitleRepo,
  WatchedRepo,
  WatchlistRepo,
} from "@tui-stream/storage";
import { HomeService, type ShelfCard } from "../src/services/home";
import type { FeedService } from "../src/services/feed";
import { HomeScreen } from "../src/ui/screens";

function makeWorld(opts?: { heroSynopsis?: string | null }) {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-ui-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const progress = new ProgressRepo(db);
  const watched = new WatchedRepo(db);
  const watchlist = new WatchlistRepo(db);
  const shelves = new ShelfLayoutRepo(db);

  const mk = (name: string) =>
    titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name, externalId: `https://x/${name}` });
  const a = mk("Progress Show");
  const b = mk("Watchlist Show");
  const seed = (titleId: number, count: number) => {
    playables.replaceForTitle(
      titleId,
      "lucifer-donghua",
      Array.from({ length: count }, (_, i) => ({
        externalRef: `https://x/t${titleId}-ep-${i + 1}/`,
        label: String(i + 1),
        number: i + 1,
      })),
    );
    return playables.listForTitle(titleId);
  };
  const epsA = seed(a.id, 3);
  const epsB = seed(b.id, 2);
  watched.mark(a.id, epsA[0]!.id);
  progress.upsert(a.id, epsA[1]!.id, 600, 1200);
  watchlist.add(b.id);
  db.query("UPDATE title SET updated_at = '2999-01-01 00:00:00' WHERE id = ?").run(b.id);
  if (opts?.heroSynopsis !== null) {
    const synopsis =
      opts?.heroSynopsis ??
      "Mu Chen journeys through the Great Thousand Worlds seeking the path to the Divine Realm and beyond. ".repeat(3);
    db.query("UPDATE title SET synopsis = ?, year = 2026 WHERE id = ?").run(synopsis, b.id);
  }

  const stubFeed = {
    readCached: () => ({ items: [], stale: false }),
    refresh: async () => {},
    listFeeds: async () => ({ specs: [], errors: [] }),
    lastError: () => null,
  } as unknown as FeedService;

  const service = new HomeService({ titles, playables, progress, watched, watchlist, shelves, feed: stubFeed });
  return { service, watchlist, db, ids: { a: a.id, b: b.id }, epsA, epsB };
}

async function renderHome(
  setupFn: () => { service: HomeService; played: ShelfCard[]; opened: number[] },
  dims: { width: number; height: number } = { width: 80, height: 24 },
) {
  const { service, played, opened } = setupFn();
  const setup = await testRender(
    <HomeScreen service={service} onPlayCard={(c) => played.push(c)} onOpenDetails={(id) => opened.push(id)} />,
    dims,
  );
  await setup.renderOnce();
  await new Promise((r) => setTimeout(r, 80));
  await setup.renderOnce();
  return { setup, played, opened };
}

test("renders hero (most-recent followed) + shelf titles and cards without clipping the first card", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }));
  try {
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Watchlist Show"); // hero (B, most recently active)
    expect(frame).toContain("Continue Watching");
    expect(frame).toContain("Progress Sh"); // first CW card title (ellipsized at 12-cell floor width)
    expect(frame).toContain("50%"); // progress pct on the resume card
  } finally {
    setup.renderer.destroy();
  }
});

test("Down + Enter plays the Continue Watching resume card", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }));
  try {
    setup.mockInput.pressArrow("down"); // hero -> Continue Watching
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.ids.a);
    expect(played[0]?.playableId).toBe(w.epsA[1]!.id);
  } finally {
    setup.renderer.destroy();
  }
});

test("G jumps to last card in shelf; Enter plays it", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }));
  try {
    setup.mockInput.pressArrow("down"); // Continue Watching
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // New Episodes (A ep3, B ep2)
    await setup.renderOnce();
    setup.mockInput.pressKey("G"); // last card = B (activity order: B first actually — assert by titleId set below)
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    // New Episodes order is activity-desc (B first, A second) → last card is A.
    expect(played[0]?.titleId).toBe(w.ids.a);
    expect(played[0]?.playableId).toBe(w.epsA[2]!.id);
  } finally {
    setup.renderer.destroy();
  }
});

test("'i' opens details for the hero; 'a' toggles hero watchlist off and persists", async () => {
  const w = makeWorld();
  const opened: number[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened }));
  try {
    setup.mockInput.pressKey("i");
    await setup.renderOnce();
    expect(opened).toEqual([w.ids.b]);

    setup.mockInput.pressKey("a");
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(w.watchlist.has(w.ids.b)).toBe(false);
    expect(setup.captureCharFrame()).toContain("Removed from watchlist");
  } finally {
    setup.renderer.destroy();
  }
});

test("no-hero home still focuses the first shelf (Enter plays its card)", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-nohero-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const watchlist = new WatchlistRepo(db);
  const w = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Lonely Show",
    externalId: "https://x/lonely",
  });
  watchlist.add(w.id); // followed, but no playables cached → no candidate, no hero
  const stubFeed = {
    readCached: () => ({ items: [], stale: false }),
    refresh: async () => {},
    listFeeds: async () => ({ specs: [], errors: [] }),
    lastError: () => null,
  } as unknown as FeedService;
  const service = new HomeService({
    titles,
    playables: new PlayableRepo(db),
    progress: new ProgressRepo(db),
    watched: new WatchedRepo(db),
    watchlist,
    shelves: new ShelfLayoutRepo(db),
    feed: stubFeed,
  });
  const played: ShelfCard[] = [];
  const setup = await testRender(
    <HomeScreen service={service} onPlayCard={(c) => played.push(c)} onOpenDetails={() => {}} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Lonely Sh"); // focused card title (marker + ellipsis at floor width)
    expect(frame).toContain("My Watchlist · 1"); // shelf header (count format); focus shown by card ▶ marker
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.id);
    expect(played[0]?.playableId).toBeNull();
  } finally {
    setup.renderer.destroy();
  }
});

test("toggling the focused watchlist card off keeps focus valid (Enter plays Continue Watching resume)", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }));
  try {
    // hero -> Continue Watching -> New Episodes -> My Watchlist (B)
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressKey("a"); // remove B from watchlist → shelf disappears
    await new Promise((r) => setTimeout(r, 120));
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.ids.a);
    expect(played[0]?.playableId).toBe(w.epsA[2]!.id); // focus fell back to hero (A's newest unwatched ep3)
  } finally {
    setup.renderer.destroy();
  }
});

test("stale load resolution cannot overwrite a newer snapshot (generation guard)", async () => {
  type Load = Awaited<ReturnType<HomeService["load"]>>;
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const card = (name: string): ShelfCard => ({
    titleId: 1, titleName: name, kind: "anime", poster: null, badge: null, playableId: null, progressPct: null,
    progressLabel: null, synopsis: null, year: null, genres: [],
  });
  const snap = (name: string, staleFeeds: boolean): Load => ({
    hero: null,
    shelves: [{ id: "watchlist", title: "My Watchlist", source: "local", cards: [card(name)] }],
    staleFeeds,
    watchlistIds: [1],
  });
  const loads: ReturnType<typeof deferred<Load>>[] = [];
  const refreshGate = deferred<void>();
  const stubService = {
    load: () => {
      const d = deferred<Load>();
      loads.push(d);
      return d.promise;
    },
    refreshFeeds: () => refreshGate.promise,
    toggleWatchlist: () => false,
  } as unknown as HomeService;

  const setup = await testRender(
    <HomeScreen service={stubService} onPlayCard={() => {}} onOpenDetails={() => {}} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    loads[0]!.resolve(snap("Show B", true)); // first load: stale feeds → effect awaits refreshFeeds
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Show B");

    refreshGate.resolve(); // effect resumes → starts load #2 (stale snapshot carrier)
    await new Promise((r) => setTimeout(r, 30));
    setup.mockInput.pressKey("a"); // toggle → runLoad starts load #3 (newer generation)
    await new Promise((r) => setTimeout(r, 20));
    loads[2]!.resolve(snap("Show C", false)); // newer snapshot lands first
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Show C");

    loads[1]!.resolve(snap("Show B", false)); // stale load resolves late — must be discarded
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Show C"); // newer snapshot kept
    expect(frame).not.toContain("Show B");
  } finally {
    setup.renderer.destroy();
  }
});

// --- Homepage redesign Task 2: hero panel ---

test("hero panel: EP·year meta + synopsis + play segment at 80x24 (budget now affords 2 synopsis lines)", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }));
  try {
    const frame = setup.captureCharFrame();
    expect(frame).toContain("EP2 · 2026"); // newest unwatched of hero title + year
    expect(frame).toContain("Mu Chen"); // synopsis fits at 24 rows with bleed chrome (h=5)
    expect(frame).toContain("Play EP2");
  } finally {
    setup.renderer.destroy();
  }
});

test("hero without synopsis/year renders clean meta (no placeholder gap)", async () => {
  const w = makeWorld({ heroSynopsis: null });
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }));
  try {
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Watchlist Show");
    expect(frame).toContain("EP2 · anime"); // meta falls back to kind, no year segment
    expect(frame).not.toContain("Mu Chen");
  } finally {
    setup.renderer.destroy();
  }
});

// --- Homepage redesign Task 3: shelf chrome + card anatomy ---

test("shelf headers carry count + inline hints; no standalone scaffolding lines", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }));
  try {
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Continue Watching · 1");
    expect(frame).not.toContain("shelves above");
    expect(frame).not.toContain("shelves below");

    setup.mockInput.pressArrow("down"); // hero -> Continue Watching
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // -> New Episodes (window shifts up)
    await setup.renderOnce();
    const shifted = setup.captureCharFrame();
    expect(shifted).toContain("New Episodes");
    expect(shifted).toContain("↑ more above");
    expect(shifted).not.toContain("shelves above");
  } finally {
    setup.renderer.destroy();
  }
});

test("tall terminal: CW progress bar row present; feed meta shows EP badge", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 100, height: 50 });
  try {
    const frame = setup.captureCharFrame();
    // Hero panel is compact now: border-to-border span ≤ 16 rows at tall heights.
    const linesAll = frame.split("\n");
    const topBorder = linesAll.findIndex((l) => l.includes("┌"));
    const bottomBorder = linesAll.findIndex((l) => l.includes("└"));
    expect(topBorder).toBeGreaterThanOrEqual(0);
    expect(bottomBorder - topBorder).toBeLessThanOrEqual(15);
    // Continue Watching bar spans the full 18-cell card width at tall heights.
    expect(/[█░]{18}/.test(frame)).toBe(true);
    expect(frame).toContain("50%"); // CW meta pct

    // New Episodes sits below the fold at this height until focused (window follows focus).
    setup.mockInput.pressArrow("down"); // hero -> Continue Watching
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // -> New Episodes
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("EP 3"); // New Episodes badge (A ep3 newest unwatched)
  } finally {
    setup.renderer.destroy();
  }
});

test("long titles ellipsize to one line; focus marker follows G jump", async () => {
  const w = makeWorld();
  const titles = new TitleRepo(w.db);
  const playables = new PlayableRepo(w.db);
  const long = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "The Extremely Long Donghua Title That Goes On",
    externalId: "https://x/long-title",
  });
  playables.replaceForTitle(long.id, "lucifer-donghua", [
    { externalRef: "https://x/long-title/ep-1/", label: "1", number: 1 },
  ]);
  w.watchlist.add(long.id);
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 100, height: 60 });
  try {
    const frame = setup.captureCharFrame();
    const titleLine = frame.split("\n").find((l) => l.includes("Extremely")) ?? "";
    expect(titleLine).toContain("…");
    expect(titleLine).not.toContain("Goes On");

    setup.mockInput.pressArrow("down"); // Continue Watching
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // New Episodes
    await setup.renderOnce();
    setup.mockInput.pressKey("G"); // last card in New Episodes
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▶");
  } finally {
    setup.renderer.destroy();
  }
});

// --- Homepage fix pass: hero long-text lines, hints matrix, all-fit tall ---

test("hero long title/genres/synopsis stay within their line budgets at 80x30", async () => {
  const w = makeWorld();
  w.db.query("UPDATE title SET name = ?, genres = ? WHERE id = ?").run(
    "The Extremely Long Donghua Title That Goes On And On",
    JSON.stringify(["Action", "Adventure", "Comedy", "Demons", "Fantasy", "Martial Art", "Re-Birth", "Romance", "Supernatural"]),
    w.ids.b,
  );
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 80, height: 30 });
  try {
    const lines = setup.captureCharFrame().split("\n");
    const titleIdx = lines.findIndex((l) => l.includes("Extremely"));
    expect(titleIdx).toBeGreaterThanOrEqual(0);
    const metaLine = lines[titleIdx + 1] ?? "";
    expect(metaLine).toContain("EP2"); // title fits one line (no wrap into meta)
    expect(metaLine).toContain("…"); // long genre list truncated on the meta line
    const playIdx = lines.findIndex((l) => l.includes("Play EP2"));
    expect(playIdx).toBeGreaterThan(titleIdx + 1);
    const synopsisLines = lines.slice(titleIdx + 2, playIdx).filter((l) => l.replace(/[│\s]/g, "").length > 0);
    expect(synopsisLines.length).toBeLessThanOrEqual(2);
  } finally {
    setup.renderer.destroy();
  }
});

test("tall terminal all-fit: dividers between shelves, no scroll hints", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 100, height: 80 });
  try {
    const frame = setup.captureCharFrame();
    const dividers = frame.split("\n").filter((l) => /^─{20,}\s*$/.test(l.trim()));
    expect(dividers.length).toBeGreaterThanOrEqual(2); // CW + New Episodes + My Watchlist
    expect(frame).not.toContain("more above");
    expect(frame).not.toContain("more shelves");
    expect(frame).toContain("My Watchlist · 1");
  } finally {
    setup.renderer.destroy();
  }
});

// --- Hero bleed + bottom peek (user feedback round 2) ---

test("next shelf peeks at the bottom edge instead of leaving void (footer intact)", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 100, height: 50 });
  try {
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Continue Watching · 1");
    expect(frame).toContain("New Episodes"); // peek shelf header + poster tops visible, clipped at bottom
    // Footer survival is asserted at App level (cockpit test) — standalone has no footer.
  } finally {
    setup.renderer.destroy();
  }
});

// --- Ultrawide hero panel cap ---

test("hero panel width caps at wide terminals instead of stretching full-width", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 200, height: 50 });
  try {
    const frame = setup.captureCharFrame();
    const topBorder = frame.split("\n").find((l) => l.includes("┌")) ?? "";
    const panelCells = topBorder.trim().length;
    expect(panelCells).toBeGreaterThan(80); // panel is substantial…
    expect(panelCells).toBeLessThanOrEqual(122); // …but not stretched across 200 cells
  } finally {
    setup.renderer.destroy();
  }
});
