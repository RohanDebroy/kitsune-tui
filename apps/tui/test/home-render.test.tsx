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
import { HomeScreen, wrapLines } from "../src/ui/screens";
import { ChromeRowsContext } from "../src/ui/chrome";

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

test("initial focus is the hero row; Enter plays the hero episode", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }));
  try {
    const frame = setup.captureCharFrame();
    const heroLine = frame.split("\n").find((l) => l.includes("▶") && l.includes("Watchlist Show"));
    expect(heroLine).toBeTruthy();
    expect(frame).toContain("Continue Watching");
    expect(frame).toContain("New Episodes");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.ids.b);
    expect(played[0]?.playableId).toBe(w.epsB[1]!.id);
  } finally {
    setup.renderer.destroy();
  }
});

test("↑↓ moves focus across items and section boundaries; ←/→ jump sections", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }));
  try {
    const markerLine = () => setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    // initial: hero B in New Episodes (A skipped there — it's in CW with NEW tag)
    expect(markerLine()).toContain("Watchlist Show");
    setup.mockInput.pressArrow("down"); // -> B (My Watchlist)
    await setup.renderOnce();
    expect(markerLine()).toContain("Watchlist Show");
    setup.mockInput.pressArrow("left"); // previous section's first item (New Episodes B)
    await setup.renderOnce();
    expect(markerLine()).toContain("Watchlist Show");
    setup.mockInput.pressArrow("left"); // -> Continue Watching A
    await setup.renderOnce();
    expect(markerLine()).toContain("Progress Show");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played[0]?.playableId).toBe(w.epsA[1]!.id); // CW resume episode
  } finally {
    setup.renderer.destroy();
  }
});

test("g/G and PgUp/PgDn jump through the list", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }));
  try {
    const markerLine = () => setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    setup.mockInput.pressKey("g"); // first item = CW A
    await setup.renderOnce();
    expect(markerLine()).toContain("Progress Show");
    setup.mockInput.pressKey("G"); // last item = B (My Watchlist)
    await setup.renderOnce();
    expect(markerLine()).toContain("Watchlist Show");
    setup.mockInput.pressKey("\x1b[5~"); // PageUp raw sequence
    await setup.renderOnce();
    expect(markerLine()).toContain("Progress Show");
  } finally {
    setup.renderer.destroy();
  }
});

test("'i' opens details for the focused item; 'a' toggles its watchlist and persists", async () => {
  const w = makeWorld();
  const opened: number[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened }));
  try {
    setup.mockInput.pressKey("i");
    await setup.renderOnce();
    expect(opened).toEqual([w.ids.b]); // hero B initially focused

    setup.mockInput.pressKey("a"); // toggle B off the watchlist
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(w.watchlist.has(w.ids.b)).toBe(false);
    // B no longer followed: its rows vanish after reload; focus stays valid on A.
    expect(setup.captureCharFrame()).toContain("Progress Show");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
  } finally {
    setup.renderer.destroy();
  }
});

test("no-hero home focuses the first item (Enter plays it)", async () => {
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
    expect(frame).toContain("My Watchlist");
    expect(frame.split("\n").some((l) => l.includes("▶") && l.includes("Lonely Show"))).toBe(true);
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.id);
    expect(played[0]?.playableId).toBeNull();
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
    progressLabel: null, hasNewer: false, synopsis: null, year: null, genres: [],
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

// --- List + preview (2026-12-07): preview pane follows focus ---

test("preview pane follows focus: CW progressLabel, NE synopsis, hidden at narrow widths", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 120, height: 40 });
  try {
    const frame = setup.captureCharFrame();
    // Initial focus = hero B (New Episodes): preview shows its synopsis (only in preview).
    expect(frame).toContain("Mu Chen");
    setup.mockInput.pressArrow("left"); // jump to Continue Watching (A)
    await setup.renderOnce();
    const cwFrame = setup.captureCharFrame();
    expect(cwFrame).toContain("10:00 / 20:00"); // resume label in preview
    expect(cwFrame).not.toContain("Mu Chen"); // A has no synopsis; preview switched
  } finally {
    setup.renderer.destroy();
  }

  const narrow = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 80, height: 24 });
  try {
    // Below 90 cols the preview pane is hidden — synopsis (preview-only content) absent.
    expect(narrow.setup.captureCharFrame()).not.toContain("Mu Chen");
  } finally {
    narrow.setup.renderer.destroy();
  }
});

test("long titles ellipsize to one list line; marker follows G to the last item", async () => {
  const w = makeWorld();
  const titles = new TitleRepo(w.db);
  const playables = new PlayableRepo(w.db);
  const long = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "The Extremely Long Donghua Title That Goes On And On Forever And Ever",
    externalId: "https://x/long-title",
  });
  playables.replaceForTitle(long.id, "lucifer-donghua", [
    { externalRef: "https://x/long-title/ep-1/", label: "1", number: 1 },
  ]);
  w.watchlist.add(long.id);
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 100, height: 40 });
  try {
    const lines = setup.captureCharFrame().split("\n");
    const titleLine = lines.find((l) => l.includes("Extremely")) ?? "";
    expect(titleLine).toContain("…");
    expect(titleLine).not.toContain("Forever");
    setup.mockInput.pressKey("G");
    await setup.renderOnce();
    const marker = setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    expect(marker.length).toBeGreaterThan(2); // marker sits on a real title line (last item)
  } finally {
    setup.renderer.destroy();
  }
});

test("wrapLines caps lines and width, ellipsizes when cut", () => {
  const long = "word ".repeat(60).trim();
  const lines = wrapLines(long, 20, 2);
  expect(lines.length).toBe(2);
  for (const l of lines) expect(l.length).toBeLessThanOrEqual(20);
  expect(lines[1]).toContain("…");
  expect(wrapLines("short text", 20, 2)).toEqual(["short text"]);
  expect(wrapLines("one two three four five", 11, 2)).toEqual(["one two", "three four…"]);
});

// --- Review fix pass: focus lifecycle, preview budget, overflow windowing ---

test("focus follows the same title across watchlist-toggle reload (no hero teleport)", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }));
  try {
    setup.mockInput.pressArrow("left"); // NE hero B -> Continue Watching A
    await setup.renderOnce();
    setup.mockInput.pressKey("a"); // add A to watchlist → reload
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    const marker =
      setup.captureCharFrame().split("\n").find((l) => l.includes("▶") && l.includes("Progress")) ?? "";
    expect(marker).toBeTruthy(); // still on A, not teleported back to hero B
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played[0]?.playableId).toBe(w.epsA[1]!.id); // A resume episode
  } finally {
    setup.renderer.destroy();
  }
});

test("preview at 100x24: CW progress label visible (poster height budgeted)", async () => {
  const w = makeWorld();
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 100, height: 24 });
  try {
    setup.mockInput.pressArrow("left"); // -> Continue Watching A
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("10:00 / 20:00");
    expect(frame).toContain("50%");
  } finally {
    setup.renderer.destroy();
  }
});

test("preview pane never overflows into the mini-player row (App-like layout, worst-case card)", async () => {
  // CW card with every preview element (NEW + progress + synopsis + 2-line
  // meta) at 101x24: poster 8 + fixed 10 = 18 rows vs content height 14.
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-ovf-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const playables = new PlayableRepo(db);
  const progress = new ProgressRepo(db);
  const watchlist = new WatchlistRepo(db);
  const t = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "The Great Ruler Season 2",
    externalId: "https://x/gr/",
    year: 2026,
    genres: ["Action", "Adventure", "Fantasy"],
    synopsis: "Mu Chen journeys through the Great Thousand Worlds seeking the path to the Divine Realm. ".repeat(3),
  });
  playables.replaceForTitle(t.id, "lucifer-donghua", [1, 2, 3].map((n) => ({ externalRef: `https://x/gr/ep-${n}/`, label: String(n), number: n })));
  progress.upsert(t.id, playables.listForTitle(t.id)[1]!.id, 600, 1200);
  db.query("UPDATE title SET updated_at = '2999-01-01 00:00:00' WHERE id = ?").run(t.id);
  const stubFeed = {
    readCached: () => ({ items: [], stale: false }),
    refresh: async () => {},
    listFeeds: async () => ({ specs: [], errors: [] }),
    lastError: () => null,
  } as unknown as import("../src/services/feed").FeedService;
  const service = new HomeService({ titles, playables, progress, watched: new WatchedRepo(db), watchlist, shelves: new ShelfLayoutRepo(db), feed: stubFeed });
  // App chrome: header 4 + footer 3 = 7 rows, mini-player 3 (context value).
  const setup = await testRender(
    <ChromeRowsContext.Provider value={3}>
      <box flexDirection="column" width={101} height={24}>
        <box height={4}><text>HEADER</text></box>
        <box flexGrow={1}>
          <HomeScreen service={service} onPlayCard={() => {}} onOpenDetails={() => {}} />
        </box>
        <box height={3} backgroundColor="#131c29">
          <text>MINI-TITLE-ROW</text>
          <text>MINI-TRANSPORT-ROW</text>
          <text>MINI-SEEK-ROW</text>
        </box>
        <box height={3}><text>FOOTER</text></box>
      </box>
    </ChromeRowsContext.Provider>,
    { width: 101, height: 24 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    setup.mockInput.pressKey("g"); // CW card: NEW + progress + synopsis + meta
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const hintIdx = lines.findIndex((l) => l.includes("enter play · i info · a watchlist"));
    const miniIdx = lines.findIndex((l) => l.includes("MINI-TITLE-ROW"));
    expect(hintIdx).toBeGreaterThanOrEqual(0); // hint rendered (not pushed off/overwritten)
    expect(miniIdx).toBeGreaterThan(hintIdx); // hint strictly above the mini-bar
    expect(lines[hintIdx]).not.toContain("MINI-TITLE-ROW"); // no shared row
  } finally {
    setup.renderer.destroy();
  }
});

test("overflow list (35 items) at 80x24: G and PgDn land on visible marker rows", async () => {
  const w = makeWorld();
  const titles = new TitleRepo(w.db);
  const playables = new PlayableRepo(w.db);
  for (let i = 1; i <= 16; i++) {
    const t = titles.upsertByProviderRef("lucifer-donghua", {
      kind: "anime",
      name: `Filler Title ${String(i).padStart(2, "0")}`,
      externalId: `https://x/filler-${i}`,
    });
    playables.replaceForTitle(t.id, "lucifer-donghua", [
      { externalRef: `https://x/filler-${i}-ep-1/`, label: "1", number: 1 },
      { externalRef: `https://x/filler-${i}-ep-2/`, label: "2", number: 2 },
    ]);
    w.watchlist.add(t.id);
    const ts = new Date(Date.parse("2026-01-01T00:00:00Z") + i * 3_600_000).toISOString();
    w.db.query("UPDATE title SET updated_at = ? WHERE id = ?").run(ts, t.id);
  }
  const { setup } = await renderHome(() => ({ service: w.service, played: [], opened: [] }), { width: 80, height: 24 });
  try {
    const markerLine = () =>
      setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    setup.mockInput.pressKey("g"); // first item (CW A)
    await setup.renderOnce();
    expect(markerLine()).toContain("Progress Show");
    setup.mockInput.pressKey("\x1b[6~"); // PageDown raw sequence (+10)
    await setup.renderOnce();
    expect(markerLine()).toContain("Filler Title 08");
    setup.mockInput.pressKey("G"); // last item = B (watchlist lists newest-added last in flat order)
    await setup.renderOnce();
    expect(markerLine()).toContain("Watchlist Show");
  } finally {
    setup.renderer.destroy();
  }
});

test("feed preview with absent title row degrades cleanly and fetches preview poster", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-home-feedprev-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const { ImageService } = await import("../src/services/images");
  const fetched: string[] = [];
  const images = new ImageService({
    cacheDir: join(mkdtempSync(join(tmpdir(), "tui-stream-feedprev-img-")), "cache"),
    fetchFn: async (url: string) => {
      fetched.push(url);
      return new Response(Uint8Array.from({ length: 16 }, (_, i) => i));
    },
  });
  const stubFeed = {
    readCached: () => ({
      items: [{ id: 4242, kind: "anime", name: "Ghost Feed Title", poster: "https://img.example/ghost.webp" }],
      stale: false,
    }),
    refresh: async () => {},
  } as unknown as FeedService;
  const service = new HomeService({
    titles: new TitleRepo(db),
    playables: new PlayableRepo(db),
    progress: new ProgressRepo(db),
    watched: new WatchedRepo(db),
    watchlist: new WatchlistRepo(db),
    shelves: new ShelfLayoutRepo(db),
    feed: stubFeed,
  });
  const setup = await testRender(<HomeScreen service={service} images={images} protocol="blocks" />, { width: 120, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Ghost Feed Title");
    expect(frame).toContain("anime"); // preview meta falls back to kind only (no title row)
    expect(frame).not.toContain("undefined");
    expect(fetched).toContain("https://img.example/ghost.webp"); // preview poster requested
  } finally {
    setup.renderer.destroy();
  }
});

// --- Mouse support: click focus/play, wheel, preview click ---

test("mouse: click row focuses it; clicking the focused row plays it", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }), { width: 100, height: 40 });
  try {
    const markerLine = () =>
      setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    expect(markerLine()).toContain("Watchlist Show"); // initial focus = hero B (NE)

    await setup.mockMouse.click(10, 3); // CW A row (first item block)
    await setup.renderOnce();
    expect(markerLine()).toContain("Progress Show");

    await setup.mockMouse.click(10, 10); // B (NE) row -> focus only, no play yet
    await setup.renderOnce();
    expect(played).toHaveLength(0);
    expect(markerLine()).toContain("Watchlist Show");

    await setup.mockMouse.click(10, 10); // already focused -> play
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.ids.b);
  } finally {
    setup.renderer.destroy();
  }
});

test("mouse: wheel scroll moves focus; preview poster click plays focused item", async () => {
  const w = makeWorld();
  const played: ShelfCard[] = [];
  const { setup } = await renderHome(() => ({ service: w.service, played, opened: [] }), { width: 100, height: 40 });
  try {
    const markerLine = () =>
      setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    expect(markerLine()).toContain("Watchlist Show"); // initial B (NE)

    await setup.mockMouse.scroll(10, 10, "up"); // wheel up -> CW A
    await setup.renderOnce();
    expect(markerLine()).toContain("Progress Show");

    await setup.mockMouse.click(65, 5); // preview poster area
    await setup.renderOnce();
    expect(played).toHaveLength(1);
    expect(played[0]?.titleId).toBe(w.ids.a);
  } finally {
    setup.renderer.destroy();
  }
});

test("home loading state shows animated spinner while first load is pending", async () => {
  const stubService = {
    load: () => new Promise(() => {}), // never resolves
    refreshFeeds: async () => {},
    toggleWatchlist: () => false,
  } as unknown as HomeService;
  const setup = await testRender(<HomeScreen service={stubService} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Loading home");
    expect(frame).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
  } finally {
    setup.renderer.destroy();
  }
});

