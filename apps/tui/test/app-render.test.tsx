import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { Aggregator, Registry, type Fetcher, type PageData, type Provider } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import { openDb, runMigrations, FeedCacheRepo, DownloadRepo, PlayableRepo, ProgressRepo, ProviderRefRepo, ProviderStateRepo, SettingsRepo, ShelfLayoutRepo, TitleRepo, WatchedRepo, WatchlistRepo, PlayQueueRepo } from "@tui-stream/storage";
import { App, type AppServices } from "../src/ui/App";
import { SearchService } from "../src/services/search";
import { DetailsService } from "../src/services/details";
import { PlaybackService } from "../src/services/playback";
import { DownloadService } from "../src/services/downloads";
import { ImageService } from "../src/services/images";
import { ToastService } from "../src/services/toasts";
import type { DirectoryPicker } from "../src/services/picker";
import { FeedService } from "../src/services/feed";
import { HomeService } from "../src/services/home";
import { FakeMpv } from "./fake-mpv";

const IMG_BYTES = Uint8Array.from(atob("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"), (c) => c.charCodeAt(0));
import { readFileSync } from "node:fs";

function makeServices(seedDb?: (db: import("bun:sqlite").Database) => void, opts?: { pickDirectory?: DirectoryPicker }): AppServices {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-app-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  seedDb?.(db);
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
    playQueue: new PlayQueueRepo(db),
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
  return { search, settings, shelves, details, playback, downloads, images: new ImageService({ fetchFn: async () => new Response(IMG_BYTES), cacheDir: join(tmpdir(), `tui-stream-img-${Date.now()}`) }), home, queueCount: 0, toasts: new ToastService(), providerStates: new ProviderStateRepo(db), providers: [{ id: "lucifer-donghua", label: "lucifer" }], feedCache: new FeedCacheRepo(db), ...(opts?.pickDirectory ? { pickDirectory: opts.pickDirectory } : {}) };
}

test("shell shows header tabs and home empty state at 80x24", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250)); // HomeService.load() settles (dead fetcher → empty)
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("TUI-STREAM");
    expect(frame).not.toContain("ANIME-TUI");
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
    expect(frame).toContain("Image mode"); // visible in initial window at 80x24 (spaced rows)
    expect(frame).toContain("e: edit path"); // settings footer hint (picker wiring)
    expect(frame).not.toContain("Show banner"); // retired (Details banner removed); field tolerated in storage
    expect(frame).toContain("Clear image cache"); // clear-cache action row
    expect(frame).not.toContain("Poster size"); // retired setting (homepage redesign)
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
    toasts: new ToastService(),
    providerStates: new ProviderStateRepo(db),
    providers: [{ id: "lucifer-donghua", label: "lucifer" }],
    feedCache: new FeedCacheRepo(db),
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

    // Enter plays in place: Details stays mounted and the mini-bar appears (no Player navigation).
    setup.mockInput.pressEnter();
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 120));
      await setup.renderOnce();
      frame = setup.captureCharFrame();
      if (frame.includes("☰ Queue")) break;
    }
    expect(frame).toContain("g/G first/last"); // still on Details
    expect(frame).toContain("☰ Queue"); // mini-bar shows the playing queue
    expect(frame).not.toContain("Vol"); // full Player did NOT open
  } finally {
    setup.renderer.destroy();
  }
});

test("EOF does not open an Up Next overlay (queue auto-advance replaced it)", async () => {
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
    error: null, nextPlayable: null, queueLength: 0, queueIndex: -1, queueEntries: [], watchedNotice: null, introEndAt: null,
  };
  let current: Snap = { ...baseSnap, titleId: 1, playableId: 10, titleName: "Show", episodeLabel: "1" };
  let failPlay = false;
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
    playPlayable: async (titleId: number, playableId: number) => {
      if (failPlay) {
        emit({ ...baseSnap, titleId, playableId, titleName: "Show", episodeLabel: "2", status: "error", error: "No playable sources found" });
        return false;
      }
      emit({ ...baseSnap, titleId, playableId, titleName: "Show", episodeLabel: "1", status: "playing", queueLength: 52, queueIndex: 0 });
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
    toasts: new ToastService(),
    providerStates: new ProviderStateRepo(db),
    providers: [{ id: "lucifer-donghua", label: "lucifer" }],
    feedCache: new FeedCacheRepo(db),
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
    setup.mockInput.pressEnter(); // -> play in place (stub emits "playing"); Details stays mounted
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    // Open the full Player via the mini-bar title to observe EOF state there.
    const miniLines = setup.captureCharFrame().split("\n");
    let miniRow = -1;
    for (let i = miniLines.length - 1; i >= 0; i--) {
      if ((miniLines[i] ?? "").includes("Show EP")) { miniRow = i; break; }
    }
    expect(miniRow).toBeGreaterThanOrEqual(0);
    setup.mockMouse.click((miniLines[miniRow] ?? "").indexOf("Show EP") + 2, miniRow);
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Playing");

    const ended: Snap = { ...current, status: "ended", queueLength: 52, queueIndex: 0, nextPlayable: { playableId: 11, label: "2", posterUrl: "https://img.example/poster.webp" } };
    emit(ended);
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("Up Next"); // queue auto-advance replaces the countdown overlay
    expect(setup.captureCharFrame()).toContain("Finished");

    // Replay the same episode to EOF again: still no Up Next overlay.
    emit({ ...ended, status: "playing" });
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Playing");
    emit({ ...ended, status: "ended" });
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("Up Next");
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

// --- Phase 7 Task 1: health marker + toasts ---

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForFrame(
  setup: Awaited<ReturnType<typeof testRender>>,
  needle: string,
  timeoutMs = 4_000,
): Promise<string> {
  const start = Date.now();
  let frame = "";
  while (Date.now() - start < timeoutMs) {
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    if (frame.includes(needle)) return frame;
    await sleepMs(100);
  }
  return frame;
}

async function waitForFrameAbsent(
  setup: Awaited<ReturnType<typeof testRender>>,
  needle: string,
  timeoutMs = 4_000,
): Promise<string> {
  const start = Date.now();
  let frame = "";
  while (Date.now() - start < timeoutMs) {
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    if (!frame.includes(needle)) return frame;
    await sleepMs(100);
  }
  return frame;
}

test("health marker: healthy by default, cooling label when circuit open", async () => {
  const services = makeServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("● lucifer");

    services.providerStates.upsert("lucifer-donghua", {
      failureCount: 3,
      cooldownUntil: new Date(Date.now() + 90_000).toISOString(),
    });
    const frame = await waitForFrame(setup, "cooling");
    expect(frame).toContain("cooling");
  } finally {
    setup.renderer.destroy();
  }
});

test("circuit-open toast: silent at mount for pre-existing open, once on fresh transition", async () => {
  const services = makeServices();
  const future = () => new Date(Date.now() + 90_000).toISOString();
  services.providerStates.upsert("lucifer-donghua", { failureCount: 3, cooldownUntil: future() });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await sleepMs(1_300); // at least one health tick — baseline only, no toast
    await setup.renderOnce();
    expect(services.toasts.list().filter((t) => t.message.includes("Provider unavailable"))).toEqual([]);

    services.providerStates.upsert("lucifer-donghua", { failureCount: 0, cooldownUntil: null });
    await waitForFrameAbsent(setup, "cooling");
    expect(setup.captureCharFrame()).not.toContain("cooling");

    services.providerStates.upsert("lucifer-donghua", { failureCount: 3, cooldownUntil: future() });
    const frame = await waitForFrame(setup, "Provider unavailable");
    expect(frame).toContain("Provider unavailable");
    expect(services.toasts.list().filter((t) => t.message.includes("Provider unavailable"))).toHaveLength(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("download completion raises a done toast", async () => {
  let seededRepo: DownloadRepo | undefined;
  let seededTitleId = 0;
  let seededPlayableId = 0;
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    seededRepo = new DownloadRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", {
      kind: "anime",
      name: "Toast Show",
      externalId: "https://x/toast-show",
    });
    seededTitleId = t.id;
    playables.replaceForTitle(t.id, "lucifer-donghua", [{ externalRef: "https://x/toast-show/ep-3/", label: "3", number: 3 }]);
    seededPlayableId = playables.listForTitle(t.id)[0]!.id;
    const row = seededRepo.enqueue(t.id, seededPlayableId);
    seededRepo.update(row.id, { status: "downloading" });
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 30 });
  try {
    await setup.renderOnce();
    const row = seededRepo!.list()[0]!;
    seededRepo!.update(row.id, { status: "done", path: "/dl/Toast Show EP3.mp4" });
    services.downloads.move(row.id, 1); // emits a fresh rows snapshot (App diffs statuses)
    const frame = await waitForFrame(setup, "Downloaded");
    expect(frame).toContain("Downloaded Toast Show EP3");
    void seededTitleId;
    void seededPlayableId;
  } finally {
    setup.renderer.destroy();
  }
});

test("playback failure raises an error toast", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", {
      kind: "anime",
      name: "Fail Show",
      externalId: "https://x/fail-show",
    });
    playables.replaceForTitle(t.id, "lucifer-donghua", [{ externalRef: "https://x/fail-show/ep-1/", label: "1", number: 1 }]);
    new WatchlistRepo(db).add(t.id); // followed → New Episodes candidate → hero card
  });
  const errorSnap = {
    status: "error" as const,
    titleId: null,
    playableId: null,
    titleName: null,
    episodeLabel: null,
    timePos: 0,
    duration: 0,
    paused: false,
    volume: 100,
    subTrack: null,
    audioTrack: null,
    error: "mpv not found — install: brew install mpv",
    nextPlayable: null,
  };
  services.playback = {
    subscribe: (cb: (s: typeof errorSnap) => void) => {
      cb(errorSnap);
      return () => {};
    },
    snapshot: () => errorSnap,
    playPlayable: async () => false,
    playNextForTitle: async () => false,
    stop: async () => {},
  } as unknown as PlaybackService;
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 30 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressEnter(); // Enter on hero card → play → fails
    const frame = await waitForFrame(setup, "mpv not found");
    expect(frame).toContain("mpv not found");
    expect(services.toasts.list().some((t) => t.kind === "error" && t.message.includes("mpv not found"))).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

// --- Phase 7 Task 4: Settings shelf reorder + feed-cache clear ---

test("Settings: K/J reorder shelves (bounds no-op); Clear feed cache empties feed rows", async () => {
  const services = makeServices((db) => {
    const feedCache = new FeedCacheRepo(db);
    feedCache.set("lucifer-donghua", "latest-release", 1, "[]", 60);
    feedCache.set("lucifer-donghua", "popular-today", 1, "[]", 60);
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("4");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Clear image cache");

    // 7 actionable rows precede shelf rows (4 settings + clear image cache +
    // download directory + cache limit); first shelf = Continue Watching.
    for (let i = 0; i < 7; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressKey("K"); // already first → no-op
    await setup.renderOnce();
    expect(services.shelves.getLayout().map((s) => s.shelfId).slice(0, 2)).toEqual([
      "continue-watching",
      "new-episodes",
    ]);

    setup.mockInput.pressKey("J"); // move Continue Watching down one
    await setup.renderOnce();
    expect(services.shelves.getLayout().map((s) => s.shelfId).slice(0, 2)).toEqual([
      "new-episodes",
      "continue-watching",
    ]);

    // Navigate to the last row (Clear feed cache): 16 rows total; selection followed the
    // moved shelf to index 8, so 7 downs reach the final row.
    for (let i = 0; i < 7; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Clear feed cache");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Feed cache cleared (2 entries)");
    expect(services.feedCache.get("lucifer-donghua", "latest-release", 1)).toBeNull();
  } finally {
    setup.renderer.destroy();
  }
});

// --- Deferred minors: download-failed toast, circuit flap, toast overlay ---

test("download failure transition raises an error toast (first error line)", async () => {
  let seededRepo: DownloadRepo | undefined;
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    seededRepo = new DownloadRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", {
      kind: "anime",
      name: "Fail Dl Show",
      externalId: "https://x/fail-dl-show",
    });
    playables.replaceForTitle(t.id, "lucifer-donghua", [{ externalRef: "https://x/fail-dl-show/ep-2/", label: "2", number: 2 }]);
    const row = seededRepo.enqueue(t.id, playables.listForTitle(t.id)[0]!.id);
    seededRepo.update(row.id, { status: "downloading" });
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 30 });
  try {
    await setup.renderOnce();
    const row = seededRepo!.list()[0]!;
    seededRepo!.update(row.id, { status: "failed", error: "ERROR: HTTP Error 403: Forbidden\ntrace line" });
    services.downloads.move(row.id, 1);
    const frame = await waitForFrame(setup, "Download failed");
    expect(frame).toContain("Download failed: ERROR: HTTP Error 403: Forbidden");
    expect(frame).not.toContain("trace line");
  } finally {
    setup.renderer.destroy();
  }
});

test("circuit flap: each fresh open transition toasts exactly once", async () => {
  const services = makeServices();
  services.toasts = new ToastService({ ttlMs: 60_000 }); // isolate edge logic from expiry timing
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  const openCount = () =>
    services.toasts.list().filter((t) => t.message.includes("Provider unavailable")).length;
  const future = () => new Date(Date.now() + 90_000).toISOString();
  try {
    await setup.renderOnce();
    const waitForCount = async (n: number) => {
      const start = Date.now();
      while (Date.now() - start < 4_000) {
        await setup.renderOnce();
        if (openCount() >= n) return;
        await sleepMs(100);
      }
      throw new Error(`expected ${n} circuit-open toasts, saw ${openCount()}`);
    };

    services.providerStates.upsert("lucifer-donghua", { failureCount: 3, cooldownUntil: future() });
    await waitForCount(1);
    services.providerStates.upsert("lucifer-donghua", { failureCount: 0, cooldownUntil: null });
    await waitForFrameAbsent(setup, "cooling");
    services.providerStates.upsert("lucifer-donghua", { failureCount: 3, cooldownUntil: future() });
    await waitForCount(2);
    await sleepMs(1_300); // further ticks while open: no repeat toasts
    await setup.renderOnce();
    expect(openCount()).toBe(2);
  } finally {
    setup.renderer.destroy();
  }
}, 15_000);

test("toasts overlay content instead of reflowing layout", async () => {
  const services = makeServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 60, height: 12 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("4"); // Settings: many rows at small height
    await setup.renderOnce();
    const before = setup.captureCharFrame();
    const LABELS = [
      "Autoplay next",
      "Mark watched at",
      "Image mode",
      "Continue Watching",
      "New Episodes",
      "My Watchlist",
      "Latest Release",
    ];
    const visibleBefore = LABELS.filter((l) => before.includes(l));
    expect(visibleBefore.length).toBeGreaterThanOrEqual(2); // 60x12 fits ~2 labels before the toast

    services.toasts.push("info", "overlay sentinel toast");
    await setup.renderOnce();
    const after = setup.captureCharFrame();
    expect(after).toContain("overlay sentinel toast");
    // No Settings row may be clipped by the toast appearing (overlay, not reflow).
    const visibleAfter = LABELS.filter((l) => after.includes(l));
    expect(visibleAfter.length).toBeGreaterThanOrEqual(visibleBefore.length);
  } finally {
    setup.renderer.destroy();
  }
});

// --- Homepage redesign Task 2: header/footer rules ---

test("header and footer are framed by rule lines", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const ruleLines = setup.captureCharFrame().split("\n").filter((l) => /^─{10,}\s*$/.test(l));
    expect(ruleLines.length).toBeGreaterThanOrEqual(2); // one under tabs, one above footer hints
  } finally {
    setup.renderer.destroy();
  }
});

// --- Homepage fix pass: App-composed cockpit (chrome-aware fit at short heights) ---

test("App at 80x24/30/36/44: list + focus fit inside the real chrome", async () => {
  for (const height of [24, 30, 36, 44]) {
    const services = makeServices((db) => {
      const titles = new TitleRepo(db);
      const playables = new PlayableRepo(db);
      const progress = new ProgressRepo(db);
      const watchlist = new WatchlistRepo(db);
      const a = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Progress Show", externalId: "https://x/progress-show" });
      const b = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Watchlist Show", externalId: "https://x/watchlist-show" });
      const seed = (titleId: number, n: number) => {
        playables.replaceForTitle(
          titleId,
          "lucifer-donghua",
          Array.from({ length: n }, (_, i) => ({ externalRef: `https://x/t${titleId}-ep-${i + 1}/`, label: String(i + 1), number: i + 1 })),
        );
        return playables.listForTitle(titleId);
      };
      const epsA = seed(a.id, 3);
      seed(b.id, 2);
      progress.upsert(a.id, epsA[1]!.id, 600, 1200);
      watchlist.add(b.id);
      db.query("UPDATE title SET updated_at = '2999-01-01 00:00:00' WHERE id = ?").run(b.id);
    });
    const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height });
    try {
      await setup.renderOnce();
      await new Promise((r) => setTimeout(r, 120));
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(frame, `height ${height}`).toContain("Continue Watching");
      expect(frame, `height ${height}`).toContain("Progress Show"); // CW row visible
      expect(frame, `height ${height}`).toContain("50%"); // CW meta visible (not clipped)
      expect(frame, `height ${height}`).toContain("esc back"); // footer intact

      setup.mockInput.pressArrow("left"); // NE hero B -> Continue Watching A
      await setup.renderOnce();
      const marker = setup.captureCharFrame().split("\n").find((l) => l.includes("▶") && l.includes("Progress"));
      expect(marker, `height ${height}`).toBeTruthy();
    } finally {
      setup.renderer.destroy();
    }
  }
});

// --- Review fix: preview bottom must fit App chrome at 100x24 ---

test("App at 100x24: CW preview progress label visible inside chrome", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const progress = new ProgressRepo(db);
    const a = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Progress Show", externalId: "https://x/progress-show" });
    const eps = playables.replaceForTitle(a.id, "lucifer-donghua", [
      { externalRef: "https://x/progress-show/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/progress-show/ep-2/", label: "2", number: 2 },
    ]);
    const list = playables.listForTitle(a.id);
    progress.upsert(a.id, list[1]!.id, 600, 1200);
    void eps;
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    setup.mockInput.pressArrow("left"); // section jump to Continue Watching (only item)
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("10:00 / 20:00"); // preview resume label not clipped by chrome
    expect(frame).toContain("esc back");
  } finally {
    setup.renderer.destroy();
  }
});

// --- Two-row header: tabs clickable ---

test("clicking a header tab switches screens", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    // Tabs row is frame line 1 (brand row 0, tabs row 1, rule row 2).
    // Home segment starts ~x=2; Search segment follows it.
    await setup.mockMouse.click(10, 3); // Search segment on tabs row (y=3, below brand gap)
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Start typing"); // search screen

    await setup.mockMouse.click(3, 3); // Home segment
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Nothing here yet");
  } finally {
    setup.renderer.destroy();
  }
});

test("queue tab at 80x24 shows all section headers in-App", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const downloads = new DownloadRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Queue Head Show", externalId: "https://x/qh/" });
    playables.replaceForTitle(t.id, "lucifer-donghua", [
      { externalRef: "https://x/qh/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/qh/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/qh/ep-3/", label: "3", number: 3 },
    ]);
    const eps = playables.listForTitle(t.id);
    const r1 = downloads.enqueue(t.id, eps[0]!.id);
    downloads.update(r1.id, { status: "downloading", pid: 4242 });
    downloads.enqueue(t.id, eps[1]!.id);
    const r3 = downloads.enqueue(t.id, eps[2]!.id);
    downloads.update(r3.id, { status: "done", path: "/dl/Queue Head Show EP3.mp4" });
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("3");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Downloading");
    expect(frame).toContain("Waiting");
    expect(frame).toContain("Completed");
  } finally {
    setup.renderer.destroy();
  }
});

test("settings download directory enter uses the wired native picker", async () => {
  const picked = join(mkdtempSync(join(tmpdir(), "tui-stream-pick-")), "picked");
  const services = makeServices(undefined, { pickDirectory: async () => picked });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("4");
    await setup.renderOnce();
    // Actionable order: autoplay, watched, prefetch, image mode, clear cache, download directory.
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(services.settings.get().downloadDir).toBe(picked);
  } finally {
    setup.renderer.destroy();
  }
});

test("typing in the settings path editor does not leak App-level keys", async () => {
  const services = makeServices();
  const start = join(mkdtempSync(join(tmpdir(), "tui-stream-editor-")), "anime");
  services.settings.set({ downloadDir: start });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("4");
    await setup.renderOnce();
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressKey("e");
    await setup.renderOnce();
    setup.mockInput.typeText("/q1?");
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("/q1?"); // typed into the editor draft
    expect(frame).toContain("PLAYBACK"); // still on Settings (no tab switch / help / quit)
    expect(frame).not.toContain("Search:");
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(services.settings.get().downloadDir).toBe(`${start}/q1?`);
    frame = setup.captureCharFrame();
    expect(frame).toContain("PLAYBACK");
  } finally {
    setup.renderer.destroy();
  }
});

test("esc in the settings path editor cancels the edit without leaving Settings", async () => {
  const services = makeServices();
  const start = join(mkdtempSync(join(tmpdir(), "tui-stream-editor-")), "anime");
  services.settings.set({ downloadDir: start });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("4");
    await setup.renderOnce();
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressKey("e");
    await setup.renderOnce();
    setup.mockInput.typeText("junk");
    await setup.renderOnce();
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80)); // lone ESC parses after a short delay
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("DOWNLOADS"); // still on Settings
    expect(frame).not.toContain("folder is created if missing"); // overlay closed
    expect(services.settings.get().downloadDir).toBe(start);
  } finally {
    setup.renderer.destroy();
  }
});

function queueSeededServices() {
  return makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Queue Head Show", externalId: "https://x/qh/" });
    playables.replaceForTitle(t.id, "lucifer-donghua", [
      { externalRef: "https://x/qh/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/qh/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/qh/ep-3/", label: "3", number: 3 },
    ]);
    const eps = playables.listForTitle(t.id);
    new PlayQueueRepo(db).save(eps.map((e) => ({ titleId: t.id, playableId: e.id })), 0);
  });
}

test("mini-bar shows restored queue on Home and hides when queue empty", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Queue Head Show EP1");
    expect(frame).toContain("1/3");
    expect(frame).toContain("v queue"); // transport keys discoverable in footer
  } finally {
    setup.renderer.destroy();
  }

  const empty = makeServices();
  const bare = await testRender(<App services={empty} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await bare.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    await bare.renderOnce();
    expect(bare.captureCharFrame()).not.toContain("1/3");
    expect(bare.captureCharFrame()).not.toContain("v queue");
  } finally {
    bare.renderer.destroy();
  }
});

test("global v toggles the queue drawer from Home (not the player)", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v");
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("✕ Close"); // drawer open…
    expect(frame).toContain("Nothing here yet"); // …over the underlying Home, which stays mounted
    setup.mockInput.pressKey("v");
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("✕ Close");
    expect(frame).toContain("Nothing here yet");
    // Same-tick burst: two presses with no render between toggle exactly twice (ref mirror).
    setup.mockInput.pressKey("v");
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("✕ Close");
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close");
  } finally {
    setup.renderer.destroy();
  }
});

test("global p does not pause while search is focused", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("/");
    await setup.renderOnce();
    setup.mockInput.typeText("p");
    await setup.renderOnce();
    const searchLine = setup.captureCharFrame().split("\n").find((l) => l.includes("Search:")) ?? "";
    expect(searchLine).toContain("p");
    expect(services.playback.snapshot().paused).toBe(false);
  } finally {
    setup.renderer.destroy();
  }
});

test("v typed into focused search does not open the queue drawer", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("/");
    await setup.renderOnce();
    setup.mockInput.typeText("v");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const searchLine = frame.split("\n").find((l) => l.includes("Search:")) ?? "";
    expect(searchLine).toContain("v");
    expect(frame).not.toContain("✕ Close");
  } finally {
    setup.renderer.destroy();
  }
});

test("drawer Esc closes drawer before watched banner; s skips, n swallowed, p pauses, empty queue auto-closes", async () => {
  type Snap = ReturnType<PlaybackService["snapshot"]>;
  const entries = [1, 2].map((n) => ({ titleId: 1, playableId: n, titleName: "Stub Show", label: String(n), watched: n === 2 }));
  let current: Snap = {
    status: "playing", titleId: 1, playableId: 1, titleName: "Stub Show", episodeLabel: "1",
    timePos: 10, duration: 100, paused: false, volume: 80, subTrack: null, audioTrack: null,
    error: null, nextPlayable: null, queueLength: 2, queueIndex: 0, queueEntries: entries,
    watchedNotice: { playableId: 2, label: "2" }, introEndAt: null,
  };
  const listeners = new Set<(s: Snap) => void>();
  const emit = (s: Snap) => {
    current = s;
    for (const cb of listeners) cb(s);
  };
  const calls: string[] = [];
  const stub = {
    snapshot: () => current,
    subscribe: (cb: (s: Snap) => void) => {
      listeners.add(cb);
      cb(current);
      return () => { listeners.delete(cb); };
    },
    pauseToggle: async () => { calls.push("pause"); },
    nextEpisode: async () => { calls.push("next"); return true; },
    previousEpisode: async () => { calls.push("prev"); return false; },
    skipWatched: async () => { calls.push("skipWatched"); },
    dismissWatchedNotice: () => { calls.push("dismiss"); },
    playQueueIndex: async () => {},
    removeFromQueue: () => {},
    moveQueueEntry: () => {},
    stop: async () => {},
    seekBy: async () => {},
    setVolume: async () => {},
    cycleSub: async () => {},
    cycleAudio: async () => {},
    skipIntro: async () => {},
    playPlayable: async () => true,
    playNextForTitle: async () => false,
    isPlayingPlayable: () => false,
  } as unknown as PlaybackService;
  const services = makeServices();
  (services as { playback: PlaybackService }).playback = stub;
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 30 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150));
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("✕ Close");
    expect(frame).toContain("already watched");
    setup.mockInput.pressKey("n");
    await setup.renderOnce();
    expect(calls).not.toContain("next"); // swallowed while drawer owns keys
    setup.mockInput.pressKey("p");
    await setup.renderOnce();
    expect(calls).toContain("pause"); // p falls through to global pause
    setup.mockInput.pressKey("s");
    await setup.renderOnce();
    expect(calls).toContain("skipWatched"); // s reaches the banner shortcut
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80)); // lone-ESC parse delay in test renderer
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("✕ Close"); // drawer closed first…
    expect(calls).not.toContain("dismiss"); // …banner untouched
    expect(frame).toContain("already watched");
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(calls).toContain("dismiss"); // second Esc reaches the banner
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // reopened
    emit({ ...current, queueLength: 0, queueIndex: -1, queueEntries: [], watchedNotice: null });
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("✕ Close"); // empty queue auto-closes
  } finally {
    setup.renderer.destroy();
  }
});

test("80x24 with mini-bar visible keeps focused settings row visible", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("4");
    await setup.renderOnce();
    for (let i = 0; i < 15; i++) setup.mockInput.pressArrow("down"); // last actionable row
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Clear feed cache");
  } finally {
    setup.renderer.destroy();
  }
});

test("play stays in place; mini title opens player; v collapses; single esc leaves (no stack pollution)", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Queue Head Show", externalId: "https://x/qh/" });
    playables.replaceForTitle(t.id, "lucifer-donghua", [
      { externalRef: "https://x/qh/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/qh/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/qh/ep-3/", label: "3", number: 3 },
    ]);
    const eps = playables.listForTitle(t.id);
    new PlayQueueRepo(db).save(eps.map((e) => ({ titleId: t.id, playableId: e.id })), 0);
    new ProgressRepo(db).upsert(t.id, eps[0]!.id, 100, 1400); // Continue Watching card
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  const clickMiniTitle = async () => {
    const lines = setup.captureCharFrame().split("\n");
    let row = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if ((lines[i] ?? "").includes("Queue Head Show EP1")) { row = i; break; }
    }
    expect(row).toBeGreaterThanOrEqual(0);
    setup.mockMouse.click((lines[row] ?? "").indexOf("Queue Head Show EP1") + 2, row);
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
  };
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressEnter(); // play CW card: stays in place (Home + mini-bar)
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).not.toContain("Vol"); // full Player did NOT open
    expect(frame).toContain("Continue Watching"); // still on Home
    expect(frame).toContain("1/3"); // mini-bar present
    await clickMiniTitle();
    expect(setup.captureCharFrame()).toContain("Vol"); // mini title click opens the Player
    setup.mockInput.pressKey("v");
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("Vol"); // collapsed to browsing
    expect(frame).toContain("1/3"); // mini-bar still visible
    setup.mockInput.pressKey("v");
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // v from browsing opens the drawer (not the player)
    expect(setup.captureCharFrame()).not.toContain("Vol");
    setup.mockInput.pressTab(); // Tab in drawer expands to the full Player
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Vol");
    expect(frame).not.toContain("✕ Close");
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("Vol"); // single esc leaves (no stacked player frames)
    expect(setup.captureCharFrame()).toContain("Continue Watching");
  } finally {
    setup.renderer.destroy();
  }
});

test("queue drawer at 80x24 in-App shows the last entry when browsed to it", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Long Queue Show", externalId: "https://x/lq/" });
    playables.replaceForTitle(
      t.id,
      "lucifer-donghua",
      Array.from({ length: 20 }, (_, i) => ({ externalRef: `https://x/lq/ep-${i + 1}/`, label: String(i + 1), number: i + 1 })),
    );
    const eps = playables.listForTitle(t.id);
    new PlayQueueRepo(db).save(eps.map((e) => ({ titleId: t.id, playableId: e.id })), 0);
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v"); // open queue drawer (owns arrows, no Tab needed)
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    for (let i = 0; i < 25; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("EP20");
    expect(frame).toContain("☰ Queue"); // mini-bar still visible below the drawer
  } finally {
    setup.renderer.destroy();
  }
});

test("same-tick v burst starting from open toggles once per press", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v");
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // open
    setup.mockInput.pressKey("v");
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // close + reopen = open
    setup.mockInput.pressKey("v");
    setup.mockInput.pressKey("v");
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("✕ Close"); // odd burst from open = closed
  } finally {
    setup.renderer.destroy();
  }
});

test("clicking Queue chip while settings path editor is open does not open the drawer", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("4"); // Settings tab
    await setup.renderOnce();
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down"); // download-dir row
    await setup.renderOnce();
    setup.mockInput.pressKey("e"); // open path editor overlay
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("folder is created if missing"); // editor open
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("☰ Queue"));
    expect(row).toBeGreaterThanOrEqual(0);
    setup.mockMouse.click((lines[row] ?? "").indexOf("☰ Queue") + 1, row);
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("✕ Close"); // drawer did not open
    expect(frame).toContain("folder is created if missing"); // editor still owns input
    setup.mockInput.pressEnter(); // editor still responsive: Enter saves/closes overlay
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("folder is created if missing");
  } finally {
    setup.renderer.destroy();
  }
});

test("drawer cursor clamps in place when an earlier entry is removed (no teleport to current)", async () => {
  type Snap = ReturnType<PlaybackService["snapshot"]>;
  const mk = (n: number) => ({ titleId: 1, playableId: n, titleName: "Stub Show", label: String(n), watched: false });
  let current: Snap = {
    status: "paused", titleId: 1, playableId: 2, titleName: "Stub Show", episodeLabel: "2",
    timePos: 0, duration: 100, paused: true, volume: 80, subTrack: null, audioTrack: null,
    error: null, nextPlayable: null, queueLength: 5, queueIndex: 1,
    queueEntries: [1, 2, 3, 4, 5].map(mk), watchedNotice: null, introEndAt: null,
  };
  const listeners = new Set<(s: Snap) => void>();
  const emit = (s: Snap) => {
    current = s;
    for (const cb of listeners) cb(s);
  };
  const stub = {
    snapshot: () => current,
    subscribe: (cb: (s: Snap) => void) => {
      listeners.add(cb);
      cb(current);
      return () => { listeners.delete(cb); };
    },
    pauseToggle: async () => {},
    nextEpisode: async () => false,
    previousEpisode: async () => false,
    skipWatched: async () => {},
    dismissWatchedNotice: () => {},
    playQueueIndex: async () => {},
    removeFromQueue: () => {},
    moveQueueEntry: () => {},
    stop: async () => {},
    seekBy: async () => {},
    setVolume: async () => {},
    cycleSub: async () => {},
    cycleAudio: async () => {},
    skipIntro: async () => {},
    playPlayable: async () => true,
    playNextForTitle: async () => false,
    isPlayingPlayable: () => false,
  } as unknown as PlaybackService;
  const services = makeServices();
  (services as { playback: PlaybackService }).playback = stub;
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 30 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150));
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▸ EP4"); // cursor at index 3
    // Remove EP1 (before both cursor and current): EP2 becomes index 0, queue shrinks.
    emit({ ...current, queueLength: 4, queueIndex: 0, playableId: 2, episodeLabel: "2", queueEntries: [2, 3, 4, 5].map(mk) });
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▸ EP5"); // cursor clamped numerically (index 3), not teleported to current
  } finally {
    setup.renderer.destroy();
  }
});

test("help and queue drawer do not stack; Esc precedence is drawer-first", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("?");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Quit"); // help open
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("✕ Close"); // drawer blocked under help
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("Quit"); // help closed
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // drawer open
    setup.mockInput.pressKey("?");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // help blocked under drawer
    expect(setup.captureCharFrame()).not.toContain("Quit");
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("✕ Close"); // Esc closed drawer first (help never opened)
  } finally {
    setup.renderer.destroy();
  }
});

test("clicking Queue chip blurs search focus (typing no longer reaches the input)", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("/");
    await setup.renderOnce();
    setup.mockInput.typeText("probe");
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("☰ Queue"));
    expect(row).toBeGreaterThanOrEqual(0);
    setup.mockMouse.click((lines[row] ?? "").indexOf("☰ Queue") + 1, row);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // drawer opened by mouse
    setup.mockInput.typeText("z");
    await setup.renderOnce();
    const searchLine = setup.captureCharFrame().split("\n").find((l) => l.includes("Search:")) ?? "";
    expect(searchLine).toContain("probe");
    expect(searchLine).not.toContain("probeZ");
    expect(searchLine).not.toContain("probez");
  } finally {
    setup.renderer.destroy();
  }
});

test("tab click closes the queue drawer and switches screen", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close");
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("Settings"));
    expect(row).toBeGreaterThanOrEqual(0);
    setup.mockMouse.click((lines[row] ?? "").indexOf("Settings") + 1, row);
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("✕ Close");
    expect(frame).toContain("Download directory");
  } finally {
    setup.renderer.destroy();
  }
});

test("drawer opens over Details and Esc returns to the same Details screen", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Queue Head Show", externalId: "https://x/qh/" });
    playables.replaceForTitle(t.id, "lucifer-donghua", [
      { externalRef: "https://x/qh/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/qh/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/qh/ep-3/", label: "3", number: 3 },
    ]);
    const eps = playables.listForTitle(t.id);
    new PlayQueueRepo(db).save(eps.map((e) => ({ titleId: t.id, playableId: e.id })), 0);
    new ProgressRepo(db).upsert(t.id, eps[0]!.id, 100, 1400);
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("i"); // open Details for focused card
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("g/G first/last"); // Details footer hint
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("✕ Close");
    expect(frame).toContain("g/G first/last"); // Details still mounted underneath
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("✕ Close");
    expect(frame).toContain("g/G first/last"); // back on the same Details screen
  } finally {
    setup.renderer.destroy();
  }
});

test("player queue cursor clamps in place when an entry is removed", async () => {
  const services = makeServices((db) => {
    const titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Queue Head Show", externalId: "https://x/qh/" });
    playables.replaceForTitle(t.id, "lucifer-donghua",
      Array.from({ length: 5 }, (_, i) => ({ externalRef: `https://x/qh/ep-${i + 1}/`, label: String(i + 1), number: i + 1 })));
    const eps = playables.listForTitle(t.id);
    new ProgressRepo(db).upsert(t.id, eps[1]!.id, 100, 1400); // CW card EP2
  });
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressEnter(); // play CW EP2 in place, queue EP1..5 playhead EP2
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    setup.mockInput.pressKey("v"); // queue drawer
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    setup.mockInput.pressTab(); // expand drawer -> full Player
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    setup.mockInput.pressTab(); // focus queue panel
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▸ EP4"); // cursor at index 3
    setup.mockInput.pressKey("x"); // remove EP4
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▸ EP5"); // clamped numerically, not teleported to current EP2
  } finally {
    setup.renderer.destroy();
  }
});

test("q quits while the queue drawer is open", async () => {
  const modes: string[] = [];
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={(m) => modes.push(m)} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // drawer open
    setup.mockInput.pressKey("q");
    await setup.renderOnce();
    expect(modes).toEqual(["stop"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("ctrl+c quits from Home", async () => {
  const modes: string[] = [];
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={(m) => modes.push(m)} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("c", { ctrl: true });
    await setup.renderOnce();
    expect(modes).toEqual(["stop"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("ctrl+c quits while the queue drawer is open", async () => {
  const modes: string[] = [];
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={(m) => modes.push(m)} />, { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close");
    setup.mockInput.pressKey("c", { ctrl: true });
    await setup.renderOnce();
    expect(modes).toEqual(["stop"]);
  } finally {
    setup.renderer.destroy();
  }
});

function searchStubServices() {
  let titles!: TitleRepo;
  const services = makeServices((db) => {
    titles = new TitleRepo(db);
    const playables = new PlayableRepo(db);
    const t = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Queue Head Show", externalId: "https://x/qh/" });
    playables.replaceForTitle(t.id, "lucifer-donghua", [1, 2, 3].map((n) => ({ externalRef: `https://x/qh/ep-${n}/`, label: String(n), number: n })));
    const eps = playables.listForTitle(t.id);
    new PlayQueueRepo(db).save(eps.map((e) => ({ titleId: t.id, playableId: e.id })), 0);
  });
  (services as { search: unknown }).search = {
    search: async () => titles.list(),
    lastErrors: () => [],
  };
  return services;
}

async function waitSearchResults(setup: Awaited<ReturnType<typeof testRender>>): Promise<string> {
  const start = Date.now();
  let frame = "";
  while (Date.now() - start < 6_000) {
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    if (frame.includes("▶ Queue Head Show")) return frame;
    await new Promise((r) => setTimeout(r, 120));
  }
  return frame;
}

test("Enter opens result after drawer open/close blurred the search input", async () => {
  const setup = await testRender(<App services={searchStubServices()} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("2");
    await setup.renderOnce();
    await setup.mockInput.typeText("head");
    await waitSearchResults(setup);
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("☰ Queue"));
    setup.mockMouse.click((lines[row] ?? "").indexOf("☰ Queue") + 1, row);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close"); // drawer opened (blurs search)
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("✕ Close"); // drawer closed
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 300));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("g/G first/last"); // Details opened
  } finally {
    setup.renderer.destroy();
  }
});

test("Enter opens result after Esc blurred the search input", async () => {
  const setup = await testRender(<App services={searchStubServices()} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("2");
    await setup.renderOnce();
    await setup.mockInput.typeText("head");
    await waitSearchResults(setup);
    setup.mockInput.pressEscape(); // back action blurs input (stays on Search: stack empty)
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Search:");
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 300));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("g/G first/last");
  } finally {
    setup.renderer.destroy();
  }
});

test("returning from Details via Esc refocuses the search input (typing resumes)", async () => {
  const setup = await testRender(<App services={searchStubServices()} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("2");
    await setup.renderOnce();
    await setup.mockInput.typeText("head");
    await waitSearchResults(setup);
    setup.mockInput.pressEnter(); // focused submit -> Details
    await new Promise((r) => setTimeout(r, 300));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("g/G first/last");
    setup.mockInput.pressEscape(); // back to Search
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Search:");
    await setup.mockInput.typeText("x");
    await new Promise((r) => setTimeout(r, 600));
    await setup.renderOnce();
    const searchLine = setup.captureCharFrame().split("\n").find((l) => l.includes("Search:")) ?? "";
    // Typing resumes (query itself resets on remount — pre-existing behavior).
    expect(searchLine).toContain("Search: x");
  } finally {
    setup.renderer.destroy();
  }
});

test("clicking the search input re-focuses it after Esc blur", async () => {
  const setup = await testRender(<App services={searchStubServices()} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("2");
    await setup.renderOnce();
    await setup.mockInput.typeText("head");
    await waitSearchResults(setup);
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("Search:"));
    setup.mockMouse.click((lines[row] ?? "").indexOf("Search:") + 2, row);
    await setup.renderOnce();
    await setup.mockInput.typeText("z");
    await new Promise((r) => setTimeout(r, 600));
    await setup.renderOnce();
    const searchLine = setup.captureCharFrame().split("\n").find((l) => l.includes("Search:")) ?? "";
    expect(searchLine).toContain("headz");
  } finally {
    setup.renderer.destroy();
  }
});

test("drawer C + Enter clears the queue and the mini-bar disappears", async () => {
  const services = queueSeededServices();
  const setup = await testRender(<App services={services} onQuit={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 250));
    setup.mockInput.pressKey("v");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("✕ Close");
    setup.mockInput.pressKey("C");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Clear ALL");
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 300));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("✕ Close"); // drawer auto-closed (queue empty)
    expect(frame).not.toContain("☰ Queue"); // mini-bar gone
    expect(services.playback.snapshot().queueLength).toBe(0);
  } finally {
    setup.renderer.destroy();
  }
});
