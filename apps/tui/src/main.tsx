/** Composition root — the ONLY module that imports a concrete provider (spec §3.2). */

import type { Database } from "bun:sqlite";
import type { CliRenderer } from "@opentui/core";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Aggregator, BrowserFetcher, FetchFetcher, Registry, ResilientFetcher } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import {
  DEFAULT_DB_PATH,
  openDb,
  PlayableRepo,
  ProviderRefRepo,
  ProviderStateRepo,
  runMigrations,
  SettingsRepo,
  TitleRepo,
} from "@tui-stream/storage";
import { SearchService } from "./services/search";
import { DetailsService } from "./services/details";
import { App } from "./ui/App";

export async function runTui(): Promise<void> {
  let db: Database | undefined;
  let renderer: CliRenderer | undefined;
  try {
    db = openDb(process.env.TUI_STREAM_DB ?? DEFAULT_DB_PATH);
    runMigrations(db);

    const fetcher = new ResilientFetcher(new FetchFetcher(), new BrowserFetcher(), {
      forceBrowser: process.env.TUI_STREAM_FETCHER === "browser",
    });
    const luciferProvider = createLuciferProvider(fetcher);
    const registry = new Registry([{ provider: luciferProvider, priority: 10, enabled: true }]);

    const providerStates = new ProviderStateRepo(db);
    const aggregator = new Aggregator(registry, {
      circuit: {
        load: (id) => {
          const row = providerStates.get(id);
          if (!row) return undefined;
          return {
            failures: row.failureCount,
            cooldownUntil: row.cooldownUntil ? Date.parse(row.cooldownUntil) : null,
          };
        },
        save: (id, state) => {
          providerStates.upsert(id, {
            failureCount: state.failures,
            cooldownUntil: state.cooldownUntil ? new Date(state.cooldownUntil).toISOString() : null,
          });
        },
      },
    });

    const titles = new TitleRepo(db);
    const settings = new SettingsRepo(db);
    const search = new SearchService({ aggregator, titles, providerId: luciferProvider.id });
    const details = new DetailsService({
      aggregator,
      titles,
      refs: new ProviderRefRepo(db),
      playables: new PlayableRepo(db),
    });

    renderer = await createCliRenderer();
    const root = createRoot(renderer);
    root.render(
      <App services={{ search, settings, details, queueCount: 0 }} onQuit={() => renderer?.destroy()} />,
    );
    await renderer.closed;
    await fetcher.close().catch(() => {});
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
