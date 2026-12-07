import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import { openDb, runMigrations, DownloadRepo, PlayableRepo, ProgressRepo, ProviderRefRepo, TitleRepo, WatchedRepo, } from "@tui-stream/storage";
import { DetailsService } from "../src/services/details";
import { DetailsScreen } from "../src/ui/screens";

function seededService(provider?: Provider): { service: DetailsService; titleId: number; db: import("bun:sqlite").Database; playables: PlayableRepo } {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-details-ui-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "The Great Ruler [Da Zhuzai]",
    genres: ["Action", "Fantasy"],
    externalId: "https://luciferdonghua.in/anime/the-great-ruler-2023/",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  playables.replaceForTitle(
    title.id,
    "lucifer-donghua",
    [
      { externalRef: "https://x/ep-52/", label: "52", number: 52 },
      { externalRef: "https://x/ep-51/", label: "51", number: 51 },
    ],
    nowIso,
  );
  const deadProvider: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => {
      throw new Error("must not be called for fresh cache");
    },
    playables: async () => {
      throw new Error("must not be called for fresh cache");
    },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: provider ?? deadProvider, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
    watched: new WatchedRepo(db),
    progress: new ProgressRepo(db),
    downloads: new DownloadRepo(db),
  });
  return { service, titleId: title.id, db, playables };
}

test("DetailsScreen lists seeded episodes with title header and meta", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The Great Ruler [Da Zhuzai]");
    expect(frame).toContain("2 episodes");
    expect(frame).toContain("52");
    expect(frame).toContain("51");
  } finally {
    setup.renderer.destroy();
  }
});

test("pressing Enter on an episode calls onPlay with that episode", async () => {
  const { service, titleId } = seededService();
  const played: number[] = [];
  const setup = await testRender(
    <DetailsScreen
      service={service}
      titleId={titleId}
      onPlay={(playableId) => played.push(playableId)}
    />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toHaveLength(1);
  } finally {
    setup.renderer.destroy();
  }
});
test("pressing 'r' force-refreshes episodes even when cache stamps are fresh", async () => {  let playablesCalls = 0;
  const provider: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async (ref: string) => ({ kind: "anime", name: "The Great Ruler [Da Zhuzai]", externalId: ref }),
    playables: async () => {
      playablesCalls++;
      return [{ externalRef: "https://x/ep-99/", label: "99", number: 99 }];
    },
  };
  const { service, titleId } = seededService(provider);
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("52"); // seeded cache (fresh stamps), no provider call yet
    expect(playablesCalls).toBe(0);

    setup.mockInput.pressKey("r");
    await new Promise((r) => setTimeout(r, 100));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(playablesCalls).toBe(1);
    expect(frame).toContain("99");
  } finally {
    setup.renderer.destroy();
  }
});

test("chip grid at 80x24: header panel + first chip row visible", async () => {
  const { service, titleId } = seededService();
  // 52 episodes like the old window test, seeded through the same helper DB
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The Great Ruler [Da Zhuzai]");
    expect(frame).toContain("2 episodes");
    expect(frame).toContain("▶ 51"); // first chip (label from seed order 51,52 sorted asc)
  } finally {
    setup.renderer.destroy();
  }
});

test("52-episode chip grid at 80x24: G/↓/g navigation keeps marker visible", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-window-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "The Great Ruler [Da Zhuzai]",
    externalId: "https://luciferdonghua.in/anime/the-great-ruler-2023/",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  playables.replaceForTitle(
    title.id,
    "lucifer-donghua",
    Array.from({ length: 52 }, (_, i) => ({ externalRef: `https://x/ep-${i + 1}/`, label: String(i + 1), number: i + 1 })),
    nowIso,
  );
  const dead: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => { throw new Error("unused (fresh cache)"); },
    playables: async () => { throw new Error("unused (fresh cache)"); },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  const setup = await testRender(<DetailsScreen service={service} titleId={title.id} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const markerLine = () =>
      setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    expect(markerLine()).toContain("▶ 1");
    setup.mockInput.pressArrow("down"); // +perRow (2 at 80 cols: floor(77/35)) -> ep3
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 3");
    setup.mockInput.pressKey("G"); // last episode 52 visible with marker
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 52");
    setup.mockInput.pressKey("g"); // back to ep1
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 1");
    setup.mockInput.pressKey("\x1b[6~"); // PgDn: +perRow*visibleChipRows (2*1) -> ep3
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 3");
    setup.mockInput.pressKey("\x1b[5~"); // PgUp -> ep1
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 1");
  } finally {
    setup.renderer.destroy();
  }
});

test("downloading chip shows live percentage in its status line", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const live = new Map([[9, { id: 9, pct: 42, bytesDone: 420, bytesTotal: 1000, speed: null, eta: null }]]);
  const dlRows = [{
    id: 9, titleId, playableId: eps[0]!.id, path: null, status: "downloading" as const,
    bytesDone: 420, bytesTotal: 1000, pid: 4242, error: null,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    titleName: "The Great Ruler [Da Zhuzai]", epLabel: "51",
  }];
  const downloads = {
    subscribe: (cb: (rows: typeof dlRows, live: Map<number, never>) => void) => { cb(dlRows, live as never); return () => {}; },
    enqueue: async () => 9,
    enqueueMany: async (_t: number, ids: number[]) => ids,
  } as unknown as import("../src/services/downloads").DownloadService;
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} downloads={downloads} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("downloading 42%");
  } finally {
    setup.renderer.destroy();
  }
});

test("space selects chip (stats line), D enqueues selection", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const enqueued: number[][] = [];
  const downloads = {
    subscribe: (cb: (rows: never[], live: Map<number, never>) => void) => { cb([], new Map<number, never>()); return () => {}; },
    enqueueMany: async (_t: number, ids: number[]) => { enqueued.push(ids); return ids; },
  } as unknown as import("../src/services/downloads").DownloadService;
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} downloads={downloads} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("1 selected");
    setup.mockInput.pressKey("D");
    await setup.renderOnce();
    expect(enqueued).toEqual([[eps[0]!.id]]);
  } finally {
    setup.renderer.destroy();
  }
});

test("long episode labels truncate inside their chip (no wrap) at preview widths", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-chipwrap-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Wrap Test Show",
    externalId: "https://x/wrap-show/",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  const eps = Array.from({ length: 12 }, (_, i) => ({
    externalRef: `https://x/wep-${i + 1}/`,
    label: i === 4 ? "Zebra Long Episode Title Here" : String(i + 1),
    number: i + 1,
  }));
  playables.replaceForTitle(title.id, "lucifer-donghua", eps, nowIso);
  const dead: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => { throw new Error("unused (fresh cache)"); },
    playables: async () => { throw new Error("unused (fresh cache)"); },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  const setup = await testRender(<DetailsScreen service={service} titleId={title.id} />, { width: 176, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const zebraLines = setup.captureCharFrame().split("\n").filter((l) => l.includes("Zebra"));
    expect(zebraLines).toHaveLength(1); // truncated on one line, never wrapped onto the next
    expect(zebraLines[0]).toContain("…");
  } finally {
    setup.renderer.destroy();
  }
});

test("paused download chip shows paused, not downloading %, even with live progress", async () => {
  const { service, titleId, db, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const dlRepo = new DownloadRepo(db);
  const row = dlRepo.enqueue(titleId, eps[0]!.id);
  dlRepo.update(row.id, { status: "paused" });
  const live = new Map([[row.id, { id: row.id, pct: 42, bytesDone: 420, bytesTotal: 1000, speed: null, eta: null }]]);
  const dlRows = [{
    id: row.id, titleId, playableId: eps[0]!.id, path: null, status: "paused" as const,
    bytesDone: 420, bytesTotal: 1000, pid: 4242, error: null,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    titleName: "The Great Ruler [Da Zhuzai]", epLabel: "51",
  }];
  const downloads = {
    subscribe: (cb: (rows: typeof dlRows, live: Map<number, never>) => void) => { cb(dlRows, live as never); return () => {}; },
    enqueue: async () => row.id,
    enqueueMany: async (_t: number, ids: number[]) => ids,
  } as unknown as import("../src/services/downloads").DownloadService;
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} downloads={downloads} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("paused");
    expect(frame).not.toContain("downloading 42%");
  } finally {
    setup.renderer.destroy();
  }
});

test("live downloading percentage is clamped to 100", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const live = new Map([[9, { id: 9, pct: 137, bytesDone: 1370, bytesTotal: 1000, speed: null, eta: null }]]);
  const dlRows = [{
    id: 9, titleId, playableId: eps[0]!.id, path: null, status: "downloading" as const,
    bytesDone: 1370, bytesTotal: 1000, pid: 4242, error: null,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    titleName: "The Great Ruler [Da Zhuzai]", epLabel: "51",
  }];
  const downloads = {
    subscribe: (cb: (rows: typeof dlRows, live: Map<number, never>) => void) => { cb(dlRows, live as never); return () => {}; },
    enqueue: async () => 9,
    enqueueMany: async (_t: number, ids: number[]) => ids,
  } as unknown as import("../src/services/downloads").DownloadService;
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} downloads={downloads} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("downloading 100%");
    expect(frame).not.toContain("137%");
  } finally {
    setup.renderer.destroy();
  }
});

test("chip labels: fractional, numberless, and hyphenated episodes render cleanly", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-labels-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Label Test Show",
    externalId: "https://x/label-show/",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/lep-1/", label: "51.5 Battle Song", number: 51.5 },
    { externalRef: "https://x/lep-2/", label: "Special" },
    { externalRef: "https://x/lep-3/", label: "12 - Real Title", number: 12 },
  ], nowIso);
  const dead: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => { throw new Error("unused (fresh cache)"); },
    playables: async () => { throw new Error("unused (fresh cache)"); },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  const setup = await testRender(<DetailsScreen service={service} titleId={title.id} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("51.5 Battle Song"); // not "51.5 5 Battle Song"
    expect(frame).not.toContain("51.5 5");
    const specialLine = frame.split("\n").find((l) => l.includes("Special")) ?? "";
    expect(specialLine).not.toContain("…"); // not "Speci… Special"
    expect(frame).toContain("12 Real Title");
  } finally {
    setup.renderer.destroy();
  }
});

test("focus and selection survive the episode list shrinking (refresh)", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-shrink-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Shrink Test Show",
    externalId: "https://x/shrink-show/",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  playables.replaceForTitle(
    title.id,
    "lucifer-donghua",
    Array.from({ length: 5 }, (_, i) => ({ externalRef: `https://x/sep-${i + 1}/`, label: String(i + 1), number: i + 1 })),
    nowIso,
  );
  const dead: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => { throw new Error("unused (fresh cache)"); },
    playables: async () => { throw new Error("unused (fresh cache)"); },
  };
  const realService = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  let view = await realService.getDetails(title.id);
  const stub = {
    getDetails: async () => view,
    refresh: async () => {},
    lastError: () => null,
  } as unknown as DetailsService;
  let emitDl: ((rows: never[], live: Map<number, never>) => void) | undefined;
  const downloads = {
    subscribe: (cb: (rows: never[], live: Map<number, never>) => void) => { emitDl = cb; return () => {}; },
    enqueue: async () => 1,
    enqueueMany: async (_t: number, ids: number[]) => ids,
  } as unknown as import("../src/services/downloads").DownloadService;
  const setup = await testRender(
    <DetailsScreen service={stub} titleId={title.id} downloads={downloads} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey("G"); // focus ep5
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▶ 5");
    setup.mockInput.pressKey(" "); // select ep5
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("1 selected");
    // List shrinks to 2 episodes (e.g. after refresh): focus must clamp to ep2,
    // and the stale selection must not linger in the stats line.
    view = { ...view, playables: view.playables.slice(0, 2) };
    emitDl!([], new Map<number, never>());
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("▶ 2");
    expect(frame).not.toContain("1 selected");
  } finally {
    setup.renderer.destroy();
  }
});

test("chip status line shows watched/downloaded and queued states", async () => {
  const { service, titleId, db, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  new WatchedRepo(db).mark(titleId, eps[0]!.id);
  const dlRepo = new DownloadRepo(db);
  const done = dlRepo.enqueue(titleId, eps[0]!.id);
  dlRepo.update(done.id, { status: "done" });
  dlRepo.enqueue(titleId, eps[1]!.id); // queued
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("watched · downloaded");
    expect(frame).toContain("not watched · queued");
    expect(frame).toContain("1 watched");
    expect(frame).toContain("1 downloaded");
  } finally {
    setup.renderer.destroy();
  }
});

test("pressing d enqueues the focused episode", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const enqueued: number[] = [];
  const downloads = {
    subscribe: (cb: (rows: never[], live: Map<number, never>) => void) => { cb([], new Map<number, never>()); return () => {}; },
    enqueue: async (_t: number, pid: number) => { enqueued.push(pid); return 7; },
    enqueueMany: async (_t: number, ids: number[]) => ids,
  } as unknown as import("../src/services/downloads").DownloadService;
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} downloads={downloads} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey("d");
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(enqueued).toEqual([eps[0]!.id]);
    expect(setup.captureCharFrame()).toContain("Queued EP51");
  } finally {
    setup.renderer.destroy();
  }
});

test("left/right arrows move chip focus", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const markerLine = () => setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";
    expect(markerLine()).toContain("▶ 51");
    setup.mockInput.pressArrow("right");
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 52");
    setup.mockInput.pressArrow("left");
    await setup.renderOnce();
    expect(markerLine()).toContain("▶ 51");
  } finally {
    setup.renderer.destroy();
  }
});

test("poster-present details at 80x24: G still reaches the last chip", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-poster-g-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Poster G Show",
    externalId: "https://x/poster-g-show/",
    poster: "https://x/poster.jpg",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  playables.replaceForTitle(
    title.id,
    "lucifer-donghua",
    Array.from({ length: 52 }, (_, i) => ({ externalRef: `https://x/gep-${i + 1}/`, label: String(i + 1), number: i + 1 })),
    nowIso,
  );
  const dead: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => { throw new Error("unused (fresh cache)"); },
    playables: async () => { throw new Error("unused (fresh cache)"); },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  const images = { ensure: async () => null } as unknown as import("../src/services/images").ImageService;
  const setup = await testRender(
    <DetailsScreen service={service} titleId={title.id} images={images} protocol="blocks" />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey("G");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Poster G Show");
    expect(frame).toContain("▶ 52");
  } finally {
    setup.renderer.destroy();
  }
});

test("mouse: click focuses chip, click again plays, wheel moves focus", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const played: number[] = [];
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} onPlay={(id) => played.push(id)} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    // Second chip (ep52) title line: x within cols 37-70, y=16 (panel 0-13, spacer 14, chip top 15).
    await setup.mockMouse.click(50, 16);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▶ 52");
    await setup.mockMouse.click(50, 16); // already focused -> play
    await setup.renderOnce();
    expect(played).toEqual([eps[1]!.id]);
    await setup.mockMouse.scroll(10, 16, "up"); // wheel up -> ep51
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▶ 51");
  } finally {
    setup.renderer.destroy();
  }
});

test("w toggles the focused episode watched state", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey("w");
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("Marked EP51 watched");
    expect(frame).toContain("2 episodes · 1 watched · 0 downloaded");
    setup.mockInput.pressKey("w");
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Unmarked EP51");
    expect(frame).toContain("2 episodes · 0 watched · 0 downloaded");
  } finally {
    setup.renderer.destroy();
  }
});

test("w toggles the whole selected set", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    await setup.renderOnce();
    setup.mockInput.pressArrow("right");
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    await setup.renderOnce();
    setup.mockInput.pressKey("w");
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Marked 2 episodes watched");
    expect(frame).toContain("2 episodes · 2 watched · 0 downloaded");
  } finally {
    setup.renderer.destroy();
  }
});

test("a queues the focused episode", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const seen: [number, number[]][] = [];
  const setup = await testRender(
    <DetailsScreen
      service={service}
      titleId={titleId}
      onQueueEpisodes={(t, ids) => {
        seen.push([t, ids]);
        return ids.length;
      }}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey("a");
    await setup.renderOnce();
    expect(seen).toEqual([[titleId, [eps[0]!.id]]]);
    expect(setup.captureCharFrame()).toContain("Queued 1 episode(s)");
  } finally {
    setup.renderer.destroy();
  }
});

test("a queues the whole selection", async () => {
  const { service, titleId, playables } = seededService();
  const eps = playables.listForTitle(titleId);
  const seen: [number, number[]][] = [];
  const setup = await testRender(
    <DetailsScreen
      service={service}
      titleId={titleId}
      onQueueEpisodes={(t, ids) => {
        seen.push([t, ids]);
        return ids.length;
      }}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    await setup.renderOnce();
    setup.mockInput.pressArrow("right");
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    await setup.renderOnce();
    setup.mockInput.pressKey("a");
    await setup.renderOnce();
    expect(seen).toEqual([[titleId, eps.map((e) => e.id)]]);
    expect(setup.captureCharFrame()).toContain("Queued 2 episode(s)");
  } finally {
    setup.renderer.destroy();
  }
});

test("a with everything already queued toasts Already in queue", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(
    <DetailsScreen service={service} titleId={titleId} onQueueEpisodes={() => 0} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressKey("a");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Already in queue");
  } finally {
    setup.renderer.destroy();
  }
});
