import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import { openDb, runMigrations, DownloadRepo, PlayableRepo, ProviderRefRepo, TitleRepo, WatchedRepo } from "@tui-stream/storage";
import { DetailsService } from "../src/services/details";
import { DetailsScreen } from "../src/ui/screens";

function seededService(provider?: Provider): { service: DetailsService; titleId: number } {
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
  });
  return { service, titleId: title.id };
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

test("52-episode list windows at 80x24: first window shows ep1+meta, G jumps to last window, g back to top", async () => {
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
    details: async () => {
      throw new Error("unused (fresh cache)");
    },
    playables: async () => {
      throw new Error("unused (fresh cache)");
    },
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
    let frame = setup.captureCharFrame();
    expect(frame).toContain("The Great Ruler [Da Zhuzai]");
    expect(frame).toContain("52 episodes");
    expect(frame).toContain("▶ ▯ 1 ○");
    expect(frame).toContain("more below");

    setup.mockInput.pressKey("G");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("52 ○");
    expect(frame).toContain("more above");

    setup.mockInput.pressKey("g");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("▶ ▯ 1 ○");
  } finally {
    setup.renderer.destroy();
  }
});

test("80x22 (App content height at 24-row terminal) with poster+banner: banner collapses, last episode reachable via G (no clipping)", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-details-poster-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Poster Show",
    poster: "https://img.example/poster.webp",
    externalId: "https://x/poster-show",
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
    details: async () => {
      throw new Error("unused (fresh cache)");
    },
    playables: async () => {
      throw new Error("unused (fresh cache)");
    },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  const webp = Uint8Array.from(atob("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"), (c) => c.charCodeAt(0));
  const images = { ensure: async () => webp } as unknown as import("../src/services/images").ImageService;

  const setup = await testRender(
    <DetailsScreen service={service} titleId={title.id} images={images} protocol="auto" showBanner={true} />,
    { width: 80, height: 22 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("52 episodes");
    expect(frame).toContain("▶ ▯ 1 ○");

    setup.mockInput.pressKey("G");
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("52 ○"); // last episode physically visible, not clipped
  } finally {
    setup.renderer.destroy();
  }
});

test("status icons (watched/done/queued) + space select + d/D enqueue via downloads service", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-details-dl-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const watchedRepo = new WatchedRepo(db);
  const downloadsRepo = new DownloadRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Icon Show",
    externalId: "https://x/icon-show",
  });
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
    { externalRef: "https://x/ep-3/", label: "3", number: 3 },
  ]);
  const eps = playables.listForTitle(title.id);
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  watchedRepo.mark(title.id, eps[0]!.id); // ep1 watched ✓
  const doneRow = downloadsRepo.enqueue(title.id, eps[1]!.id);
  downloadsRepo.update(doneRow.id, { status: "done", path: "/dl/Icon Show EP2.mp4" }); // ep2 ⇣
  downloadsRepo.enqueue(title.id, eps[2]!.id); // ep3 queued ↓

  const dead: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => {
      throw new Error("unused (fresh cache)");
    },
    playables: async () => {
      throw new Error("unused (fresh cache)");
    },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: dead, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
    watched: watchedRepo,
    downloads: downloadsRepo,
  });

  const enqueued: number[][] = [];
  const stubDownloads = {
    subscribe: () => () => {},
    enqueue: async (_t: number, p: number) => {
      enqueued.push([p]);
      return 1;
    },
    enqueueMany: async (_t: number, ids: number[]) => {
      enqueued.push(ids);
      return ids;
    },
  } as unknown as import("../src/services/downloads").DownloadService;

  const setup = await testRender(
    <DetailsScreen service={service} titleId={title.id} downloads={stubDownloads} />,
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("✓"); // ep1 watched
    expect(frame).toContain("⇣"); // ep2 downloaded
    expect(frame).toContain("↓"); // ep3 queued

    setup.mockInput.pressKey(" "); // select ep1 (cursor 0)
    await setup.renderOnce();
    setup.mockInput.pressKey("D"); // enqueue selection
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(enqueued).toEqual([[eps[0]!.id]]);

    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // cursor on ep3
    await setup.renderOnce();
    setup.mockInput.pressKey("d"); // enqueue focused
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(enqueued).toEqual([[eps[0]!.id], [eps[2]!.id]]);
    frame = setup.captureCharFrame();
    expect(frame).toContain("Queued EP3");
  } finally {
    setup.renderer.destroy();
  }
});
