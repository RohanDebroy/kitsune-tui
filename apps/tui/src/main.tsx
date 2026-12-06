/** Composition root — the ONLY module that imports a concrete provider (spec §3.2). */

import type { Database } from "bun:sqlite";
import type { CliRenderer } from "@opentui/core";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Aggregator, FetchFetcher, Registry } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import { DEFAULT_DB_PATH, openDb, runMigrations, SettingsRepo, TitleRepo } from "@tui-stream/storage";
import { SearchService } from "./services/search";
import { App } from "./ui/App";

export async function runTui(): Promise<void> {
  let db: Database | undefined;
  let renderer: CliRenderer | undefined;
  try {
    db = openDb(process.env.TUI_STREAM_DB ?? DEFAULT_DB_PATH);
    runMigrations(db);

    const fetcher = new FetchFetcher(); // ResilientFetcher wiring arrives in Task 7
    const luciferProvider = createLuciferProvider(fetcher);
    const registry = new Registry([{ provider: luciferProvider, priority: 10, enabled: true }]);
    const aggregator = new Aggregator(registry);
    const settings = new SettingsRepo(db);
    const search = new SearchService({ aggregator, titles: new TitleRepo(db), providerId: luciferProvider.id });

    renderer = await createCliRenderer();
    const root = createRoot(renderer);
    root.render(<App services={{ search, settings, queueCount: 0 }} onQuit={() => renderer?.destroy()} />);
    await renderer.closed;
  } catch (cause) {
    // Startup failures (unopenable DB, unsupported schema, no TTY) get one clean line, not a stack trace.
    renderer?.destroy();
    console.error(`tui-stream: ${cause instanceof Error ? cause.message : String(cause)}`);
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}

if (import.meta.main) {
  await runTui();
}
