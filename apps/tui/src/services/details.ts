import type { Aggregator, AggregatorError, FeedSpec, TitleDTO } from "@tui-stream/core";
import type {
  DownloadRepo,
  DownloadStatus,
  PlayableRepo,
  ProgressRepo,
  ProviderRefRepo,
  TitleRepo,
  TitleRow,
  PlayableRow,
  WatchedRepo,
} from "@tui-stream/storage";

export const DETAILS_TTL_MS = 5 * 60_000; // 5min per title (user decision 2026-12-06)

export interface DetailsView {
  title: TitleRow;
  playables: PlayableRow[];
  stale: boolean;
  watchedIds: number[];
  downloadStatusByPlayableId: Record<number, DownloadStatus>;
}

/**
 * Details/episodes read path (spec §3.3): DB-first, instant render; stale data
 * (older than the 5min TTL, or missing) triggers a deduped background refresh.
 * Refresh failures never blank the screen — cached rows stay, error is recorded.
 */
export class DetailsService {
  readonly #aggregator: Aggregator;
  readonly #titles: TitleRepo;
  readonly #refs: ProviderRefRepo;
  readonly #playables: PlayableRepo;
  readonly #watched: WatchedRepo | undefined;
  readonly #progress: ProgressRepo | undefined;
  readonly #downloads: DownloadRepo | undefined;
  readonly #now: () => number;
  readonly #inflight = new Map<number, Promise<void>>();
  #lastError: Error | null = null;

  constructor(deps: {
    aggregator: Aggregator;
    titles: TitleRepo;
    refs: ProviderRefRepo;
    playables: PlayableRepo;
    watched?: WatchedRepo;
    progress?: ProgressRepo;
    downloads?: DownloadRepo;
    now?: () => number;
  }) {
    this.#aggregator = deps.aggregator;
    this.#titles = deps.titles;
    this.#refs = deps.refs;
    this.#playables = deps.playables;
    this.#watched = deps.watched;
    this.#progress = deps.progress;
    this.#downloads = deps.downloads;
    this.#now = deps.now ?? Date.now;
  }

  async getDetails(titleId: number): Promise<DetailsView> {
    const title = this.#titles.get(titleId);
    if (!title) throw new Error(`unknown title ${titleId}`);
    const playables = this.#playables.listForTitle(titleId);
    const stale = this.#isStale(title, playables);
    if (stale) {
      void this.refresh(titleId).catch(() => {});
    }
    const watchedIds = this.#watched ? [...this.#watched.watchedIdsForTitle(titleId)] : [];
    const downloadStatusByPlayableId: Record<number, DownloadStatus> = {};
    if (this.#downloads) {
      for (const ep of playables) {
        const row = this.#downloads.activeForPlayable(ep.id);
        if (row) downloadStatusByPlayableId[ep.id] = row.status;
      }
    }
    return { title, playables, stale, watchedIds, downloadStatusByPlayableId };
  }

  /**
   * Manual watched toggle (spec §3–4): targets intersected with the title's
   * playables; any unwatched target → mark all (clearing progress rows like
   * auto-mark), otherwise unmark all.
   */
  toggleWatched(titleId: number, playableIds: number[]): { watched: boolean; count: number } {
    if (!this.#watched) return { watched: false, count: 0 };
    const valid = new Set(this.#playables.listForTitle(titleId).map((e) => e.id));
    const targets = [...new Set(playableIds)].filter((id) => valid.has(id));
    if (targets.length === 0) return { watched: false, count: 0 };
    const watchedIds = this.#watched.watchedIdsForTitle(titleId);
    const markAll = targets.some((id) => !watchedIds.has(id));
    for (const id of targets) {
      if (markAll) {
        this.#watched.mark(titleId, id);
        this.#progress?.deleteForPlayable(id);
      } else {
        this.#watched.unmark(id);
      }
    }
    return { watched: markAll, count: targets.length };
  }

  /** Deduped refresh: concurrent calls share one in-flight promise. Rejects on failure (and records lastError). */
  refresh(titleId: number): Promise<void> {
    const existing = this.#inflight.get(titleId);
    if (existing) return existing;
    const promise = this.#doRefresh(titleId).finally(() => {
      this.#inflight.delete(titleId);
    });
    this.#inflight.set(titleId, promise);
    return promise;
  }

  lastError(): Error | null {
    return this.#lastError;
  }

  async #doRefresh(titleId: number): Promise<void> {
    try {
      const refs = this.#refs.listForTitle(titleId);
      const ref = refs.find((r) => r.manual) ?? refs[0];
      if (!ref) throw new Error(`no provider_ref for title ${titleId}`);

      const nowIso = new Date(this.#now()).toISOString();
      const dto = await this.#aggregator.detailsFor(ref.provider, ref.externalId);
      const row = this.#titles.upsertByProviderRef(ref.provider, mergeDetailsDto(dto, this.#titles.get(titleId)));
      this.#titles.setDetailsFetchedAt(row.id, nowIso);

      const eps = await this.#aggregator.playablesFor(ref.provider, ref.externalId);
      this.#playables.replaceForTitle(row.id, ref.provider, eps, nowIso);
      this.#lastError = null;
    } catch (cause) {
      this.#lastError = cause instanceof Error ? cause : new Error(String(cause));
      throw this.#lastError;
    }
  }

  #isStale(title: TitleRow, playables: PlayableRow[]): boolean {
    const now = this.#now();
    const isOld = (stamp: string | null): boolean => {
      if (!stamp) return true;
      const t = Date.parse(stamp);
      return Number.isNaN(t) || now - t > DETAILS_TTL_MS;
    };
    if (isOld(title.detailsFetchedAt)) return true;
    if (playables.length === 0) return true;
    return isOld(this.#playables.latestFetchedAt(title.id));
  }
}

export type { AggregatorError, PlayableRow, TitleRow };

/**
 * Merge a (possibly sparse) details DTO over the stored row: fields the DTO
 * doesn't supply — genres, poster, kind, real name — are preserved, never
 * wiped by a refresh (review finding: details DTOs carry no genres and
 * lucifer details always reports kind "anime").
 */
function mergeDetailsDto(dto: TitleDTO, existing: TitleRow | null): TitleDTO {
  if (!existing) return dto;
  const merged: TitleDTO = {
    ...dto,
    kind: dto.kind !== "anime" || existing.kind === "anime" ? dto.kind : (existing.kind as TitleDTO["kind"]),
    name: dto.name === "Unknown title" ? existing.name : dto.name,
    poster: dto.poster ?? existing.poster,
    banner: dto.banner ?? existing.banner,
    synopsis: dto.synopsis ?? existing.synopsis,
    status: dto.status ?? existing.status,
    genres: dto.genres && dto.genres.length > 0 ? dto.genres : existing.genres,
    aliases: dto.aliases && dto.aliases.length > 0 ? dto.aliases : existing.aliases,
  };
  const year = dto.year ?? existing.year;
  if (year !== null) merged.year = year;
  return merged;
}
