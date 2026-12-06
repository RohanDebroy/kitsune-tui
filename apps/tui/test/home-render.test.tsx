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

function makeWorld() {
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

  const stubFeed = {
    getItems: async () => ({ items: [], stale: false }),
    refresh: async () => {},
    listFeeds: async () => ({ specs: [], errors: [] }),
    lastError: () => null,
  } as unknown as FeedService;

  const service = new HomeService({ titles, playables, progress, watched, watchlist, shelves, feed: stubFeed });
  return { service, watchlist, ids: { a: a.id, b: b.id }, epsA, epsB };
}

async function renderHome(setupFn: () => { service: HomeService; played: ShelfCard[]; opened: number[] }) {
  const { service, played, opened } = setupFn();
  const setup = await testRender(
    <HomeScreen service={service} onPlayCard={(c) => played.push(c)} onOpenDetails={(id) => opened.push(id)} />,
    { width: 80, height: 24 },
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
    expect(frame).toContain("Progress Show"); // first Continue Watching card visible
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
