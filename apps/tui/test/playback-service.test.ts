import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import {
  openDb,
  runMigrations,
  DownloadRepo,
  PlayableRepo,
  PlayQueueRepo,
  ProgressRepo,
  ProviderRefRepo,
  SettingsRepo,
  TitleRepo,
  WatchedRepo,
} from "@tui-stream/storage";
import { PlaybackService, type ResolvedCandidate } from "../src/services/playback";
import { FakeMpv, type FakeBehavior } from "./fake-mpv";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await sleep(10);
  }
}

function setup(opts?: {
  candidates?: string[];
  behaviorFor?: (i: number) => FakeBehavior;
  mpvAvailable?: boolean;
  seedPlayables?: boolean;
  poster?: string;
  resolveGate?: Promise<void>;
  /** Return true to make that resolve attempt throw (attempt is 1-based per ref). */
  resolveFails?: (ref: string, attempt: number) => boolean;
  /** Fake yt-dlp extraction (prefetch path only). */
  extractDirectUrls?: (url: string) => Promise<ResolvedCandidate[] | null>;
}) {
  const dir = mkdtempSync(join(tmpdir(), "tui-stream-playback-"));
  const db = openDb(join(dir, "app.db"));
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const progress = new ProgressRepo(db);
  const watched = new WatchedRepo(db);
  const playQueue = new PlayQueueRepo(db);
  const settings = new SettingsRepo(db);

  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Play Show",
    externalId: "https://x/show",
    ...(opts?.poster ? { poster: opts.poster } : {}),
  });
  if (opts?.seedPlayables ?? true) {
    playables.replaceForTitle(title.id, "lucifer-donghua", [
      { externalRef: "https://x/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/ep-3/", label: "3", number: 3 },
    ]);
  }
  const eps = playables.listForTitle(title.id);
  const resolveCalls: string[] = [];
  const downloadsRepo = new DownloadRepo(db);

  const provider: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["RESOLVE", "DETAILS", "PLAYABLES"]),
    resolve: async (ref: string) => {
      if (opts?.resolveGate) await opts.resolveGate;
      resolveCalls.push(ref);
      const attempt = resolveCalls.filter((r) => r === ref).length;
      if (opts?.resolveFails?.(ref, attempt)) throw new Error("transient resolve failure");
      return (opts?.candidates ?? ["https://dm/embed/1", "https://dm/embed/2"]).map((url) => ({
        provider: "dailymotion",
        url: url.endsWith("1") && ref.includes("ep-1") ? url : url,
      }));
    },
    details: async (ref: string) => ({ kind: "anime", name: "Play Show", externalId: ref }),
    playables: async () => [
      { externalRef: "https://x/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/ep-3/", label: "3", number: 3 },
    ],
  };
  const aggregator = new Aggregator(new Registry([{ provider, priority: 1, enabled: true }]));
  const fake = new FakeMpv(opts?.behaviorFor);
  let socketCounter = 0;
  const service = new PlaybackService({
    aggregator,
    titles,
    refs,
    playables,
    progress,
    watched,
    playQueue,
    settings,
    localFileFor: (playableId) => {
      const p = downloadsRepo.donePathForPlayable(playableId);
      return p && existsSync(p) ? p : null;
    },
    launcher: fake.launcher,
    mpvAvailable: opts?.mpvAvailable ?? true,
    socketPath: () => join(dir, `mpv-${socketCounter++}.sock`),
    saveIntervalMs: 40,
    startupTimeoutMs: 2_000,
    ...(opts?.extractDirectUrls ? { extractDirectUrls: opts.extractDirectUrls } : {}),
  });
  return { service, fake, progress, watched, playQueue, downloadsRepo, resolveCalls, aggregator, titles, refs, playablesRepo: playables, settings, db, dir, titleId: title.id, eps };
}

test("play launches mpv, confirms file-loaded, commands reach fake (pause/seek/volume/sub)", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const snap = service.snapshot();
    expect(snap.status).toBe("playing");
    expect(snap.episodeLabel).toBe("1");
    expect(fake.launches[0]?.url).toBe("https://dm/embed/1");
    expect(fake.launches[0]?.startSec).toBeUndefined();

    const server = fake.lastServer();
    await service.pauseToggle();
    await waitFor(() => server.commands.some((c) => c[0] === "cycle" && c[1] === "pause"));
    await service.seekBy(5);
    await waitFor(() => server.commands.some((c) => c[0] === "seek" && c[1] === 5));
    await service.setVolume(5);
    await waitFor(() => server.commands.some((c) => c[0] === "set_property" && c[1] === "volume" && c[2] === 85));
    await service.cycleSub();
    await waitFor(() => server.commands.some((c) => c[0] === "cycle" && c[1] === "sub"));
    expect(service.snapshot().subTrack).toBe("English");
    expect(service.snapshot().audioTrack).toBe("Japanese");
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("progress saves on interval; crossing watchedAtPct marks watched and deletes progress", async () => {
  const { service, fake, progress, watched, titleId, eps } = setup();
  try {
    await service.playPlayable(titleId, eps[0]!.id);
    const server = fake.lastServer();
    server.emitTimePos(600); // 50% of 1200
    await waitFor(() => progress.getByTitle(titleId)?.positionSec === 600);
    server.emitTimePos(1150); // ~96% >= 90%
    await waitFor(() => watched.has(eps[0]!.id));
    expect(progress.getByTitle(titleId)).toBeNull();
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("first candidate exits early → second candidate plays", async () => {
  const { service, fake, titleId, eps } = setup({ behaviorFor: (i) => (i === 0 ? "exit-early" : "ok") });
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    expect(fake.launches).toHaveLength(2);
    expect(fake.launches[1]?.url).toBe("https://dm/embed/2");
    expect(service.snapshot().status).toBe("playing");
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("all candidates fail → false + error snapshot, no live handles", async () => {
  const { service, fake, titleId, eps } = setup({ behaviorFor: () => "exit-early" });
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(false);
    expect(service.snapshot().status).toBe("error");
    expect(service.snapshot().error).toContain("all sources failed");
    expect(fake.liveHandles).toBe(0);
  } finally {
    await fake.closeAll();
  }
});

test("external mpv exit mid-playback → progress saved, status idle", async () => {
  const { service, fake, progress, titleId, eps } = setup();
  try {
    await service.playPlayable(titleId, eps[0]!.id);
    fake.lastServer().emitTimePos(300);
    await waitFor(() => service.snapshot().timePos === 300);
    await fake.lastServer().closeFromOutside();
    await waitFor(() => service.snapshot().status === "idle");
    expect(progress.getByTitle(titleId)?.positionSec).toBe(300);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("EOF auto-advances to the next queue entry (current marked watched)", async () => {
  const { service, fake, watched, titleId, eps } = setup();
  try {
    await service.playPlayable(titleId, eps[0]!.id);
    fake.lastServer().emitTimePos(1200);
    fake.lastServer().emitEof();
    await waitFor(
      () => service.snapshot().playableId === eps[1]!.id && service.snapshot().status === "playing",
    );
    expect(watched.has(eps[0]!.id)).toBe(true);
    const snap = service.snapshot();
    expect(snap.queueLength).toBe(3);
    expect(snap.queueIndex).toBe(1);
    expect(snap.nextPlayable?.playableId).toBe(eps[2]!.id);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("playNextForTitle resumes unfinished episode with --start", async () => {
  const { service, fake, progress, watched, titleId, eps } = setup();
  try {
    watched.mark(titleId, eps[0]!.id);
    progress.upsert(titleId, eps[1]!.id, 450, 1200);
    expect(await service.playNextForTitle(titleId)).toBe(true);
    expect(fake.launches[0]?.startSec).toBe(450);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("rapid nextEpisode presses never leave more than one live mpv handle", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    await service.playPlayable(titleId, eps[0]!.id);
    await Promise.all([service.nextEpisode(), service.nextEpisode(), service.nextEpisode()]);
    expect(fake.maxLiveHandles).toBe(1);
    expect(fake.liveHandles).toBe(1);
    // ep1 -> ep2 -> ep3 -> (no next) stays ep3
    expect(service.snapshot().episodeLabel).toBe("3");
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("stop() sends quit, saves progress, goes idle", async () => {
  const { service, fake, progress, titleId, eps } = setup();
  try {
    await service.playPlayable(titleId, eps[0]!.id);
    const server = fake.lastServer();
    server.emitTimePos(200);
    await waitFor(() => service.snapshot().timePos === 200);
    await service.stop();
    expect(server.commands.some((c) => c[0] === "quit")).toBe(true);
    expect(service.snapshot().status).toBe("idle");
    expect(progress.getByTitle(titleId)?.positionSec).toBe(200);
  } finally {
    await fake.closeAll();
  }
});

test("mpv unavailable → false + clear error, launcher never called", async () => {
  const { service, fake, titleId, eps } = setup({ mpvAvailable: false });
  expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(false);
  expect(fake.launches).toHaveLength(0);
  expect(service.snapshot().error).toContain("mpv not found");
  await fake.closeAll();
});

test("playNextForTitle fetches playables when none cached (feed-card Enter path)", async () => {
  const { service, fake, playablesRepo, titleId } = setup({ seedPlayables: false });
  try {
    expect(await service.playNextForTitle(titleId)).toBe(true);
    expect(fake.launches).toHaveLength(1);
    expect(service.snapshot().episodeLabel).toBe("1");
    expect(playablesRepo.listForTitle(titleId)).toHaveLength(3); // cached as a side effect
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("stream dies after file-loaded (end-file error) → error snapshot with message, progress saved", async () => {
  const { service, fake, progress, titleId, eps } = setup();
  try {
    await service.playPlayable(titleId, eps[0]!.id);
    const server = fake.lastServer();
    server.emitTimePos(100);
    await waitFor(() => service.snapshot().timePos === 100);
    server.emitError("HTTP 403 segment");
    // Slave session: first stream death retries once (relaunch succeeds), second surfaces.
    await waitFor(() => fake.launches.length === 2);
    await waitFor(() => service.snapshot().status === "playing");
    fake.lastServer().emitError("HTTP 403 segment");
    await waitFor(() => service.snapshot().status === "error");
    expect(service.snapshot().error).toContain("403");
    expect(progress.getByTitle(titleId)?.positionSec).toBe(100);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("first candidate errors before file-loaded → falls through to second candidate", async () => {
  const { service, fake, titleId, eps } = setup({ behaviorFor: (i) => (i === 0 ? "error-early" : "ok") });
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    expect(fake.launches).toHaveLength(2);
    expect(service.snapshot().status).toBe("playing");
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("a throwing progress repo cannot crash playback (save failures are swallowed)", async () => {  const dir = mkdtempSync(join(tmpdir(), "tui-stream-savethrow-"));
  const db = openDb(join(dir, "app.db"));
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const watched = new WatchedRepo(db);
  const settings = new SettingsRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", { kind: "anime", name: "Throw Show", externalId: "https://x/show" });
  playables.replaceForTitle(title.id, "lucifer-donghua", [{ externalRef: "https://x/ep-1/", label: "1", number: 1 }]);
  const eps = playables.listForTitle(title.id);
  const throwingProgress = {
    getByTitle: () => null,
    upsert: () => {
      throw new Error("db locked");
    },
    deleteForPlayable: () => {
      throw new Error("db locked");
    },
    listRecent: () => [],
  };
  const provider: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["RESOLVE"]),
    resolve: async () => [{ provider: "dailymotion", url: "https://dm/embed/1" }],
  };
  const aggregator = new Aggregator(new Registry([{ provider, priority: 1, enabled: true }]));
  const fake = new FakeMpv();
  const service = new PlaybackService({
    aggregator,
    titles,
    refs,
    playables,
    progress: throwingProgress as unknown as ProgressRepo,
    watched,
    settings,
    launcher: fake.launcher,
    mpvAvailable: true,
    socketPath: () => join(dir, "mpv.sock"),
    saveIntervalMs: 40,
    startupTimeoutMs: 2_000,
  });
  try {
    expect(await service.playPlayable(title.id, eps[0]!.id)).toBe(true);
    fake.lastServer().emitTimePos(500);
    await sleep(150); // several save ticks, all throwing internally
    expect(service.snapshot().status).toBe("playing"); // still alive, no crash
    await service.pauseToggle();
    await sleep(50);
    expect(service.snapshot().status).toBe("paused"); // pause path (which saves) survived the throw
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("stop() escalates SIGTERM → SIGKILL for a wedged mpv and still completes", async () => {
  const { service, fake, titleId, eps } = setup({ behaviorFor: () => "ignore-term" });
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const started = Date.now();
    await service.stop();
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(fake.killSignals[0]).toEqual(["SIGTERM", "SIGKILL"]);
    expect(fake.liveHandles).toBe(0);
    expect(service.snapshot().status).toBe("idle");
  } finally {
    await fake.closeAll();
  }
});

test("stop() during startup aborts the in-flight launch (play resolves false, nothing left running)", async () => {
  const { service, fake, titleId, eps } = setup({ behaviorFor: () => "slow-load" });
  try {
    const playing = service.playPlayable(titleId, eps[0]!.id);
    await sleep(100); // launch in flight, file-loaded still pending (1200ms)
    const stopping = service.stop();
    expect(await playing).toBe(false);
    await stopping;
    expect(fake.liveHandles).toBe(0);
    expect(service.snapshot().status).toBe("idle");
  } finally {
    await fake.closeAll();
  }
});

// --- Phase 7 Task 2: Skip Intro ---

test("intro-like chapters → introEndAt active in window; skipIntro seeks absolute past it", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const server = fake.lastServer();
    server.chapters = [
      { title: "Intro", time: 0 },
      { title: "Episode", time: 90 },
      { title: "End", time: 1200 },
    ];
    server.emitChapters();
    server.emitTimePos(10);
    await waitFor(() => service.snapshot().introEndAt === 90);

    server.emitTimePos(95); // past chapter 2 start → prompt gone
    await waitFor(() => service.snapshot().introEndAt === null);

    server.emitTimePos(10); // back inside intro window → prompt returns (≤90s, before ch2)
    await waitFor(() => service.snapshot().introEndAt === 90);

    await service.skipIntro();
    await waitFor(() => server.commands.some((c) => c[0] === "seek" && c[1] === 90 && c[2] === "absolute"));
    await waitFor(() => service.snapshot().introEndAt === null); // fake applied absolute seek → timePos 90
  } finally {
    await fake.closeAll();
  }
});

test("no chapters (chapterless stream) → introEndAt always null, skipIntro is a no-op", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const server = fake.lastServer();
    server.emitTimePos(10);
    await sleep(80);
    expect(service.snapshot().introEndAt).toBeNull();
    const before = server.commands.length;
    await service.skipIntro();
    await sleep(50);
    expect(server.commands.length).toBe(before); // no seek issued
  } finally {
    await fake.closeAll();
  }
});

test("chapter 2 starting after 120s (or single chapter) → not an intro", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const server = fake.lastServer();
    server.chapters = [
      { title: "Cold open", time: 0 },
      { title: "Episode", time: 300 },
    ];
    server.emitChapters();
    server.emitTimePos(10);
    await sleep(80);
    expect(service.snapshot().introEndAt).toBeNull();

    server.chapters = [{ title: "Only", time: 0 }];
    server.emitChapters();
    await sleep(80);
    expect(service.snapshot().introEndAt).toBeNull();
  } finally {
    await fake.closeAll();
  }
});

// --- Phase 7 Task 3: Up Next posterUrl ---

test("snapshot nextPlayable derives from the queue and carries the title poster (null without one)", async () => {
  const withPoster = setup({ poster: "https://img.example/poster.webp" });
  try {
    expect(await withPoster.service.playPlayable(withPoster.titleId, withPoster.eps[0]!.id)).toBe(true);
    const next = withPoster.service.snapshot().nextPlayable;
    expect(next?.label).toBe("2");
    expect(next?.posterUrl).toBe("https://img.example/poster.webp");
  } finally {
    await withPoster.fake.closeAll();
  }

  const bare = setup();
  try {
    expect(await bare.service.playPlayable(bare.titleId, bare.eps[0]!.id)).toBe(true);
    expect(bare.service.snapshot().nextPlayable?.posterUrl).toBeNull();
  } finally {
    await bare.fake.closeAll();
  }
});

// --- Deferred minors: introEndAt lifecycle ---

test("chapters arriving during startup show the prompt as soon as playback starts", async () => {
  const { service, fake, titleId, eps } = setup({ behaviorFor: () => "slow-load" });
  try {
    const playing = service.playPlayable(titleId, eps[0]!.id);
    await waitFor(() => fake.servers.length === 1);
    const server = fake.lastServer();
    server.chapters = [
      { title: "Intro", time: 0 },
      { title: "Episode", time: 90 },
    ];
    server.emitChapters(); // arrives while status is still "starting"
    server.emitTimePos(5);
    expect(await playing).toBe(true);
    // No further time-pos emissions: the starting→playing transition itself must refresh.
    await waitFor(() => service.snapshot().introEndAt === 90);
  } finally {
    await fake.closeAll();
  }
});

test("stream error clears the skip-intro hint", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const server = fake.lastServer();
    server.chapters = [
      { title: "Intro", time: 0 },
      { title: "Episode", time: 90 },
    ];
    server.emitChapters();
    server.emitTimePos(10);
    await waitFor(() => service.snapshot().introEndAt === 90);

    server.emitError("HTTP 403 segment");
    // First death retries in the slave session; the relaunched (chapterless) server keeps the hint cleared.
    await waitFor(() => fake.launches.length === 2);
    await waitFor(() => service.snapshot().status === "playing");
    expect(service.snapshot().introEndAt).toBeNull();
    fake.lastServer().emitError("HTTP 403 segment");
    await waitFor(() => service.snapshot().status === "error");
    expect(service.snapshot().error).toContain("HTTP 403");
    expect(service.snapshot().introEndAt).toBeNull();
  } finally {
    await fake.closeAll();
  }
});

// --- Deferred minors: malformed chapter payloads are inert ---

test("malformed chapter-list payloads never activate Skip Intro (valid control does)", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const server = fake.lastServer();
    const malformed: unknown[] = [
      "not-an-array",
      [{ title: "A", time: 0 }, null],
      [{ title: "A", time: 0 }, { title: "B", time: "90" }],
      [{ title: "A", time: 0 }, { title: "B", time: -5 }],
      [{ title: "A", time: 0 }, { title: "B", time: null }], // NaN wire form
      [{}, {}],
      [],
    ];
    for (const payload of malformed) {
      server.chapters = payload as never;
      server.emitChapters();
      server.emitTimePos(10);
      await sleep(60);
      expect(service.snapshot().introEndAt).toBeNull();
    }
    // Control: a well-formed intro payload activates the prompt.
    server.chapters = [
      { title: "Intro", time: 0 },
      { title: "Episode", time: 90 },
    ];
    server.emitChapters();
    server.emitTimePos(10);
    await waitFor(() => service.snapshot().introEndAt === 90);
  } finally {
    await fake.closeAll();
  }
});

// --- Play queue (Spotify player) ---

test("playing an unqueued episode builds the full-season queue with playhead on it", async () => {
  const { service, fake, playQueue, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    const snap = service.snapshot();
    expect(snap.queueLength).toBe(3);
    expect(snap.queueIndex).toBe(1);
    expect(snap.playableId).toBe(eps[1]!.id);
    expect(playQueue.load()).toEqual({
      entries: eps.map((e) => ({ titleId, playableId: e.id })),
      currentIndex: 1,
    });
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("playing a queued episode jumps the playhead without rebuilding", async () => {
  const { service, fake, playQueue, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    expect(await service.playPlayable(titleId, eps[2]!.id)).toBe(true);
    const snap = service.snapshot();
    expect(snap.queueIndex).toBe(2);
    expect(snap.playableId).toBe(eps[2]!.id);
    expect(playQueue.load().entries).toEqual(eps.map((e) => ({ titleId, playableId: e.id })));
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("next/previous step through the queue including watched entries", async () => {
  const { service, fake, watched, titleId, eps } = setup();
  try {
    watched.mark(titleId, eps[2]!.id);
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    expect(await service.nextEpisode()).toBe(true); // watched ep3 plays anyway
    expect(service.snapshot().playableId).toBe(eps[2]!.id);
    expect(await service.previousEpisode()).toBe(true);
    expect(service.snapshot().playableId).toBe(eps[1]!.id);
    expect(await service.previousEpisode()).toBe(true);
    expect(service.snapshot().playableId).toBe(eps[0]!.id);
    expect(await service.previousEpisode()).toBe(false); // bounds
    expect(service.snapshot().playableId).toBe(eps[0]!.id);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("auto-advance at EOF plays the next entry and stops at queue end", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    fake.lastServer().emitEof();
    await waitFor(() => service.snapshot().playableId === eps[2]!.id && service.snapshot().status === "playing");
    fake.lastServer().emitEof();
    await waitFor(() => service.snapshot().status === "ended");
    expect(service.snapshot().queueIndex).toBe(2);
    expect(service.snapshot().queueLength).toBe(3);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("auto-advance into a watched entry sets watchedNotice; skipWatched jumps to next unwatched", async () => {
  const { service, fake, watched, playablesRepo, titleId, eps } = setup();
  try {
    playablesRepo.replaceForTitle(titleId, "lucifer-donghua", [
      { externalRef: "https://x/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/ep-2/", label: "2", number: 2 },
      { externalRef: "https://x/ep-3/", label: "3", number: 3 },
      { externalRef: "https://x/ep-4/", label: "4", number: 4 },
    ], new Date().toISOString());
    const eps4 = playablesRepo.listForTitle(titleId);
    watched.mark(titleId, eps4[2]!.id); // ep3 watched
    expect(await service.playPlayable(titleId, eps4[1]!.id)).toBe(true);
    fake.lastServer().emitEof();
    await waitFor(
      () => service.snapshot().playableId === eps4[2]!.id && service.snapshot().status === "playing",
    );
    expect(service.snapshot().watchedNotice).toEqual({ playableId: eps4[2]!.id, label: "3" });
    expect(await service.skipWatched()).toBe(true);
    await waitFor(() => service.snapshot().playableId === eps4[3]!.id && service.snapshot().status === "playing");
    expect(service.snapshot().watchedNotice).toBeNull();
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("skipWatched with no unwatched ahead just dismisses the notice", async () => {
  const { service, fake, watched, titleId, eps } = setup();
  try {
    watched.mark(titleId, eps[2]!.id);
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    fake.lastServer().emitEof();
    await waitFor(
      () => service.snapshot().playableId === eps[2]!.id && service.snapshot().status === "playing",
    );
    expect(service.snapshot().watchedNotice).not.toBeNull();
    expect(await service.skipWatched()).toBe(false);
    expect(service.snapshot().watchedNotice).toBeNull();
    expect(service.snapshot().playableId).toBe(eps[2]!.id);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("addToQueue dedupes and persists; remove/move adjust playhead", async () => {
  const { service, playQueue, titleId, eps } = setup();
  try {
    const entries = eps.map((e) => ({ titleId, playableId: e.id }));
    expect(service.addToQueue([entries[0]!, entries[1]!])).toBe(2);
    expect(service.addToQueue([entries[1]!, entries[2]!])).toBe(1); // ep2 deduped
    expect(playQueue.load()).toEqual({ entries, currentIndex: 0 });
    service.moveQueueEntry(2, 0); // ep3 to front; playhead follows ep1 to index 1
    expect(playQueue.load().entries.map((e) => e.playableId)).toEqual([eps[2]!.id, eps[0]!.id, eps[1]!.id]);
    expect(playQueue.load().currentIndex).toBe(1);
    service.removeFromQueue(1); // remove ep1 (playhead) while idle
    expect(playQueue.load().entries.map((e) => e.playableId)).toEqual([eps[2]!.id, eps[1]!.id]);
    expect(playQueue.load().currentIndex).toBe(1);
    expect(service.snapshot().queueLength).toBe(2);
  } finally {
    await service.stop().catch(() => {});
  }
});

test("removing the playing entry stops playback", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    service.removeFromQueue(0);
    await waitFor(() => service.snapshot().status === "idle");
    expect(service.snapshot().queueLength).toBe(2);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("restored queue prunes entries with missing playables", async () => {
  const w = setup();
  const entries = w.eps.map((e) => ({ titleId: w.titleId, playableId: e.id }));
  w.playQueue.save(entries, 1);
  w.db.query("DELETE FROM playable WHERE id = ?").run(w.eps[1]!.id);
  const fresh = new (await import("../src/services/playback")).PlaybackService({
    aggregator: w.aggregator,
    titles: w.titles,
    refs: w.refs,
    playables: w.playablesRepo,
    progress: w.progress,
    watched: w.watched,
    playQueue: w.playQueue,
    settings: w.settings,
    launcher: w.fake.launcher,
    mpvAvailable: true,
    socketPath: () => join(tmpdir(), `tui-stream-prune-${Date.now()}.sock`),
    saveIntervalMs: 40,
    startupTimeoutMs: 2_000,
  });
  const snap = fresh.snapshot();
  expect(snap.queueLength).toBe(2);
  expect(snap.queueIndex).toBe(1); // clamped onto ep3
  expect(snap.episodeLabel).toBe("3");
  await fresh.stop().catch(() => {});
  await w.fake.closeAll();
});

test("manual next racing EOF auto-advance does not double-launch or skip", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const raced = service.nextEpisode(); // manual next enqueued first (bumps nav token)
    fake.lastServer().emitEof(); // EOF for ep1 arrives after; advance must not fire again
    await raced;
    await waitFor(() => service.snapshot().status === "playing");
    await sleep(150); // let any queued advance settle
    expect(fake.maxLiveHandles).toBe(1); // never two mpvs at once
    expect(service.snapshot().playableId).toBe(eps[1]!.id); // landed ep2 exactly once
    expect(fake.launches.length).toBe(2); // ep1 + ep2 only
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

// --- Resolve cache + prefetch ---

test("second play of the same episode hits the resolve cache", async () => {
  const { service, fake, resolveCalls, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    await service.stop();
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    expect(resolveCalls.filter((r) => r.includes("ep-1")).length).toBe(1);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("prefetch resolves next and previous after launch without extra plays", async () => {
  const { service, fake, resolveCalls, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    await waitFor(
      () =>
        resolveCalls.filter((r) => r.includes("ep-1")).length === 1 &&
        resolveCalls.filter((r) => r.includes("ep-3")).length === 1,
    );
    expect(fake.launches.length).toBe(1); // prefetch never launches mpv
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("90% tick does not re-resolve the already-prefetched next episode", async () => {
  const { service, fake, resolveCalls, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    await waitFor(() => resolveCalls.filter((r) => r.includes("ep-3")).length === 1);
    fake.lastServer().emitTimePos(1150); // ~96% of 1200sx1.2? duration default check below scales via snap
    await sleep(200);
    fake.lastServer().emitTimePos(1180);
    await sleep(200);
    expect(resolveCalls.filter((r) => r.includes("ep-3")).length).toBe(1);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("cached URL launch failure re-resolves fresh and succeeds", async () => {
  const { service, fake, resolveCalls, titleId, eps } = setup({
    behaviorFor: (i) => (i < 4 ? "error-early" : "ok"),
  });
  try {
    // First play: both candidates exit early → false (urls now cached).
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(false);
    // Second play: cached candidates fail again, then one fresh re-resolve retries and succeeds.
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    expect(resolveCalls.filter((r) => r.includes("ep-1")).length).toBe(2);
    expect(fake.launches.length).toBe(5); // 2 + 2 cached + 1 fresh-ok
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("local downloaded file bypasses resolve entirely", async () => {
  const w = setup();
  try {
    const row = w.downloadsRepo.enqueue(w.titleId, w.eps[0]!.id);
    const dir = join(w.dir ?? "", "videos");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "Download Show EP1.mp4");
    writeFileSync(file, "video");
    w.downloadsRepo.update(row.id, { status: "done", path: file });
    expect(await w.service.playPlayable(w.titleId, w.eps[0]!.id)).toBe(true);
    expect(w.fake.launches[0]?.url).toBe(file);
    expect(w.resolveCalls.filter((r) => r.includes("ep-1")).length).toBe(0);
  } finally {
    await w.service.stop().catch(() => {});
    await w.fake.closeAll();
  }
});

test("pauseToggle starts playback from a restored stopped queue", async () => {
  const w = setup();
  try {
    const entries = w.eps.map((e) => ({ titleId: w.titleId, playableId: e.id }));
    w.playQueue.save(entries, 1);
    const fresh = new (await import("../src/services/playback")).PlaybackService({
      aggregator: w.aggregator,
      titles: w.titles,
      refs: w.refs,
      playables: w.playablesRepo,
      progress: w.progress,
      watched: w.watched,
      settings: w.settings,
      playQueue: w.playQueue,
      launcher: w.fake.launcher,
      mpvAvailable: true,
      socketPath: () => join(tmpdir(), `tui-stream-restart-${Date.now()}.sock`),
      saveIntervalMs: 40,
      startupTimeoutMs: 2_000,
    });
    expect(fresh.snapshot().status).toBe("idle");
    expect(fresh.snapshot().playableId).toBe(w.eps[1]!.id);
    await fresh.pauseToggle();
    await waitFor(() => fresh.snapshot().status === "playing");
    expect(fresh.snapshot().playableId).toBe(w.eps[1]!.id);
    await fresh.stop().catch(() => {});
  } finally {
    await w.fake.closeAll();
  }
});

test("pauseToggle replays the final entry after queue-end ended", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[2]!.id)).toBe(true);
    fake.lastServer().emitEof();
    await waitFor(() => service.snapshot().status === "ended");
    const launchesBefore = fake.launches.length;
    await service.pauseToggle();
    await waitFor(() => service.snapshot().status === "playing");
    expect(service.snapshot().playableId).toBe(eps[2]!.id);
    expect(fake.launches.length).toBe(launchesBefore + 1);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("removing the starting entry during resolve aborts the launch", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const w = setup({ resolveGate: gate });
  try {
    const playing = w.service.playPlayable(w.titleId, w.eps[0]!.id);
    await waitFor(() => w.resolveCalls.length >= 0 && w.service.snapshot().queueLength === 3);
    await sleep(50); // launch is parked inside the gated resolve
    w.service.removeFromQueue(0);
    release();
    expect(await playing).toBe(false);
    expect(w.fake.launches.length).toBe(0);
    await waitFor(() => w.service.snapshot().status === "idle");
    expect(w.service.snapshot().queueLength).toBe(2);
  } finally {
    await w.service.stop().catch(() => {});
    await w.fake.closeAll();
  }
});

test("restored playhead follows its playable when an earlier entry is pruned", async () => {
  const w = setup();
  const entries = w.eps.map((e) => ({ titleId: w.titleId, playableId: e.id }));
  w.playQueue.save(entries, 1); // playhead on ep2
  w.db.query("DELETE FROM playable WHERE id = ?").run(w.eps[0]!.id);
  const fresh = new (await import("../src/services/playback")).PlaybackService({
    aggregator: w.aggregator,
    titles: w.titles,
    refs: w.refs,
    playables: w.playablesRepo,
    progress: w.progress,
    watched: w.watched,
    settings: w.settings,
    playQueue: w.playQueue,
    launcher: w.fake.launcher,
    mpvAvailable: true,
    socketPath: () => join(tmpdir(), `tui-stream-prune2-${Date.now()}.sock`),
    saveIntervalMs: 40,
    startupTimeoutMs: 2_000,
  });
  const snap = fresh.snapshot();
  expect(snap.queueLength).toBe(2);
  expect(snap.playableId).toBe(w.eps[1]!.id); // identity-following, not numeric clamp onto ep3
  expect(snap.queueIndex).toBe(0);
  expect(w.playQueue.load()).toEqual({ entries: [entries[1]!, entries[2]!], currentIndex: 0 });
  await fresh.stop().catch(() => {});
  await w.fake.closeAll();
});

test("queue entries dropped mid-session are pruned before next playback", async () => {
  const { service, fake, playablesRepo, playQueue, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    playablesRepo.replaceForTitle(titleId, "lucifer-donghua", [
      { externalRef: "https://x/ep-1/", label: "1", number: 1 },
      { externalRef: "https://x/ep-3/", label: "3", number: 3 },
    ], new Date().toISOString());
    expect(await service.nextEpisode()).toBe(true);
    expect(service.snapshot().playableId).toBe(eps[2]!.id); // ep3, dead ep2 pruned
    expect(playQueue.load().entries.map((e) => e.playableId)).toEqual([eps[0]!.id, eps[2]!.id]);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("90% prefetch retries after transient resolve failures until next is cached", async () => {
  const { service, fake, resolveCalls, titleId, eps } = setup({
    resolveFails: (ref, attempt) => ref.includes("ep-3") && attempt <= 2,
  });
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    const ep3 = () => resolveCalls.filter((r) => r.includes("ep-3")).length;
    await waitFor(() => ep3() === 1); // launch-time neighbor prefetch: attempt 1 fails
    fake.lastServer().emitTimePos(1150); // ~96% -> save tick retries prefetch: attempt 2 fails
    await waitFor(() => ep3() === 2);
    fake.lastServer().emitTimePos(1160); // next tick retries again: attempt 3 succeeds and caches
    await waitFor(() => ep3() === 3);
    expect(await service.nextEpisode()).toBe(true);
    expect(ep3()).toBe(3); // launch served from cache, no 4th resolve
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("80% prefetch extracts next episode direct urls; next launches the direct pair from cache", async () => {
  const extractCalls: string[] = [];
  const { service, fake, resolveCalls, settings, titleId, eps } = setup({
    extractDirectUrls: async (url) => {
      extractCalls.push(url);
      return [{ url: "https://direct/ep-video.m3u8", audioUrl: "https://direct/ep-audio.m3u8" }];
    },
  });
  try {
    settings.set({ prefetchAtPct: 80 });
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    const ep3 = () => resolveCalls.filter((r) => r.includes("ep-3")).length;
    await waitFor(() => ep3() === 1); // launch-neighbor page prefetch only
    expect(extractCalls).toHaveLength(0); // no extraction at launch (signed-url expiry)
    fake.lastServer().emitTimePos(600); // 50% — still below the extraction trigger
    await sleep(150);
    expect(extractCalls).toHaveLength(0);
    fake.lastServer().emitTimePos(1000); // ~83% >= 80% → extraction prefetch for next
    await waitFor(() => extractCalls.length === 1);
    expect(await service.nextEpisode()).toBe(true);
    expect(ep3()).toBe(1); // page resolve served from cache/pre-fetch, not re-run
    const last = fake.launches[fake.launches.length - 1]!;
    expect(last.url).toBe("https://direct/ep-video.m3u8");
    // Audio attaches via IPC audio-add after load (CLI --audio-files is a
    // colon-split list option and mangles https:// urls).
    await waitFor(() => fake.lastServer().commands.some((c) => c[0] === "audio-add" && c[1] === "https://direct/ep-audio.m3u8"));
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("80% extraction failure falls back to embed-url launch", async () => {
  const extractCalls: string[] = [];
  const { service, fake, titleId, eps } = setup({
    extractDirectUrls: async (url) => {
      extractCalls.push(url);
      return null;
    },
  });
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    fake.lastServer().emitTimePos(1150); // ~96%
    await waitFor(() => extractCalls.length >= 1);
    expect(await service.nextEpisode()).toBe(true);
    const last = fake.launches[fake.launches.length - 1]!;
    expect(last.url).toBe("https://dm/embed/1"); // embed fallback, mpv extracts as before
    expect(fake.lastServer().commands.some((c) => c[0] === "audio-add")).toBe(false);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("extraction prefetch honors prefetchAtPct setting (default 90)", async () => {
  const extractCalls: string[] = [];
  const { service, fake, titleId, eps } = setup({
    extractDirectUrls: async (url) => {
      extractCalls.push(url);
      return [{ url: "https://direct/ep-video.m3u8" }];
    },
  });
  try {
    expect(service.snapshot().queueLength).toBeGreaterThanOrEqual(0);
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    fake.lastServer().emitTimePos(1000); // ~83% — below the 90% default
    await sleep(200);
    expect(extractCalls).toHaveLength(0);
    fake.lastServer().emitTimePos(1150); // ~96% — crosses the default
    await waitFor(() => extractCalls.length === 1);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("seekTo sends an absolute seek to mpv", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    await service.seekTo(300);
    await waitFor(() => fake.lastServer().commands.some((c) => c[0] === "seek" && c[1] === 300 && c[2] === "absolute"));
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("clearQueue stops playback, empties queue and persisted state", async () => {
  const { service, fake, playQueue, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    await service.clearQueue();
    const snap = service.snapshot();
    expect(snap.queueLength).toBe(0);
    expect(snap.status).toBe("idle");
    expect(playQueue.load()).toEqual({ entries: [], currentIndex: 0 });
    expect(fake.liveHandles).toBe(0);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("mpv OSC next mirrors into queue state without relaunch", async () => {
  const { service, fake, playQueue, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    // Slave window built: [EP1, EP2, EP3] around EP2 (pos 1)
    await waitFor(() => fake.lastServer().playlist.length === 3);
    expect(fake.launches.length).toBe(1);
    fake.lastServer().emitOscNext();
    await waitFor(() => service.snapshot().queueIndex === 2);
    expect(service.snapshot().playableId).toBe(eps[2]!.id);
    expect(fake.launches.length).toBe(1); // mirrored, not relaunched
    expect(playQueue.load().currentIndex).toBe(2);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("mpv OSC prev mirrors back without relaunch", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    await waitFor(() => fake.lastServer().playlist.length === 3);
    fake.lastServer().emitOscPrev();
    await waitFor(() => service.snapshot().queueIndex === 0);
    expect(service.snapshot().playableId).toBe(eps[0]!.id);
    expect(fake.launches.length).toBe(1);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("natural EOF advances via mpv playlist without double-advance relaunch", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    await waitFor(() => fake.lastServer().playlist.length === 3);
    fake.lastServer().emitEofAdvance();
    await waitFor(() => service.snapshot().queueIndex === 2);
    await sleep(150);
    expect(service.snapshot().queueIndex).toBe(2); // no skip past EP3
    expect(fake.launches.length).toBe(1); // mirrored, not relaunched
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("80% extraction upgrades the next playlist entry to the direct url (OSC next loads it with audio)", async () => {
  const extractCalls: string[] = [];
  const { service, fake, settings, titleId, eps } = setup({
    extractDirectUrls: async (url) => {
      extractCalls.push(url);
      return [{ url: "https://direct/ep3-video.m3u8", audioUrl: "https://direct/ep3-audio.m3u8" }];
    },
  });
  try {
    settings.set({ prefetchAtPct: 80 });
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    const server = fake.lastServer();
    await waitFor(() => server.playlist.length === 3);
    expect(server.playlist[2]).toBe("https://x/ep-3/"); // episode page appended at launch; mpv resolves it via yt-dlp at load
    server.emitTimePos(1000); // ~83% → extraction prefetch for EP3
    await waitFor(() => extractCalls.length === 1);
    await waitFor(() => server.playlist[2] === "https://direct/ep3-video.m3u8"); // upgraded in place
    server.emitOscNext();
    await waitFor(() => service.snapshot().queueIndex === 2);
    expect(fake.launches.length).toBe(1); // same session
    expect(server.commands.some((c) => c[0] === "audio-add" && c[1] === "https://direct/ep3-audio.m3u8")).toBe(true);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("stream error mid-playback retries once in slave session, then surfaces", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    await waitFor(() => service.snapshot().status === "playing");
    fake.lastServer().emitError("network drop");
    await waitFor(() => fake.launches.length === 2); // retry relaunch
    await waitFor(() => service.snapshot().status === "playing");
    fake.lastServer().emitError("network drop again");
    await waitFor(() => service.snapshot().status === "error");
    expect(service.snapshot().error).toContain("Playback error");
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("extracted audio attaches only after the new entry file-loaded (OSC advance)", async () => {
  const { service, fake, settings, titleId, eps } = setup({
    behaviorFor: (i) => (i === 0 ? "slow-load" : "ok"),
    extractDirectUrls: async () => [{ url: "https://direct/ep3-video.m3u8", audioUrl: "https://direct/ep3-audio.m3u8" }],
  });
  try {
    settings.set({ prefetchAtPct: 80 });
    expect(await service.playPlayable(titleId, eps[1]!.id)).toBe(true);
    const server = fake.lastServer();
    await waitFor(() => server.playlist.length === 3);
    server.emitTimePos(1000); // >=80%: extraction upgrades EP3 entry
    await waitFor(() => server.playlist[2] === "https://direct/ep3-video.m3u8");
    server.emitOscNext(); // pos event now, file-loaded ~1.2s later (slow-load)
    await waitFor(() => server.eventsLog.filter((e) => e === "send:file-loaded").length >= 2, 6_000);
    await waitFor(() => service.snapshot().queueIndex === 2);
    await waitFor(() => server.eventsLog.includes("recv:audio-add"), 6_000);
    const lastLoaded = server.eventsLog.lastIndexOf("send:file-loaded");
    const firstAudioAdd = server.eventsLog.indexOf("recv:audio-add", lastLoaded);
    expect(firstAudioAdd).toBeGreaterThan(lastLoaded); // audio-add only after the new entry loaded
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("launch builds the whole queue as mpv playlist entries (page urls resolved by mpv, not pre-resolved)", async () => {
  const { service, fake, playablesRepo, resolveCalls, titleId } = setup({ seedPlayables: false });
  try {
    playablesRepo.replaceForTitle(
      titleId,
      "lucifer-donghua",
      [1, 2, 3, 4, 5, 6].map((n) => ({ externalRef: `https://x/ep-${n}/`, label: String(n), number: n })),
    );
    const eps = playablesRepo.listForTitle(titleId);
    expect(await service.playPlayable(titleId, eps[2]!.id)).toBe(true); // EP3, queue = whole season
    const server = fake.lastServer();
    await waitFor(() => server.playlist.length === 6);
    expect(server.playlist).toEqual([
      "https://x/ep-1/",
      "https://x/ep-2/",
      "https://dm/embed/1", // current entry: launched via resolved candidate (fallback path preserved)
      "https://x/ep-4/",
      "https://x/ep-5/",
      "https://x/ep-6/",
    ]);
    expect(server.playlistPos).toBe(2);
    // Far entries are never page-resolved by us: mpv/yt-dlp resolves them at load.
    expect(resolveCalls.some((r) => r.includes("ep-1"))).toBe(false);
    expect(resolveCalls.some((r) => r.includes("ep-5"))).toBe(false);
    expect(resolveCalls.some((r) => r.includes("ep-6"))).toBe(false);
    // OSC next walks the full playlist inside the same mpv session.
    server.emitOscNext();
    server.emitOscNext();
    await waitFor(() => service.snapshot().queueIndex === 4);
    expect(service.snapshot().playableId).toBe(eps[4]!.id);
    expect(fake.launches.length).toBe(1);
    server.emitOscPrev();
    await waitFor(() => service.snapshot().queueIndex === 3);
    expect(fake.launches.length).toBe(1);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});

test("queue mutations while playing stay in sync with the mpv playlist", async () => {
  const { service, fake, titleId, eps } = setup();
  try {
    expect(await service.playPlayable(titleId, eps[0]!.id)).toBe(true);
    const server = fake.lastServer();
    await waitFor(() => server.playlist.length === 3);

    service.removeFromQueue(2); // EP3 out (not playing)
    await waitFor(() => server.playlist.length === 2);
    expect(server.playlist[1]).toBe("https://x/ep-2/");

    expect(service.addToQueue([{ titleId, playableId: eps[2]!.id }])).toBe(1); // EP3 back, appended
    await waitFor(() => server.playlist.length === 3);
    expect(server.playlist[2]).toBe("https://x/ep-3/");

    service.moveQueueEntry(2, 1); // EP3 ahead of EP2 everywhere
    await waitFor(() => server.playlist[1] === "https://x/ep-3/");
    expect(server.playlist).toEqual(["https://dm/embed/1", "https://x/ep-3/", "https://x/ep-2/"]);
    expect(service.snapshot().queueEntries.map((e) => e.label)).toEqual(["1", "3", "2"]);
  } finally {
    await service.stop().catch(() => {});
    await fake.closeAll();
  }
});
