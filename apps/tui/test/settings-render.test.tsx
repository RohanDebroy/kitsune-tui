import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { FeedCacheRepo, openDb, runMigrations, SettingsRepo, ShelfLayoutRepo } from "@tui-stream/storage";
import { SettingsScreen, cycleCacheLimitMb } from "../src/ui/screens";

function seeded(opts?: { downloadDir?: string; cacheLimitMb?: number }) {
  const base = mkdtempSync(join(tmpdir(), "tui-stream-settings-ui-"));
  const db = openDb(join(base, "app.db"));
  runMigrations(db);
  const settings = new SettingsRepo(db);
  if (opts?.downloadDir) settings.set({ downloadDir: opts.downloadDir });
  if (opts?.cacheLimitMb) settings.set({ cacheLimitMb: opts.cacheLimitMb });
  const shelves = new ShelfLayoutRepo(db);
  const feedCache = new FeedCacheRepo(db);
  const images = {
    cacheSizeBytes: () => 212_000_000,
    clearCache: () => {},
  } as unknown as import("../src/services/images").ImageService;
  return { base, settings, shelves, feedCache, images };
}

const screen = (s: ReturnType<typeof seeded>) => (
  <SettingsScreen settings={s.settings} shelves={s.shelves} images={s.images} feedCache={s.feedCache} />
);

test("settings sections render in order with cache limit and download directory", async () => {
  const s = seeded({ downloadDir: join(mkdtempSync(join(tmpdir(), "tui-stream-settings-dl-")), "anime") });
  const setup = await testRender(screen(s), { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const order = ["PLAYBACK", "IMAGES", "DOWNLOADS", "HOME SHELVES", "MAINTENANCE"].map((h) => frame.indexOf(h));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(frame).toContain("Cache limit");
    expect(frame).toContain("500 MB");
    expect(frame).toContain("Download directory");
  } finally {
    setup.renderer.destroy();
  }
});

test("cache limit cycles presets and persists", async () => {
  const s = seeded();
  const setup = await testRender(screen(s), { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    // Actionable order: autoplay, watched, prefetch, image mode, clear cache, download dir, cache limit.
    for (let i = 0; i < 6; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("right");
    await setup.renderOnce();
    expect(s.settings.get().cacheLimitMb).toBe(1000);
    expect(setup.captureCharFrame()).toContain("1000 MB");
  } finally {
    setup.renderer.destroy();
  }
});

test("cache limit snaps off-preset values to nearest then steps", async () => {
  expect(cycleCacheLimitMb(750, 1)).toBe(1000);
  expect(cycleCacheLimitMb(750, -1)).toBe(250);
  expect(cycleCacheLimitMb(500, 1)).toBe(1000);
  expect(cycleCacheLimitMb(2000, 1)).toBe(100);
  expect(cycleCacheLimitMb(100, -1)).toBe(2000);
  const s = seeded({ cacheLimitMb: 750 });
  const setup = await testRender(screen(s), { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    for (let i = 0; i < 6; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("right");
    await setup.renderOnce();
    expect(s.settings.get().cacheLimitMb).toBe(1000);
  } finally {
    setup.renderer.destroy();
  }
});

test("long download directory truncates to one line", async () => {
  const longDir = join(mkdtempSync(join(tmpdir(), "tui-stream-settings-long-")), "a-very-long-directory-name-for-downloads-2026", "nested");
  const s = seeded({ downloadDir: longDir });
  const setup = await testRender(screen(s), { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const ellipsisLines = frame.split("\n").filter((l) => l.includes("…"));
    expect(ellipsisLines).toHaveLength(1);
    expect(ellipsisLines[0]).toContain("nested");
    expect(frame.split("\n").some((l) => l.includes("Cache limit"))).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

test("settings window at 80x24: navigating to the last row scrolls MAINTENANCE into view", async () => {
  const s = seeded();
  const shelfCount = s.shelves.getLayout().length;
  const setup = await testRender(screen(s), { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("PLAYBACK");
    // 6 pre-shelf actionable rows + shelves + clear-feed-cache last.
    const downs = 6 + shelfCount;
    for (let i = 0; i < downs; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("MAINTENANCE");
    expect(frame).toContain("Clear feed cache");
  } finally {
    setup.renderer.destroy();
  }
});

type RenderSetup = Awaited<ReturnType<typeof testRender>>;

async function focusDownloadDir(setup: RenderSetup) {
  // Actionable order: autoplay, watched, prefetch, image mode, clear cache, download dir.
  for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
  await setup.renderOnce();
}

test("e opens the overlay prefilled; typing and enter saves the new directory", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(screen(s), { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressKey("e");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("folder is created if missing");
    setup.mockInput.typeText("/picked");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(s.settings.get().downloadDir).toBe(`${start}/picked`);
    expect(existsSync(`${start}/picked`)).toBe(true);
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("folder is created if missing");
    expect(frame).toContain("Download directory:");
    expect(frame).toContain("/anime/picked"); // status line wraps at 100 cols
  } finally {
    setup.renderer.destroy();
  }
});

test("esc cancels overlay editing without saving", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(screen(s), { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressKey("e");
    await setup.renderOnce();
    setup.mockInput.typeText("junk");
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80)); // lone ESC parses after a short delay
    await setup.renderOnce();
    expect(s.settings.get().downloadDir).toBe(start);
    expect(setup.captureCharFrame()).not.toContain("folder is created if missing");
  } finally {
    setup.renderer.destroy();
  }
});

test("empty path shows an error and saves nothing", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(screen(s), { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressKey("e");
    await setup.renderOnce();
    for (let i = 0; i < start.length; i++) setup.mockInput.pressBackspace();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Path is empty.");
    expect(s.settings.get().downloadDir).toBe(start);
  } finally {
    setup.renderer.destroy();
  }
});

test("relative path is rejected with an absolute-path error", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(screen(s), { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressKey("e");
    await setup.renderOnce();
    for (let i = 0; i < start.length; i++) setup.mockInput.pressBackspace();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    setup.mockInput.typeText("relative/path");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("absolute");
    expect(s.settings.get().downloadDir).toBe(start);
  } finally {
    setup.renderer.destroy();
  }
});

test("picker success saves without opening the overlay", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const picked = join(s.base, "from-picker");
  const setup = await testRender(
    <SettingsScreen
      settings={s.settings}
      shelves={s.shelves}
      images={s.images}
      feedCache={s.feedCache}
      pickDirectory={async () => picked}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(s.settings.get().downloadDir).toBe(picked);
    expect(setup.captureCharFrame()).not.toContain("folder is created if missing");
  } finally {
    setup.renderer.destroy();
  }
});

test("picker cancel (null) saves nothing and opens no overlay", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(
    <SettingsScreen
      settings={s.settings}
      shelves={s.shelves}
      images={s.images}
      feedCache={s.feedCache}
      pickDirectory={async () => null}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(s.settings.get().downloadDir).toBe(start);
    expect(setup.captureCharFrame()).not.toContain("folder is created if missing");
  } finally {
    setup.renderer.destroy();
  }
});

test("picker failure falls back to the text overlay", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(
    <SettingsScreen
      settings={s.settings}
      shelves={s.shelves}
      images={s.images}
      feedCache={s.feedCache}
      pickDirectory={async () => {
        throw new Error("spawn osascript ENOENT");
      }}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("folder is created if missing");
    expect(s.settings.get().downloadDir).toBe(start);
  } finally {
    setup.renderer.destroy();
  }
});

test("left/right on the download directory row do nothing", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(screen(s), { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressArrow("right");
    setup.mockInput.pressArrow("left");
    await setup.renderOnce();
    expect(s.settings.get().downloadDir).toBe(start);
    expect(setup.captureCharFrame()).not.toContain("folder is created if missing");
  } finally {
    setup.renderer.destroy();
  }
});

test("settings column is capped at wide terminals (no far-edge value void)", async () => {
  const s = seeded();
  const setup = await testRender(screen(s), { width: 176, height: 50 });
  try {
    await setup.renderOnce();
    const line = setup.captureCharFrame().split("\n").find((l) => l.includes("Autoplay next")) ?? "";
    expect(line).toContain("on");
    expect(line.trimEnd().length).toBeLessThan(90);
  } finally {
    setup.renderer.destroy();
  }
});

test("blank line separates each group label from the previous group", async () => {
  const s = seeded();
  const setup = await testRender(screen(s), { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    const frameLines = setup.captureCharFrame().split("\n");
    for (const header of ["IMAGES", "DOWNLOADS", "HOME SHELVES", "MAINTENANCE"]) {
      const idx = frameLines.findIndex((l) => l.includes(header));
      expect(idx).toBeGreaterThan(0);
      expect(frameLines[idx - 1]!.trim()).toBe("");
    }
  } finally {
    setup.renderer.destroy();
  }
});

test("blank line below each group label before its rows", async () => {
  const s = seeded();
  const setup = await testRender(screen(s), { width: 80, height: 60 });
  try {
    await setup.renderOnce();
    const frameLines = setup.captureCharFrame().split("\n");
    for (const header of ["PLAYBACK", "IMAGES", "DOWNLOADS", "HOME SHELVES", "MAINTENANCE"]) {
      const idx = frameLines.findIndex((l) => l.includes(header));
      expect(idx).toBeGreaterThan(0);
      expect(frameLines[idx + 1]!.trim()).toBe("");
    }
  } finally {
    setup.renderer.destroy();
  }
});

test("keys are ignored while the native picker is open", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(
    <SettingsScreen
      settings={s.settings}
      shelves={s.shelves}
      images={s.images}
      feedCache={s.feedCache}
      pickDirectory={() => new Promise<null>(() => {})}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 30));
    setup.mockInput.pressArrow("down"); // must not move focus behind the dialog
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▶ Download directory");
  } finally {
    setup.renderer.destroy();
  }
});

test("keys in the same tick as e are gated by the editor", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  const setup = await testRender(screen(s), { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressKey("e");
    setup.mockInput.pressArrow("down"); // same tick: must not move focus behind the editor
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("folder is created if missing");
    expect(frame).toContain("▶ Download directory");
  } finally {
    setup.renderer.destroy();
  }
});

test("double-enter in the same tick launches the picker once", async () => {
  const s = seeded();
  const start = join(s.base, "anime");
  s.settings.set({ downloadDir: start });
  let calls = 0;
  const setup = await testRender(
    <SettingsScreen
      settings={s.settings}
      shelves={s.shelves}
      images={s.images}
      feedCache={s.feedCache}
      pickDirectory={() => {
        calls++;
        return new Promise<null>(() => {});
      }}
    />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    await focusDownloadDir(setup);
    setup.mockInput.pressEnter();
    setup.mockInput.pressEnter(); // same tick: second enter must hit the picker gate
    await new Promise((r) => setTimeout(r, 30));
    await setup.renderOnce();
    expect(calls).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});

test("prefetch-next row shows 90% default and cycles with persistence", async () => {
  const s = seeded();
  const setup = await testRender(screen(s), { width: 80, height: 40 });
  try {
    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("Prefetch next at");
    expect(frame).toContain("90%");
    // Actionable order: autoplay, watched, prefetch, image mode, ...
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("right");
    await setup.renderOnce();
    expect(s.settings.get().prefetchAtPct).toBe(95);
    frame = setup.captureCharFrame();
    expect(frame).toContain("95%");
    setup.mockInput.pressArrow("left");
    await setup.renderOnce();
    expect(s.settings.get().prefetchAtPct).toBe(90);
  } finally {
    setup.renderer.destroy();
  }
});
