/** Composition root — the ONLY module that imports a concrete provider (spec §3.2). */

import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Aggregator, FetchFetcher, Registry } from "@tui-stream/core";
import { luciferProvider } from "@tui-stream/provider-lucifer";
import { DEFAULT_DB_PATH, openDb, runMigrations, SettingsRepo, TitleRepo } from "@tui-stream/storage";
import { SearchService } from "./services/search";
import { App } from "./ui/App";

export async function runTui(): Promise<void> {
  const dbPath = process.env.TUI_STREAM_DB ?? DEFAULT_DB_PATH;
  const db = openDb(dbPath);
  runMigrations(db);

  const fetcher = new FetchFetcher(); // used by providers from Phase 2; wired now for the shell
  void fetcher;
  const registry = new Registry([{ provider: luciferProvider, priority: 10, enabled: true }]);
  const aggregator = new Aggregator(registry);
  const settings = new SettingsRepo(db);
  const search = new SearchService({ aggregator, titles: new TitleRepo(db), providerId: luciferProvider.id });

  const renderer = await createCliRenderer();
  const root = createRoot(renderer);
  root.render(<App services={{ search, settings, queueCount: 0 }} onQuit={() => renderer.destroy()} />);
  await renderer.closed;
  db.close();
}

if (import.meta.main) {
  await runTui();
}
