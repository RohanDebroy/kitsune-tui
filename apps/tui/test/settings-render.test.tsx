import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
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
    // Actionable order: autoplay, watched, image mode, clear cache, download dir, cache limit.
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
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
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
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
