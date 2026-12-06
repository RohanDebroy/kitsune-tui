import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { Aggregator, Registry, type Fetcher, type PageData, type Provider } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import { openDb, runMigrations, FeedCacheRepo, DownloadRepo, PlayableRepo, ProgressRepo, ProviderRefRepo, SettingsRepo, ShelfLayoutRepo, TitleRepo, WatchedRepo, WatchlistRepo } from "@tui-stream/storage";
import { App, type AppServices } from "../src/ui/App";
import { SearchService } from "../src/services/search";
import { DetailsService } from "../src/services/details";
import { PlaybackService } from "../src/services/playback";
import { DownloadService } from "../src/services/downloads";
import { ImageService } from "../src/services/images";
import { FeedService } from "../src/services/feed";
import { HomeService } from "../src/services/home";
import { FakeMpv } from "./fake-mpv";

const IMG_BYTES = Uint8Array.from(atob("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"), (c) => c.charCodeAt(0));
import { readFileSync } from "node:fs";

function makeServices(): AppServices {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-app-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const settings = new SettingsRepo(db);
  settings.set({ watchedAtPct: 85 });
  const deadFetcher = {
    async get(url: string) {
      return { status: 404, finalUrl: url, html: "", headers: {} };
    },
    async post(url: string) {
      return { status: 404, finalUrl: url, html: "", headers: {} };
    },
  };
  const aggregator = new Aggregator(
    new Registry([{ provider: createLuciferProvider(deadFetcher), priority: 10, enabled: true }]),
  );
  const search = new SearchService({ aggregator, titles: new TitleRepo(db), providerId: "lucifer-donghua" });
  const details = new DetailsService({
    aggregator,
    titles: new TitleRepo(db),
    refs: new ProviderRefRepo(db),
    playables: new PlayableRepo(db),
  });
  const playback = new PlaybackService({
    aggregator,
    titles: new TitleRepo(db),
    refs: new ProviderRefRepo(db),
    playables: new PlayableRepo(db),
    progress: new ProgressRepo(db),
    watched: new WatchedRepo(db),
    settings,
    launcher: new FakeMpv().launcher,
    mpvAvailable: true,
    socketPath: () => join(tmpdir(), `tui-stream-test-${Date.now()}-${Math.random()}.sock`),
    saveIntervalMs: 40,
  });
  const shelves = new ShelfLayoutRepo(db);
  const home = new HomeService({
    titles: new TitleRepo(db),
    playables: new PlayableRepo(db),
    progress: new ProgressRepo(db),
    watched: new WatchedRepo(db),
    watchlist: new WatchlistRepo(db),
    shelves,
    feed: new FeedService({
      aggregator,
      titles: new TitleRepo(db),
      feedCache: new FeedCacheRepo(db),
      providerId: "lucifer-donghua",
    }),
  });
  const downloads = new DownloadService({
    aggregator,
    titles: new TitleRepo(db),
    refs: new ProviderRefRepo(db),
    playables: new PlayableRepo(db),
    downloads: new DownloadRepo(db),
    settings,
  });
  return { search, settings, shelves, details, playback, downloads, images: new ImageService({ fetchFn: async () => new Response(IMG_BYTES), cacheDir: join(tmpdir(), `tui-stream-img-${Date.now()}`) }), home, queueCount: 0 };
}

test("shell shows header tabs and home empty state at 80x24", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250)); // HomeService.load() settles (dead fetcher → empty)
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("ANIME-TUI");
    expect(frame).toContain("Home");
    expect(frame).toContain("Search");
    expect(frame).toContain("Queue");
    expect(frame).toContain("Settings");
    expect(frame).toContain("Nothing here yet");
  } finally {
    setup.renderer.destroy();
  }
});

test("shell renders without crashing at 40x10", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 40, height: 10 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame.length).toBeGreaterThan(0);
    // Header text truncates at 40 cols (cosmetic); the requirement is: renders, no throw, body+footer present.
    expect(frame).toContain("Nothing here yet");
    expect(frame).toContain("enter play");
  } finally {
    setup.renderer.destroy();
  }
});

test("pressing '?' shows the help overlay; pressing '4' opens settings with persisted value", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("?");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Quit");

    setup.mockInput.pressKey("4");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Settings");
    expect(frame).toContain("85%"); // persisted watchedAtPct seeded in makeServices
    expect(frame).toContain("Latest Release"); // shelf toggle row
    expect(frame).toContain("Image mode");
    expect(frame).toContain("Show banner");
    expect(frame).toContain("Clear image cache"); // clear-cache action row
  } finally {
    setup.renderer.destroy();
  }
});

test("typing immediately after opening search shows the full query (input flexes; leading chars not clipped)", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 100, height: 24 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("2");
    await setup.renderOnce();
    await setup.mockInput.typeText("great ruler");
    await setup.renderOnce();
    const line = setup.captureCharFrame().split("\n").find((l) => l.includes("Search:")) ?? "";
    expect(line).toContain("great ruler");
  } finally {
    setup.renderer.destroy();
  }
});

test("search flow: typing a query then Enter opens details with episode rows", async () => {
  const ORIGIN = "https://luciferdonghua.in";
  const fixture = (name: string) => readFileSync(new URL(`../../../providers/lucifer/test/fixtures/${name}`, import.meta.url), "utf8");
  const page = (url: string, html: string): PageData => ({ status: 200, finalUrl: url, html, headers: {} });
  const fakeFetcher: Fetcher = {
    async get(url: string) {
      if (url.startsWith(`${ORIGIN}/wp-json/`)) return page(url, fixture("wp-search.json"));
      if (url === `${ORIGIN}/`) return page(url, fixture("home-page.html"));
      if (url === `${ORIGIN}/anime/the-great-ruler-2023/`) return page(url, fixture("hub-page.html"));
      if (url.includes("the-great-ep-")) return page(url, fixture("episode-page.html"));
      if (url.includes("the-great-ruler-da-zhuzai-episode-")) return page(url, fixture("episode-page.html"));
      return { status: 404, finalUrl: url, html: "", headers: {} };
    },
    async post(url: string) {
      return page(url, fixture("live-search.json"));
    },
  };
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-flow-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const aggregator = new Aggregator(
    new Registry([{ provider: createLuciferProvider(fakeFetcher), priority: 10, enabled: true }]),
  );
  const services: AppServices = {
    search: new SearchService({ aggregator, titles: new TitleRepo(db), providerId: "lucifer-donghua" }),
    settings: new SettingsRepo(db),
    details: new DetailsService({
      aggregator,
      titles: new TitleRepo(db),
      refs: new ProviderRefRepo(db),
      playables: new PlayableRepo(db),
    }),
    playback: new PlaybackService({
      aggregator,
      titles: new TitleRepo(db),
      refs: new ProviderRefRepo(db),
      playables: new PlayableRepo(db),
      progress: new ProgressRepo(db),
      watched: new WatchedRepo(db),
      settings: new SettingsRepo(db),
      launcher: new FakeMpv().launcher,
      mpvAvailable: true,
      socketPath: () => join(tmpdir(), `tui-stream-flow-${Date.now()}-${Math.random()}.sock`),
      saveIntervalMs: 40,
    }),
    downloads: new DownloadService({
      aggregator,
      titles: new TitleRepo(db),
      refs: new ProviderRefRepo(db),
      playables: new PlayableRepo(db),
      downloads: new DownloadRepo(db),
      settings: new SettingsRepo(db),
    }),
    shelves: new ShelfLayoutRepo(db),
    home: new HomeService({
      titles: new TitleRepo(db),
      playables: new PlayableRepo(db),
      progress: new ProgressRepo(db),
      watched: new WatchedRepo(db),
      watchlist: new WatchlistRepo(db),
      shelves: new ShelfLayoutRepo(db),
      feed: new FeedService({
        aggregator,
        titles: new TitleRepo(db),
        feedCache: new FeedCacheRepo(db),
        providerId: "lucifer-donghua",
      }),
    }),
    images: new ImageService({ fetchFn: async () => new Response(IMG_BYTES), cacheDir: join(tmpdir(), `tui-stream-img-flow-${Date.now()}`) }),
    queueCount: 0,
  };

  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 60 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("2"); // Search tab (focuses input)
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150)); // let focus/input mount settle before typing
    await setup.renderOnce();
    await setup.mockInput.typeText("great ruler");
    await new Promise((r) => setTimeout(r, 600)); // debounce 300ms + fake search
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Great Ruler");

    setup.mockInput.pressEnter();
    // Details loads async (DB-first + background refresh); poll frames until episodes render.
    let frame = "";
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 120));
      await setup.renderOnce();
      frame = setup.captureCharFrame();
      if (frame.includes("50 episodes")) break;
    }
    expect(frame).toContain("Great Ruler");
    expect(frame).toContain("50 episodes"); // meta line: DB-backed count after refresh (single "1 to 3" row)
    setup.mockInput.pressKey("G"); // jump to last episode (window follows)
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("52"); // episode 52 row (verbatim subtilte URL episode)

    // Enter on the first episode opens the Player screen (fake mpv via injected launcher).
    setup.mockInput.pressEnter();
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 120));
      await setup.renderOnce();
      frame = setup.captureCharFrame();
      if (frame.includes("Playing")) break;
    }
    expect(frame).toContain("Playing");
  } finally {
    setup.renderer.destroy();
  }
});

test("Up Next overlay fires again when the same episode is replayed to EOF", async () => {
  const ORIGIN = "https://luciferdonghua.in";
  const fixture = (name: string) => readFileSync(new URL(`../../../providers/lucifer/test/fixtures/${name}`, import.meta.url), "utf8");
  const page = (url: string, html: string): PageData => ({ status: 200, finalUrl: url, html, headers: {} });
  const fakeFetcher: Fetcher = {
    async get(url: string) {
      if (url.startsWith(`${ORIGIN}/wp-json/`)) return page(url, fixture("wp-search.json"));
      if (url === `${ORIGIN}/`) return page(url, fixture("home-page.html"));
      if (url === `${ORIGIN}/anime/the-great-ruler-2023/`) return page(url, fixture("hub-page.html"));
      if (url.includes("the-great-ep-") || url.includes("the-great-ruler-da-zhuzai-episode-")) return page(url, fixture("episode-page.html"));
      return { status: 404, finalUrl: url, html: "", headers: {} };
    },
    async post(url: string) {
      return page(url, fixture("live-search.json"));
    },
  };
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-upnext-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const aggregator = new Aggregator(
    new Registry([{ provider: createLuciferProvider(fakeFetcher), priority: 10, enabled: true }]),
  );

  type Snap = ReturnType<PlaybackService["snapshot"]>;
  const baseSnap: Snap = {
    status: "idle", titleId: null, playableId: null, titleName: null, episodeLabel: null,
    timePos: 0, duration: 0, paused: false, volume: 80, subTrack: null, audioTrack: null,
    error: null, nextPlayable: null,
  };
  let current: Snap = { ...baseSnap, titleId: 1, playableId: 10, titleName: "Show", episodeLabel: "1" };
  const listeners = new Set<(s: Snap) => void>();
  const emit = (s: Snap) => {
    current = s;
    for (const cb of listeners) cb(s);
  };
  const stubPlayback = {
    snapshot: () => current,
    subscribe: (cb: (s: Snap) => void) => {
      listeners.add(cb);
      cb(current);
      return () => {
        listeners.delete(cb);
      };
    },
    playPlayable: async () => {
      emit({ ...baseSnap, titleId: 1, playableId: 10, titleName: "Show", episodeLabel: "1", status: "playing" });
      return true;
    },
    playNextForTitle: async () => true,
    stop: async () => {
      emit({ ...baseSnap });
    },
    pauseToggle: async () => {},
    seekBy: async () => {},
    setVolume: async () => {},
    cycleSub: async () => {},
    cycleAudio: async () => {},
    nextEpisode: async () => true,
    previousEpisode: async () => false,
    isPlayingPlayable: () => false,
  } as unknown as PlaybackService;

  const services: AppServices = {
    search: new SearchService({ aggregator, titles: new TitleRepo(db), providerId: "lucifer-donghua" }),
    settings: new SettingsRepo(db),
    details: new DetailsService({
      aggregator,
      titles: new TitleRepo(db),
      refs: new ProviderRefRepo(db),
      playables: new PlayableRepo(db),
    }),
    playback: stubPlayback,
    downloads: new DownloadService({
      aggregator: new Aggregator(new Registry([{ provider: createLuciferProvider(fakeFetcher), priority: 10, enabled: true }])),
      titles: new TitleRepo(db),
      refs: new ProviderRefRepo(db),
      playables: new PlayableRepo(db),
      downloads: new DownloadRepo(db),
      settings: new SettingsRepo(db),
    }),
    shelves: new ShelfLayoutRepo(db),
    home: new HomeService({
      titles: new TitleRepo(db),
      playables: new PlayableRepo(db),
      progress: new ProgressRepo(db),
      watched: new WatchedRepo(db),
      watchlist: new WatchlistRepo(db),
      shelves: new ShelfLayoutRepo(db),
      feed: new FeedService({
        aggregator,
        titles: new TitleRepo(db),
        feedCache: new FeedCacheRepo(db),
        providerId: "lucifer-donghua",
      }),
    }),
    images: new ImageService({ fetchFn: async () => new Response(IMG_BYTES), cacheDir: join(tmpdir(), `tui-stream-img-flow-${Date.now()}`) }),
    queueCount: 0,
  };

  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 30 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("2");
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150));
    await setup.mockInput.typeText("great ruler");
    await new Promise((r) => setTimeout(r, 600));
    await setup.renderOnce();
    setup.mockInput.pressEnter(); // -> details
    await new Promise((r) => setTimeout(r, 800));
    await setup.renderOnce();
    setup.mockInput.pressEnter(); // -> play (stub emits "playing") -> Player screen
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Playing");

    const ended: Snap = { ...current, status: "ended", nextPlayable: { playableId: 11, label: "2" } };
    emit(ended);
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Up Next");

    // Cancel via esc: stub stop() emits idle, App pops upnext -> player -> (idle) details.
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 300));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("50 episodes"); // back at Details

    // Replay the same episode to EOF again: Up Next must fire a second time.
    setup.mockInput.pressEnter(); // Details Enter -> play (stub emits playing) -> Player
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Playing");
    emit({ ...current, status: "ended", nextPlayable: { playableId: 11, label: "2" } });
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Up Next");
  } finally {
    setup.renderer.destroy();
  }
});

test("quit with active downloads prompts detach vs stop; esc cancels, c detaches", async () => {
  const services = makeServices();
  const modes: string[] = [];
  const row = {
    id: 1, titleId: 1, playableId: 1, path: null, status: "downloading" as const,
    bytesDone: 100, bytesTotal: 1000, pid: 4242, error: null,
    createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z",
  };
  services.downloads = {
    subscribe: (cb: (rows: typeof row[], live: Map<number, unknown>) => void) => {
      cb([row], new Map());
      return () => {};
    },
    stopAll: async () => {},
    detachAll: () => {},
  } as unknown as DownloadService;

  const setup = await testRender(<App services={services} onQuit={(m) => modes.push(m)} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 100));
    await setup.renderOnce();
    setup.mockInput.pressKey("q");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Continue detached");
    expect(modes).toEqual([]);

    setup.mockInput.pressEscape(); // abort quit
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("Continue detached");
    expect(modes).toEqual([]);

    setup.mockInput.pressKey("q");
    await setup.renderOnce();
    setup.mockInput.pressKey("c");
    await setup.renderOnce();
    expect(modes).toEqual(["detach"]);
  } finally {
    setup.renderer.destroy();
  }
});
