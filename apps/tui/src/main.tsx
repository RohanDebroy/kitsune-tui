/** Composition root — the ONLY module that imports a concrete provider (spec §3.2). */

import type { Database } from "bun:sqlite";
import type { CliRenderer } from "@opentui/core";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Aggregator, BrowserFetcher, FetchFetcher, Registry, ResilientFetcher } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import {
  DEFAULT_DB_PATH,
  FeedCacheRepo,
  openDb,
  PlayableRepo,
  ProgressRepo,
  ProviderRefRepo,
  ProviderStateRepo,
  runMigrations,
  SettingsRepo,
  ShelfLayoutRepo,
  TitleRepo,
  WatchedRepo,
  WatchlistRepo,
} from "@tui-stream/storage";
import { SearchService } from "./services/search";
import { DetailsService } from "./services/details";
import { FeedService } from "./services/feed";
import { HomeService } from "./services/home";
import { PlaybackService } from "./services/playback";
import { ImageService } from "./services/images";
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
    const refs = new ProviderRefRepo(db);
    const playables = new PlayableRepo(db);
    const progress = new ProgressRepo(db);
    const watched = new WatchedRepo(db);
    const watchlist = new WatchlistRepo(db);
    const shelves = new ShelfLayoutRepo(db);
    const search = new SearchService({ aggregator, titles, providerId: luciferProvider.id });
    const details = new DetailsService({ aggregator, titles, refs, playables });
    const playback = new PlaybackService({ aggregator, titles, refs, playables, progress, watched, settings });
    const feed = new FeedService({
      aggregator,
      titles,
      feedCache: new FeedCacheRepo(db),
      providerId: luciferProvider.id,
    });
    const home = new HomeService({ titles, playables, progress, watched, watchlist, shelves, feed });
    const database = db;
    const images = new ImageService({ maxBytes: () => new SettingsRepo(database).get().cacheLimitMb * 1_000_000 });

    renderer = await createCliRenderer();
    const root = createRoot(renderer);
    root.render(
      <App
        services={{ search, settings, shelves, details, playback, images, home, queueCount: 0 }}
        onQuit={() => {
          void playback
            .stop()
            .catch(() => {})
            .finally(() => renderer?.destroy());
        }}
      />,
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
