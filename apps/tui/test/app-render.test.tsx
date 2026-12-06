import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import { openDb, runMigrations, SettingsRepo, TitleRepo } from "@tui-stream/storage";
import { App, type AppServices } from "../src/ui/App";
import { SearchService } from "../src/services/search";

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
  const search = new SearchService({
    aggregator: new Aggregator(new Registry([{ provider: createLuciferProvider(deadFetcher), priority: 10, enabled: true }])),
    titles: new TitleRepo(db),
    providerId: "lucifer-donghua",
  });
  return { search, settings, queueCount: 0 };
}

test("shell shows header tabs and home empty state at 80x24", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("ANIME-TUI");
    expect(frame).toContain("Home");
    expect(frame).toContain("Search");
    expect(frame).toContain("Queue");
    expect(frame).toContain("Settings");
    expect(frame).toMatch(/Continue Watching/);
  } finally {
    setup.renderer.destroy();
  }
});

test("shell renders without crashing at 40x10", async () => {
  const setup = await testRender(<App services={makeServices()} onQuit={() => {}} />, { width: 40, height: 10 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame.length).toBeGreaterThan(0);
    // Header text truncates at 40 cols (cosmetic); the requirement is: renders, no throw, body+footer present.
    expect(frame).toContain("Continue Watching");
    expect(frame).toContain("1-4 tabs");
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
  } finally {
    setup.renderer.destroy();
  }
});
