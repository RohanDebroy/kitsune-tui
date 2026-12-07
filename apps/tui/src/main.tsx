/** Composition root — the ONLY module that imports a concrete provider (spec §3.2). */

import type { Database } from "bun:sqlite";
import type { CliRenderer } from "@opentui/core";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { Aggregator, BrowserFetcher, FetchFetcher, Registry, ResilientFetcher, type Fetcher } from "@tui-stream/core";
import { createLuciferProvider } from "@tui-stream/provider-lucifer";
import {
  acquireDbLock,
  DEFAULT_DB_PATH,
  type DbLockHandle,
  DownloadRepo,
  FeedCacheRepo,
  openDb,
  PlayableRepo,
  ProgressRepo,
  PlayQueueRepo,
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
import { createDirectoryPicker, type DirectoryPicker } from "./services/picker";
import { FeedService } from "./services/feed";
import { HomeService } from "./services/home";
import { PlaybackService } from "./services/playback";
import { DownloadService } from "./services/downloads";
import { ToastService } from "./services/toasts";
import { ImageService } from "./services/images";
import { App } from "./ui/App";

export interface BuiltServices {
  fetcher: Fetcher;
  search: SearchService;
  settings: SettingsRepo;
  shelves: ShelfLayoutRepo;
  details: DetailsService;
  playback: PlaybackService;
  downloads: DownloadService;
  feed: FeedService;
  home: HomeService;
  images: ImageService;
  toasts: ToastService;
  providerStates: ProviderStateRepo;
  providers: { id: string; label: string }[];
  feedCache: FeedCacheRepo;
  pickDirectory: DirectoryPicker | undefined;
}

/** Wire the whole service graph over an open DB. Extracted so composition is testable (regression pin for unwired deps). */
export function buildServices(db: Database, fetcher: Fetcher = new ResilientFetcher(new FetchFetcher(), new BrowserFetcher(), {
  forceBrowser: process.env.TUI_STREAM_FETCHER === "browser",
})): BuiltServices {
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
  const downloadRepo = new DownloadRepo(db);
  const search = new SearchService({ aggregator, titles, providerId: luciferProvider.id });
  const downloads = new DownloadService({
    aggregator,
    titles,
    refs,
    playables,
    downloads: downloadRepo,
    settings,
  });
  const details = new DetailsService({ aggregator, titles, refs, playables, watched, progress, downloads: downloadRepo });
  const playback = new PlaybackService({
    aggregator,
    titles,
    refs,
    playables,
    progress,
    watched,
    playQueue: new PlayQueueRepo(db),
    settings,
    localFileFor: (playableId) => downloads.localFileFor(playableId),
  });
  const feedCache = new FeedCacheRepo(db);
  const feed = new FeedService({
    aggregator,
    titles,
    feedCache,
    providerId: luciferProvider.id,
  });
  const home = new HomeService({ titles, playables, progress, watched, watchlist, shelves, feed });
  const images = new ImageService({ maxBytes: () => settings.get().cacheLimitMb * 1_000_000 });
  const toasts = new ToastService();
  const providers = [{ id: luciferProvider.id, label: "lucifer" }];
  return { fetcher, search, settings, shelves, details, playback, downloads, feed, home, images, toasts, providerStates, providers, feedCache, pickDirectory: createDirectoryPicker(process.platform) };
}

export async function runTui(): Promise<void> {
  let db: Database | undefined;
  let renderer: CliRenderer | undefined;
  let toastsToDispose: ToastService | undefined;
  let instanceLock: DbLockHandle | undefined;
  try {
    const dbPath = process.env.TUI_STREAM_DB ?? DEFAULT_DB_PATH;
    instanceLock = acquireDbLock(dbPath);
    db = openDb(dbPath);
    runMigrations(db);

    const built = buildServices(db);
    const { search, settings, shelves, details, playback, downloads, images, home, toasts, providerStates, providers, feedCache, pickDirectory } = built;
    toastsToDispose = toasts;

    renderer = await createCliRenderer();
    await downloads.reconcileOnStartup().catch(() => {});
    // One graceful shutdown path for q / ctrl+c (App onQuit) and SIGINT/SIGTERM:
    // stop downloads + playback (all DB writes) BEFORE the finally-block closes
    // the DB. A renderer-side SIGINT destroy can land first; awaiting
    // shutdownPromise after renderer.closed keeps that race safe (no writes
    // to a closed DB, no orphaned mpv/downloads).
    let shutdownPromise: Promise<void> | null = null;
    const gracefulShutdown = (mode: "detach" | "stop"): Promise<void> => {
      shutdownPromise ??= (async () => {
        if (mode === "stop") {
          await downloads.stopAll().catch(() => {});
        } else {
          downloads.detachAll();
        }
        await playback.stop().catch(() => {});
        renderer?.destroy();
      })();
      return shutdownPromise;
    };
    const onSignal = () => {
      void gracefulShutdown("stop");
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    const root = createRoot(renderer);
    root.render(
      <App
        services={{ search, settings, shelves, details, playback, downloads, images, home, queueCount: 0, toasts, providerStates, providers, feedCache, pickDirectory }}
        onQuit={(mode) => {
          void gracefulShutdown(mode);
        }}
      />,
    );
    await renderer.closed;
    await shutdownPromise;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await built.fetcher.close?.().catch(() => {});
  } catch (cause) {
    // Startup failures (unopenable DB, unsupported schema, no TTY) get one clean line, not a stack trace.
    renderer?.destroy();
    console.error(`tui-stream: ${cause instanceof Error ? cause.message : String(cause)}`);
    process.exitCode = 1;
  } finally {
    toastsToDispose?.dispose();
    db?.close();
    instanceLock?.release();
  }
}

if (import.meta.main) {
  await runTui();
}
