import type {
  PlayableRepo,
  ProgressRepo,
  ShelfLayoutRepo,
  TitleRepo,
  WatchedRepo,
  WatchlistRepo,
} from "@tui-stream/storage";
import { SHELF_LABELS } from "@tui-stream/storage";
import type { FeedService } from "./feed";

export interface ShelfCard {
  titleId: number;
  titleName: string;
  kind: string;
  /** Poster URL from the title row (Phase 5 renders it; null → placeholder). */
  poster: string | null;
  /** e.g. "EP 52" — null when nothing useful to show. */
  badge: string | null;
  /** Specific episode to play (resume/newest); null → next-unwatched for the title. */
  playableId: number | null;
  progressPct: number | null;
  /** "12:34 / 24:10" resume position for Continue Watching cards; null elsewhere. */
  progressLabel: string | null;
  /** CW only: a newer unwatched episode exists (tagged NEW; title skipped in New Episodes). */
  hasNewer: boolean;
  /** Preview-pane fields (list model), from the title row when available. */
  synopsis: string | null;
  year: number | null;
  genres: string[];
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export interface Shelf {
  id: string;
  title: string;
  source: "local" | "feed";
  cards: ShelfCard[];
}

export interface HeroPick {
  titleId: number;
  titleName: string;
  kind: string;
  poster: string | null;
  genres: string[];
  episodeLabel: string;
  playableId: number | null;
  inWatchlist: boolean;
  synopsis: string | null;
  year: number | null;
}

export interface HomeLoad {
  hero: HeroPick | null;
  shelves: Shelf[];
  staleFeeds: boolean;
  watchlistIds: number[];
}

const LOCAL_IDS = new Set(["continue-watching", "new-episodes", "watchlist"]);

interface Candidate {
  titleId: number;
  titleName: string;
  kind: string;
  poster: string | null;
  genres: string[];
  playableId: number;
  episodeLabel: string;
  activity: string;
  synopsis: string | null;
  year: number | null;
}

/**
 * Home composition (spec §3.1/§7.1): local shelves read straight from SQLite,
 * feed shelves via FeedService's SWR cache, ordered by persisted shelf_layout.
 * Hero = newest unwatched episode of a followed title (most recently active
 * first), else the top item of the first enabled feed shelf.
 */
export class HomeService {
  readonly #titles: TitleRepo;
  readonly #playables: PlayableRepo;
  readonly #progress: ProgressRepo;
  readonly #watched: WatchedRepo;
  readonly #watchlist: WatchlistRepo;
  readonly #shelves: ShelfLayoutRepo;
  readonly #feed: FeedService;

  constructor(deps: {
    titles: TitleRepo;
    playables: PlayableRepo;
    progress: ProgressRepo;
    watched: WatchedRepo;
    watchlist: WatchlistRepo;
    shelves: ShelfLayoutRepo;
    feed: FeedService;
  }) {
    this.#titles = deps.titles;
    this.#playables = deps.playables;
    this.#progress = deps.progress;
    this.#watched = deps.watched;
    this.#watchlist = deps.watchlist;
    this.#shelves = deps.shelves;
    this.#feed = deps.feed;
  }

  async load(): Promise<HomeLoad> {
    const layout = this.#shelves.getLayout().filter((s) => s.enabled);
    const watchlistIds = this.#watchlist.listIds();
    const watchlistSet = new Set(watchlistIds);

    const candidates = this.#newEpisodeCandidates(watchlistSet);
    const localById = new Map<string, Shelf>([
      ["continue-watching", { id: "continue-watching", title: SHELF_LABELS["continue-watching"]!, source: "local", cards: this.#continueCards() }],
      [
        "new-episodes",
        {
          id: "new-episodes",
          title: SHELF_LABELS["new-episodes"]!,
          source: "local",
          cards: candidates.map((c) => ({
            titleId: c.titleId,
            titleName: c.titleName,
            kind: c.kind,
            poster: c.poster,
            badge: `EP ${c.episodeLabel}`,
            playableId: c.playableId,
            progressPct: null,
            progressLabel: null,
            hasNewer: false,
            synopsis: c.synopsis,
            year: c.year,
            genres: c.genres,
          })),
        },
      ],
      ["watchlist", { id: "watchlist", title: SHELF_LABELS["watchlist"]!, source: "local", cards: this.#watchlistCards() }],
    ]);

    const shelves: Shelf[] = [];
    let staleFeeds = false;
    for (const row of layout) {
      if (LOCAL_IDS.has(row.shelfId)) {
        const shelf = localById.get(row.shelfId)!;
        if (shelf.cards.length > 0) shelves.push(shelf);
        continue;
      }
      // Cache-only first paint: never await the network here. Stale/missing feeds
      // render from cache (or not at all) and refreshFeeds() fills them in after.
      const result = this.#feed.readCached(row.shelfId);
      if (result.stale) staleFeeds = true;
      if (result.items.length === 0) continue;
      shelves.push({
        id: row.shelfId,
        title: SHELF_LABELS[row.shelfId] ?? row.shelfId,
        source: "feed",
        cards: result.items.map((t) => {
          const row = this.#titles.get(t.id);
          return {
            titleId: t.id,
            titleName: t.name,
            kind: t.kind,
            poster: t.poster,
            badge: this.#latestBadge(t.id),
            playableId: null,
            progressPct: null,
            progressLabel: null,
            hasNewer: false,
            synopsis: row?.synopsis ?? null,
            year: row?.year ?? null,
            genres: row?.genres ?? [],
          };
        }),
      });
    }

    const enabledIds = new Set(layout.map((s) => s.shelfId));
    const hero = this.#hero(candidates, shelves, watchlistSet, enabledIds.has("new-episodes"));
    // CW/NE dedupe: a title being resumed shouldn't reappear in New Episodes —
    // tag its CW card NEW instead (newer unwatched episode exists).
    const cwShelf = shelves.find((s) => s.id === "continue-watching");
    const neShelf = shelves.find((s) => s.id === "new-episodes");
    if (cwShelf && neShelf) {
      const neByTitle = new Map(neShelf.cards.map((c) => [c.titleId, c]));
      for (const card of cwShelf.cards) {
        const ne = neByTitle.get(card.titleId);
        card.hasNewer = !!ne && ne.playableId !== null && ne.playableId !== card.playableId;
      }
      const cwTitles = new Set(cwShelf.cards.map((c) => c.titleId));
      neShelf.cards = neShelf.cards.filter((c) => !cwTitles.has(c.titleId));
    }
    return { hero, shelves: shelves.filter((s) => s.cards.length > 0), staleFeeds, watchlistIds };
  }

  /** Refresh every enabled feed shelf in the background (FeedService dedupes in-flight). */
  async refreshFeeds(): Promise<void> {
    const layout = this.#shelves.getLayout().filter((s) => s.enabled && !LOCAL_IDS.has(s.shelfId));
    await Promise.all(layout.map((s) => this.#feed.refresh(s.shelfId).catch(() => {})));
  }

  toggleWatchlist(titleId: number): boolean {
    if (this.#watchlist.has(titleId)) {
      this.#watchlist.remove(titleId);
      return false;
    }
    this.#watchlist.add(titleId);
    return true;
  }

  #continueCards(): ShelfCard[] {
    return this.#progress.listRecent(12).map((r) => {
      const title = this.#titles.get(r.titleId);
      return {
        titleId: r.titleId,
        titleName: r.titleName,
        kind: title?.kind ?? "anime",
        poster: title?.poster ?? null,
        badge: `EP ${r.epLabel}`,
        playableId: r.playableId,
        progressPct: r.duration && r.duration > 0 ? Math.round((r.positionSec / r.duration) * 100) : null,
        progressLabel:
          r.duration && r.duration > 0 ? `${fmtClock(r.positionSec)} / ${fmtClock(r.duration)}` : null,
        hasNewer: false,
        synopsis: title?.synopsis ?? null,
        year: title?.year ?? null,
        genres: title?.genres ?? [],
      };
    });
  }

  #watchlistCards(): ShelfCard[] {
    return this.#watchlist.listTitles().map((t) => ({
      titleId: t.id,
      titleName: t.name,
      kind: t.kind,
      poster: t.poster,
      badge: this.#latestBadge(t.id),
      playableId: null,
      progressPct: null,
      progressLabel: null,
      hasNewer: false,
      synopsis: t.synopsis,
      year: t.year,
      genres: t.genres,
    }));
  }

  #latestBadge(titleId: number): string | null {
    const eps = this.#playables.listForTitle(titleId);
    const latest = eps[eps.length - 1];
    return latest ? `EP ${latest.label}` : null;
  }

  #newEpisodeCandidates(watchlistSet: ReadonlySet<number>): Candidate[] {
    const candidates: Candidate[] = [];
    for (const title of this.#titles.list()) {
      const eps = this.#playables.listForTitle(title.id);
      if (eps.length === 0) continue;
      const progressRow = this.#progress.getByTitle(title.id);
      const watchedIds = this.#watched.watchedIdsForTitle(title.id);
      const followed = watchlistSet.has(title.id) || progressRow !== null || watchedIds.size > 0;
      if (!followed) continue;

      let watchedMax: number | null = null;
      for (const ep of eps) {
        if (watchedIds.has(ep.id) && ep.number !== null) {
          watchedMax = watchedMax === null ? ep.number : Math.max(watchedMax, ep.number);
        }
      }
      const unwatched = eps.filter((e) => !watchedIds.has(e.id));
      const newest = unwatched[unwatched.length - 1];
      if (!newest) continue;
      const qualifies =
        watchedMax === null
          ? watchlistSet.has(title.id) || progressRow !== null || watchedIds.size > 0
          : newest.number === null || newest.number > watchedMax;
      if (!qualifies) continue;

      candidates.push({
        titleId: title.id,
        titleName: title.name,
        kind: title.kind,
        poster: title.poster,
        genres: title.genres,
        playableId: newest.id,
        episodeLabel: newest.label,
        activity: progressRow?.updatedAt ?? title.updatedAt,
        synopsis: title.synopsis,
        year: title.year,
      });
    }
    candidates.sort((a, b) => (a.activity < b.activity ? 1 : a.activity > b.activity ? -1 : 0));
    return candidates;
  }

  #hero(
    candidates: Candidate[],
    shelves: Shelf[],
    watchlistSet: ReadonlySet<number>,
    newEpisodesEnabled: boolean,
  ): HeroPick | null {
    // Candidate hero only when the New Episodes shelf is enabled (spec: disabled
    // shelves never feed the hero); otherwise fall back to the first feed shelf.
    const top = newEpisodesEnabled ? candidates[0] : undefined;
    if (top) {
      return {
        titleId: top.titleId,
        titleName: top.titleName,
        kind: top.kind,
        poster: top.poster,
        genres: top.genres,
        episodeLabel: top.episodeLabel,
        playableId: top.playableId,
        inWatchlist: watchlistSet.has(top.titleId),
        synopsis: top.synopsis,
        year: top.year,
      };
    }
    const firstFeed = shelves.find((s) => s.source === "feed");
    const card = firstFeed?.cards[0];
    if (!card) return null;
    const feedTitle = this.#titles.get(card.titleId);
    return {
      titleId: card.titleId,
      titleName: card.titleName,
      kind: card.kind,
      poster: card.poster,
      genres: feedTitle?.genres ?? [],
      episodeLabel: card.badge ?? "",
      playableId: null,
      inWatchlist: watchlistSet.has(card.titleId),
      synopsis: feedTitle?.synopsis ?? null,
      year: feedTitle?.year ?? null,
    };
  }
}
