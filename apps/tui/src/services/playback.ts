/** Playback service: owns the single mpv child process + its JSON IPC socket (spec §7.1). */

import { appendFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Aggregator } from "@tui-stream/core";
import type {
  PlayableRepo,
  PlayableRow,
  PlayQueueEntry,
  PlayQueueRepo,
  ProgressRepo,
  ProviderRefRepo,
  SettingsRepo,
  TitleRepo,
  WatchedRepo,
} from "@tui-stream/storage";
import { chooseNextPlayable } from "./next-episode";

export interface PlaybackSnapshot {
  status: "idle" | "starting" | "playing" | "paused" | "ended" | "error";
  titleId: number | null;
  playableId: number | null;
  titleName: string | null;
  episodeLabel: string | null;
  posterUrl?: string | null;
  timePos: number;
  duration: number;
  paused: boolean;
  volume: number;
  subTrack: string | null;
  audioTrack: string | null;
  error: string | null;
  nextPlayable: { playableId: number; label: string; posterUrl: string | null } | null;
  queueLength: number;
  queueIndex: number;
  queueEntries: { titleId: number; playableId: number; titleName: string; label: string; watched: boolean }[];
  watchedNotice: { playableId: number; label: string } | null;
  introEndAt: number | null;
}

export interface MpvHandle {
  waitExit(): Promise<number>;
  kill(signal?: string): void;
}

export interface MpvLauncher {
  launch(args: { ipcSocket: string; url: string; startSec?: number; title?: string }): Promise<MpvHandle>;
}

/** One playable stream target: a direct media url, optionally with a separate audio url (split bestvideo+bestaudio extractions). */
export interface ResolvedCandidate {
  url: string;
  audioUrl?: string;
}

interface ResolveCacheEntry {
  candidates: ResolvedCandidate[];
  /** True when candidates are yt-dlp-extracted direct urls (mpv needs no extraction). */
  extracted: boolean;
  /** Extraction already attempted (and failed) for this cache entry; embed fallback stays. */
  extractionTried: boolean;
  resolvedAt: number;
}

const idleSnapshot = (volume = 100): PlaybackSnapshot => ({
  status: "idle",
  titleId: null,
  playableId: null,
  titleName: null,
  episodeLabel: null,
  timePos: 0,
  duration: 0,
  paused: false,
  volume,
  subTrack: null,
  audioTrack: null,
  error: null,
  nextPlayable: null,
  queueLength: 0,
  queueIndex: -1,
  queueEntries: [],
  watchedNotice: null,
  introEndAt: null,
});

/** Intro = chapter 1 with chapter 2 starting within 120s (spec §3.5). Malformed data → null. */
function introCandidateFromChapterList(data: unknown): number | null {
  if (!Array.isArray(data) || data.length < 2) return null;
  const times = data.map((c) => (c && typeof c === "object" ? (c as { time?: unknown }).time : undefined));
  if (times.some((t) => typeof t !== "number" || !Number.isFinite(t) || (t as number) < 0)) return null;
  const second = times[1] as number;
  return second <= 120 ? second : null;
}

type PropHandler = (data: unknown) => void;
type EventHandler = (data: Record<string, unknown>) => void;

/** Minimal mpv JSON-IPC client: line-delimited JSON over a unix socket. */
class MpvIpcClient {
  readonly #socket: Socket;
  #buffer = "";
  readonly #propHandlers = new Map<string, Set<PropHandler>>();
  readonly #eventHandlers = new Map<string, Set<EventHandler>>();

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.on("data", (chunk: Buffer) => this.#onData(chunk));
    socket.on("error", () => {});
  }

  static async connect(path: string, timeoutMs: number): Promise<MpvIpcClient> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown = null;
    while (Date.now() < deadline) {
      try {
        const socket = await new Promise<Socket>((resolve, reject) => {
          const conn = createConnection(path);
          const timer = setTimeout(() => {
            conn.destroy();
            reject(new Error(`connect timeout ${path}`));
          }, Math.max(50, deadline - Date.now()));
          conn.once("connect", () => {
            clearTimeout(timer);
            resolve(conn);
          });
          conn.once("error", (e) => {
            clearTimeout(timer);
            reject(e instanceof Error ? e : new Error(String(e)));
          });
        });
        return new MpvIpcClient(socket);
      } catch (cause) {
        lastError = cause;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`could not connect to mpv IPC at ${path}`);
  }

  command(...args: unknown[]): void {
    this.#socket.write(`${JSON.stringify({ command: args })}\n`);
  }

  observe(id: number, property: string): void {
    this.command("observe_property", id, property);
  }

  onProperty(name: string, cb: PropHandler): void {
    const set = this.#propHandlers.get(name) ?? new Set();
    set.add(cb);
    this.#propHandlers.set(name, set);
  }

  onEvent(name: string, cb: EventHandler): void {
    const set = this.#eventHandlers.get(name) ?? new Set();
    set.add(cb);
    this.#eventHandlers.set(name, set);
  }

  close(): void {
    this.#socket.destroy();
  }

  #onData(chunk: Buffer): void {
    this.#buffer += chunk.toString();
    let idx: number;
    while ((idx = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, idx).trim();
      this.#buffer = this.#buffer.slice(idx + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const event = msg.event;
      if (typeof event !== "string") continue; // command replies carry no event field
      if (event === "property-change") {
        const name = msg.name as string;
        const data = msg.data;
        for (const cb of this.#propHandlers.get(name) ?? []) cb(data);
      } else {
        for (const cb of this.#eventHandlers.get(event) ?? []) cb(msg);
      }
    }
  }
}

interface CurrentPlayback {
  titleId: number;
  playableId: number;
  titleName: string;
  episodeLabel: string;
  handle: MpvHandle;
  ipc: MpvIpcClient;
  eofHandled: boolean;
}

export interface PlaybackServiceDeps {
  aggregator: Aggregator;
  titles: TitleRepo;
  refs: ProviderRefRepo;
  playables: PlayableRepo;
  progress: ProgressRepo;
  watched: WatchedRepo;
  settings: SettingsRepo;
  launcher?: MpvLauncher;
  mpvPath?: string;
  mpvAvailable?: boolean;
  socketPath?: () => string;
  saveIntervalMs?: number;
  startupTimeoutMs?: number;
  localFileFor?: (playableId: number) => string | null;
  /** Extract direct media urls from a resolved embed url (prefetch path only). Defaults to yt-dlp. */
  extractDirectUrls?: (url: string) => Promise<ResolvedCandidate[] | null>;
  playQueue?: PlayQueueRepo;
}

export class PlaybackService {
  readonly #aggregator: Aggregator;
  readonly #titles: TitleRepo;
  readonly #refs: ProviderRefRepo;
  readonly #playables: PlayableRepo;
  readonly #progress: ProgressRepo;
  readonly #watched: WatchedRepo;
  readonly #settings: SettingsRepo;
  readonly #launcher: MpvLauncher;
  readonly #available: boolean;
  readonly #socketPath: () => string;
  readonly #saveIntervalMs: number;
  readonly #startupTimeoutMs: number;
  readonly #localFileFor: ((playableId: number) => string | null) | undefined;
  readonly #playQueue: PlayQueueRepo | undefined;
  #queue: PlayQueueEntry[] = [];
  #queueIndex = -1;
  /** Slave-playlist mirror: queue index of mpv playlist entry 0 (null = inactive). */
  #slaveStart: number | null = null;
  /** True while we issue loadfile commands building the playlist: pos-change
   *  events from our own inserts (insert-at bumps pos) must not mirror-sync;
   *  the build reconciles the final pos once it completes. */
  #slaveSyncSuspended = false;
  #slaveReconciling = false;
  /** Incremented on every playlist-current-pos event (build settle detection). */
  #slavePosVersion = 0;
  #slaveSettleResolve: (() => void) | null = null;
  /** Queue indices mirroring mpv playlist entries, in order. */
  #slaveEntries: number[] = [];
  #slaveGen = 0;
  #slaveLastPos: number | null = null;
  /** Playable mirrored-to by the last playlist-pos sync (EOF double-advance guard). */
  #slaveSyncForPlayableId: number | null = null;
  #slaveSyncAt = 0;
  /** Playable whose extracted audio was already attached in this load cycle. */
  #audioAttachedFor: number | null = null;
  /** Playables already retried once after a mid-playback stream error in this session. */
  readonly #streamErrorRetried = new Set<number>();
  readonly #resolveCache = new Map<number, ResolveCacheEntry>();
  readonly #resolveInflight = new Map<number, Promise<ResolvedCandidate[]>>();
  readonly #extractInflight = new Set<number>();
  readonly #extractDirectUrls: (url: string) => Promise<ResolvedCandidate[] | null>;
  /** Opt-in diagnostics file (`TUI_STREAM_DEBUG_LOG`): resolve/prefetch/launch timings. Null = off. */
  readonly #debugLogPath: string | null;
  #navToken = 0;
  #launchingPlayableId: number | null = null;

  #snap: PlaybackSnapshot = idleSnapshot();
  readonly #listeners = new Set<(s: PlaybackSnapshot) => void>();
  #current: CurrentPlayback | null = null;
  /** Chapter-2 start (seconds) when chapter 1 looks like an intro; null otherwise. */
  #introCandidate: number | null = null;
  #saveTimer: ReturnType<typeof setInterval> | null = null;
  /** Serializes launch/stop operations so rapid next/prev can't race two mpvs. */
  #chain: Promise<void> = Promise.resolve();
  /** Bumped synchronously by stop() so an in-flight launch aborts at its next checkpoint. */
  #generation = 0;

  constructor(deps: PlaybackServiceDeps) {
    this.#aggregator = deps.aggregator;
    this.#titles = deps.titles;
    this.#refs = deps.refs;
    this.#playables = deps.playables;
    this.#progress = deps.progress;
    this.#watched = deps.watched;
    this.#settings = deps.settings;
    this.#launcher = deps.launcher ?? defaultLauncher(deps.mpvPath ?? "mpv");
    const mpvPath = deps.mpvPath ?? "mpv";
    this.#available =
      deps.mpvAvailable ?? (typeof Bun.which === "function" ? Bun.which(mpvPath) !== null : true);
    this.#socketPath = deps.socketPath ?? (() => join(tmpdir(), `tui-stream-${process.pid}.sock`));
    this.#saveIntervalMs = deps.saveIntervalMs ?? 10_000;
    // mpv delegates extraction to yt-dlp for embed/stream URLs; that routinely
    // takes >8s on slow networks, so a short per-candidate budget just burns
    // 8s per dead candidate. 20s lets a slow-but-working first candidate win.
    this.#startupTimeoutMs = deps.startupTimeoutMs ?? 20_000;
    this.#debugLogPath = process.env.TUI_STREAM_DEBUG_LOG || null;
    this.#localFileFor = deps.localFileFor;
    this.#extractDirectUrls = deps.extractDirectUrls ?? defaultExtractDirectUrls;
    this.#playQueue = deps.playQueue;
    this.#loadQueue();
  }

  subscribe(cb: (s: PlaybackSnapshot) => void): () => void {
    this.#listeners.add(cb);
    cb(this.snapshot());
    return () => {
      this.#listeners.delete(cb);
    };
  }

  snapshot(): PlaybackSnapshot {
    const byTitle = new Map<number, Map<number, PlayableRow>>();
    const queueEntries = this.#queue.map((e) => {
      let m = byTitle.get(e.titleId);
      if (!m) {
        m = new Map(this.#playables.listForTitle(e.titleId).map((p) => [p.id, p]));
        byTitle.set(e.titleId, m);
      }
      return {
        titleId: e.titleId,
        playableId: e.playableId,
        titleName: this.#titles.get(e.titleId)?.name ?? "",
        label: m.get(e.playableId)?.label ?? "",
        watched: this.#watched.has(e.playableId),
      };
    });
    return {
      ...this.#snap,
      nextPlayable: this.#snap.nextPlayable ? { ...this.#snap.nextPlayable } : null,
      watchedNotice: this.#snap.watchedNotice ? { ...this.#snap.watchedNotice } : null,
      queueEntries,
    };
  }

  #nextPlayableSnap(): PlaybackSnapshot["nextPlayable"] {
    const entry = this.#queue[this.#queueIndex + 1];
    if (!entry) return null;
    const playable = this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId);
    if (!playable) return null;
    return {
      playableId: entry.playableId,
      label: playable.label,
      posterUrl: this.#titles.get(entry.titleId)?.poster ?? null,
    };
  }

  #queueSnapFields(): Pick<
    PlaybackSnapshot,
    "queueLength" | "queueIndex" | "nextPlayable" | "titleId" | "playableId" | "titleName" | "episodeLabel" | "posterUrl"
  > {
    const entry = this.#queue[this.#queueIndex];
    const playable = entry
      ? this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId)
      : undefined;
    const title = entry ? this.#titles.get(entry.titleId) : undefined;
    return {
      queueLength: this.#queue.length,
      queueIndex: this.#queueIndex,
      nextPlayable: this.#nextPlayableSnap(),
      titleId: entry?.titleId ?? null,
      playableId: entry?.playableId ?? null,
      titleName: title?.name ?? null,
      episodeLabel: playable?.label ?? null,
      posterUrl: title?.poster ?? null,
    };
  }

  #syncQueueSnap(): void {
    this.#setSnap(this.#queueSnapFields());
  }

  #persistQueue(): void {
    this.#pruneQueue();
    try {
      this.#playQueue?.save(this.#queue, Math.max(0, this.#queueIndex));
    } catch {}
  }

  #loadQueue(): void {
    const loaded = this.#playQueue?.load() ?? { entries: [] as PlayQueueEntry[], currentIndex: 0 };
    this.#queue = loaded.entries;
    this.#queueIndex = loaded.currentIndex;
    const changed = this.#pruneQueue();
    this.#setSnap({ ...this.#queueSnapFields(), watchedNotice: null });
    if (changed) this.#persistQueue();
  }

  /** Drop entries whose playable no longer exists; playhead follows its playable when it survives. */
  #pruneQueue(): boolean {
    if (this.#queue.length === 0) return false;
    const currentId = this.#queue[this.#queueIndex]?.playableId;
    const byTitle = new Map<number, Set<number>>();
    const before = this.#queue.length;
    this.#queue = this.#queue.filter((e) => {
      let ids = byTitle.get(e.titleId);
      if (!ids) {
        ids = new Set(this.#playables.listForTitle(e.titleId).map((p) => p.id));
        byTitle.set(e.titleId, ids);
      }
      return ids.has(e.playableId);
    });
    if (this.#queue.length === before) return false;
    const ident = currentId !== undefined ? this.#queue.findIndex((e) => e.playableId === currentId) : -1;
    this.#queueIndex =
      this.#queue.length === 0
        ? -1
        : ident >= 0
          ? ident
          : Math.min(Math.max(0, this.#queueIndex), this.#queue.length - 1);
    return true;
  }

  /** Jump playhead to an already-queued playable, or rebuild the queue as the title's full season. */
  #applyQueueForPlay(titleId: number, playable: PlayableRow): void {
    const existing = this.#queue.findIndex((e) => e.playableId === playable.id);
    if (existing >= 0) {
      this.#queueIndex = existing;
    } else {
      const list = this.#playables.listForTitle(titleId);
      this.#queue = list.map((p) => ({ titleId, playableId: p.id }));
      this.#queueIndex = list.findIndex((p) => p.id === playable.id);
    }
    this.#persistQueue();
    this.#setSnap({ ...this.#queueSnapFields(), watchedNotice: null });
  }

  async #playQueueIndexLocked(index: number, gen: number): Promise<boolean> {
    for (let guard = 0; guard <= this.#queue.length; guard++) {
      const entry = this.#queue[index];
      if (!entry) return false;
      const playable = this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId);
      if (!playable) {
        // Dead entry (playable deleted mid-session): prune it and retry the same index.
        this.#queue.splice(index, 1);
        if (index < this.#queueIndex) this.#queueIndex--;
        this.#queueIndex = Math.min(Math.max(0, this.#queueIndex), Math.max(-1, this.#queue.length - 1));
        if (this.#queue.length === 0) this.#queueIndex = -1;
        this.#persistQueue();
        this.#syncQueueSnap();
        continue;
      }
      this.#queueIndex = index;
      this.#persistQueue();
      this.#setSnap({ ...this.#queueSnapFields(), watchedNotice: null });
      return this.#playLocked(entry.titleId, playable, this.#resumeSecFor(entry.titleId, entry.playableId), gen);
    }
    return false;
  }

  isPlayingPlayable(playableId: number): boolean {
    return (
      this.#current?.playableId === playableId &&
      (this.#snap.status === "starting" || this.#snap.status === "playing" || this.#snap.status === "paused")
    );
  }

  playPlayable(titleId: number, playableId: number): Promise<boolean> {
    const gen = this.#generation;
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      if (gen !== this.#generation) return false;
      const playable = this.#playables.listForTitle(titleId).find((p) => p.id === playableId);
      if (!playable) {
        this.#setSnap({ status: "error", error: "Unknown episode" });
        return false;
      }
      this.#applyQueueForPlay(titleId, playable);
      return this.#playLocked(titleId, playable, this.#resumeSecFor(titleId, playableId), gen);
    });
  }

  playNextForTitle(titleId: number): Promise<boolean> {
    const gen = this.#generation;
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      if (gen !== this.#generation) return false;
      const playables = await this.#ensurePlayables(titleId);
      const progress = this.#progress.getByTitle(titleId);
      const pick = chooseNextPlayable(
        playables,
        progress ? { playableId: progress.playableId, positionSec: progress.positionSec } : null,
        this.#watched.watchedIdsForTitle(titleId),
      );
      if (!pick) {
        this.#setSnap({ status: "error", error: "No episodes available" });
        return false;
      }
      this.#applyQueueForPlay(titleId, pick.playable);
      return this.#playLocked(titleId, pick.playable, pick.resumeSec, gen);
    });
  }

  async nextEpisode(): Promise<boolean> {
    const gen = this.#generation;
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      if (gen !== this.#generation) return false;
      const target = this.#queueIndex + 1;
      if (target < 0 || target >= this.#queue.length) return false;
      return this.#playQueueIndexLocked(target, gen);
    });
  }

  async previousEpisode(): Promise<boolean> {
    const gen = this.#generation;
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      if (gen !== this.#generation) return false;
      const target = this.#queueIndex - 1;
      if (target < 0 || target >= this.#queue.length) return false;
      return this.#playQueueIndexLocked(target, gen);
    });
  }

  async playQueueIndex(index: number): Promise<boolean> {
    const gen = this.#generation;
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      if (gen !== this.#generation) return false;
      if (index < 0 || index >= this.#queue.length) return false;
      return this.#playQueueIndexLocked(index, gen);
    });
  }

  addToQueue(entries: PlayQueueEntry[]): number {
    const existing = new Set(this.#queue.map((e) => e.playableId));
    const byTitle = new Map<number, Set<number>>();
    let added = 0;
    for (const e of entries) {
      if (existing.has(e.playableId)) continue;
      let valid = byTitle.get(e.titleId);
      if (!valid) {
        valid = new Set(this.#playables.listForTitle(e.titleId).map((p) => p.id));
        byTitle.set(e.titleId, valid);
      }
      if (!valid.has(e.playableId)) continue;
      this.#queue.push({ titleId: e.titleId, playableId: e.playableId });
      existing.add(e.playableId);
      added++;
    }
    if (added > 0) {
      if (this.#queueIndex < 0) this.#queueIndex = 0;
      this.#persistQueue();
      this.#syncQueueSnap();
      this.#prefetchNextEntry();
      // Mirror additions at the end of mpv's playlist (same lazy page urls).
      if (this.#slaveStart !== null && this.#current) {
        const gen = this.#slaveGen;
        for (let idx = this.#queue.length - added; idx < this.#queue.length; idx++) {
          void this.#ensureSlaveEntry(idx, gen, "append");
        }
      }
    }
    return added;
  }

  removeFromQueue(index: number): void {
    if (index < 0 || index >= this.#queue.length) return;
    const removedId = this.#queue[index]!.playableId;
    const removingPlaying =
      removedId === this.#launchingPlayableId || (index === this.#queueIndex && this.#current !== null);
    const slavePos = this.#slaveStart !== null && this.#current ? this.#slaveEntries.indexOf(index) : -1;
    const playlistIds =
      slavePos >= 0
        ? this.#slaveEntries.map((qi) => this.#queue[qi]?.playableId).filter((id): id is number => id !== undefined)
        : [];
    this.#queue.splice(index, 1);
    if (this.#queue.length === 0) this.#queueIndex = -1;
    else if (index < this.#queueIndex) this.#queueIndex--;
    else if (index === this.#queueIndex) this.#queueIndex = Math.min(index, this.#queue.length - 1);
    this.#persistQueue();
    this.#syncQueueSnap();
    this.#prefetchNextEntry();
    if (slavePos >= 0 && !removingPlaying && this.#current) {
      try {
        this.#current.ipc.command("playlist-remove", slavePos);
      } catch {}
      this.#slaveEntriesFromOrder(playlistIds.filter((id) => id !== removedId));
    }
    if (removingPlaying) void this.stop().catch(() => {});
  }

  moveQueueEntry(from: number, to: number): void {
    if (from < 0 || to < 0 || from >= this.#queue.length || to >= this.#queue.length || from === to) return;
    const fromPos = this.#slaveStart !== null && this.#current ? this.#slaveEntries.indexOf(from) : -1;
    const toPos = this.#slaveStart !== null && this.#current ? this.#slaveEntries.indexOf(to) : -1;
    const playlistIds =
      fromPos >= 0 && toPos >= 0
        ? this.#slaveEntries.map((qi) => this.#queue[qi]?.playableId).filter((id): id is number => id !== undefined)
        : [];
    const [entry] = this.#queue.splice(from, 1);
    this.#queue.splice(to, 0, entry!);
    if (this.#queueIndex === from) this.#queueIndex = to;
    else if (from < this.#queueIndex && this.#queueIndex <= to) this.#queueIndex--;
    else if (to <= this.#queueIndex && this.#queueIndex < from) this.#queueIndex++;
    this.#persistQueue();
    this.#syncQueueSnap();
    this.#prefetchNextEntry();
    if (fromPos >= 0 && toPos >= 0 && this.#current) {
      try {
        this.#current.ipc.command("playlist-move", fromPos, toPos);
      } catch {}
      const [movedId] = playlistIds.splice(fromPos, 1);
      playlistIds.splice(toPos, 0, movedId!);
      this.#slaveEntriesFromOrder(playlistIds);
    }
  }

  /** Empty the whole play queue and stop playback (mini-bar hides itself). */
  async clearQueue(): Promise<void> {
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      await this.#stopLocked();
      this.#queue = [];
      this.#queueIndex = -1;
      this.#playQueue?.clear();
      this.#syncQueueSnap();
    });
  }

  /** Skip the watched entry the auto-advance notice is about: play the next unwatched entry, if any. */
  async skipWatched(): Promise<boolean> {
    const gen = this.#generation;
    ++this.#navToken; // invalidate any pending auto-advance
    return this.#enqueue(async () => {
      if (gen !== this.#generation) return false;
      if (!this.#snap.watchedNotice) return false;
      let target = -1;
      for (let i = this.#queueIndex + 1; i < this.#queue.length; i++) {
        if (!this.#watched.has(this.#queue[i]!.playableId)) {
          target = i;
          break;
        }
      }
      this.#setSnap({ watchedNotice: null });
      if (target < 0) return false;
      return this.#playQueueIndexLocked(target, gen);
    });
  }

  dismissWatchedNotice(): void {
    if (this.#snap.watchedNotice) this.#setSnap({ watchedNotice: null });
  }

  async pauseToggle(): Promise<void> {
    const live =
      this.#current !== null &&
      (this.#snap.status === "playing" || this.#snap.status === "paused" || this.#snap.status === "starting");
    if (live) {
      this.#current!.ipc.command("cycle", "pause");
      return;
    }
    // Stopped (restored queue) or ended at queue end: p starts/replays the playhead entry.
    if (this.#queueIndex >= 0 && this.#queue.length > 0) {
      await this.playQueueIndex(this.#queueIndex);
    }
  }

  async seekBy(sec: number): Promise<void> {
    this.#current?.ipc.command("seek", sec, "relative");
  }

  /** Absolute seek (mini-player seek bar clicks/drags). */
  async seekTo(sec: number): Promise<void> {
    this.#current?.ipc.command("seek", Math.max(0, sec), "absolute");
  }

  /** Seek past the intro chapter; a no-op unless the skip prompt is currently active. */
  async skipIntro(): Promise<void> {
    const end = this.#snap.introEndAt;
    if (end !== null) this.#current?.ipc.command("seek", end, "absolute");
  }

  async setVolume(delta: number): Promise<void> {
    const next = Math.min(100, Math.max(0, Math.round(this.#snap.volume + delta)));
    this.#current?.ipc.command("set_property", "volume", next);
  }

  async cycleSub(): Promise<void> {
    this.#current?.ipc.command("cycle", "sub");
  }

  async cycleAudio(): Promise<void> {
    this.#current?.ipc.command("cycle", "audio");
  }

  stop(): Promise<void> {
    this.#generation++; // abort any in-flight launch at its next checkpoint
    return this.#enqueue(() => this.#stopLocked());
  }

  // ---- internals (all launch/stop paths serialized via #enqueue) ----

  #enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(op, op);
    this.#chain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  async #playLocked(titleId: number, playable: PlayableRow, resumeSec: number, gen: number): Promise<boolean> {
    this.#launchingPlayableId = playable.id;
    try {
      return await this.#playLockedInner(titleId, playable, resumeSec, gen);
    } finally {
      if (this.#launchingPlayableId === playable.id) this.#launchingPlayableId = null;
    }
  }

  async #playLockedInner(titleId: number, playable: PlayableRow, resumeSec: number, gen: number): Promise<boolean> {
    if (gen !== this.#generation) return false;
    if (!this.#available) {
      this.#setSnap({ status: "error", error: "mpv not found — install: brew install mpv" });
      return false;
    }
    if (this.isPlayingPlayable(playable.id)) return true;

    const title = this.#titles.get(titleId);
    if (!title) {
      this.#setSnap({ status: "error", error: "Unknown title" });
      return false;
    }

    await this.#stopLocked();

    const wasCached = !this.#localFileFor?.(playable.id) && this.#freshCacheEntry(playable.id) !== null;
    let candidates = await this.#resolveCandidates(titleId, playable).catch(() => [] as ResolvedCandidate[]);
    if (candidates.length === 0) {
      this.#setSnap({ status: "error", error: "No playable sources found", titleId, playableId: playable.id, titleName: title.name, episodeLabel: playable.label });
      return false;
    }

    this.#setSnap({
      status: "starting",
      titleId,
      playableId: playable.id,
      titleName: title.name,
      posterUrl: title.poster ?? null,
      episodeLabel: playable.label,
      timePos: resumeSec,
      duration: 0,
      paused: false,
      error: null,
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      for (const cand of candidates) {
        if (gen !== this.#generation) return false;
        const ok = await this.#tryLaunch(titleId, playable, cand.url, cand.audioUrl, resumeSec, title.name, gen);
        if (ok) {
          this.#prefetchNeighbors();
          return true;
        }
      }
      // Cached signed URLs may have expired: one fresh re-resolve + retry.
      if (attempt === 0 && wasCached) {
        candidates = await this.#resolveStreamUrls(titleId, playable, true).catch(() => [] as ResolvedCandidate[]);
        if (candidates.length === 0) break;
        continue;
      }
      break;
    }

    this.#setSnap({ status: "error", error: "Could not start playback — all sources failed" });
    return false;
  }

  async #tryLaunch(
    titleId: number,
    playable: PlayableRow,
    url: string,
    audioUrl: string | undefined,
    resumeSec: number,
    titleName: string,
    gen: number,
  ): Promise<boolean> {
    const attemptStartedAt = Date.now();
    const origin = (() => {
      try {
        return new URL(url).origin;
      } catch {
        return "invalid-url";
      }
    })();
    const ipcSocket = this.#socketPath();
    let handle: MpvHandle;
    try {
      handle = await this.#launcher.launch({
        ipcSocket,
        url,
        ...(resumeSec > 0 ? { startSec: resumeSec } : {}),
        title: `${titleName} EP${playable.label}`,
      });
    } catch {
      this.#debugLog(`launch playable=${playable.id} origin=${origin} outcome=launch-error ms=${Date.now() - attemptStartedAt}`);
      return false;
    }

    let ipc: MpvIpcClient;
    try {
      ipc = await MpvIpcClient.connect(ipcSocket, this.#startupTimeoutMs);
    } catch {
      this.#debugLog(`launch playable=${playable.id} origin=${origin} outcome=ipc-error ms=${Date.now() - attemptStartedAt}`);
      await this.#terminate(handle);
      return false;
    }
    if (gen !== this.#generation) {
      ipc.close();
      await this.#terminate(handle);
      return false;
    }

    const current: CurrentPlayback = {
      titleId,
      playableId: playable.id,
      titleName,
      episodeLabel: playable.label,
      handle,
      ipc,
      eofHandled: false,
    };
    this.#wireIpc(current);

    const loaded = await new Promise<"file-loaded" | "exit" | "timeout" | "error">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), this.#startupTimeoutMs);
      ipc.onEvent("file-loaded", () => {
        clearTimeout(timer);
        resolve("file-loaded");
      });
      ipc.onEvent("end-file", (msg) => {
        if (msg.reason === "error") {
          clearTimeout(timer);
          resolve("error");
        }
      });
      void handle.waitExit().then(() => {
        clearTimeout(timer);
        resolve("exit");
      });
    });

    if (loaded !== "file-loaded" || gen !== this.#generation) {
      this.#debugLog(`launch playable=${playable.id} origin=${origin} outcome=${loaded} ms=${Date.now() - attemptStartedAt}`);
      ipc.close();
      await this.#terminate(handle);
      return false;
    }

    this.#debugLog(`launch playable=${playable.id} origin=${origin} outcome=file-loaded ms=${Date.now() - attemptStartedAt}`);

    if (audioUrl) {
      // Attach split-format audio via IPC: the CLI --audio-files option is a
      // colon-separated list and mangles https:// urls (scheme eaten), which
      // silently loses the audio track. audio-add after load is reliable.
      try {
        ipc.command("audio-add", audioUrl);
        this.#audioAttachedFor = playable.id;
        this.#debugLog(`launch playable=${playable.id} audio-add sent`);
      } catch {}
    }

    this.#current = current;
    this.#setSnap({ status: this.#snap.paused ? "paused" : "playing" });
    this.#refreshIntro();
    this.#startSaveTimer();
    // Build the WHOLE queue into mpv's playlist so mpv's own next/prev (OSC
    // buttons, keys, EOF advance) mirror into our queue instead of dying on
    // a single-entry playlist. Non-current entries are episode page urls
    // (local files when downloaded): mpv/yt-dlp resolves each lazily at load.
    this.#slaveGen++;
    this.#slaveStart = this.#queueIndex;
    this.#slaveEntries = [this.#queueIndex];
    this.#slaveLastPos = 0;
    this.#slaveSyncForPlayableId = null;
    this.#slaveSyncSuspended = false;
    void this.#buildSlavePlaylist(this.#slaveGen);
    void handle.waitExit().then(() => this.#onExternalExit(current));
    return true;
  }

  #wireIpc(current: CurrentPlayback): void {
    const ipc = current.ipc;
    ipc.observe(1, "time-pos");
    ipc.observe(2, "duration");
    ipc.observe(3, "pause");
    ipc.observe(4, "volume");
    ipc.observe(5, "eof-reached");
    ipc.observe(6, "track-list");
    ipc.observe(7, "chapter-list");
    ipc.observe(8, "playlist-current-pos");
    ipc.onProperty("time-pos", (d) => {
      if (typeof d === "number") {
        this.#setSnap({ timePos: d });
        this.#refreshIntro();
      }
    });
    ipc.onProperty("duration", (d) => {
      if (typeof d === "number") this.#setSnap({ duration: d });
    });
    ipc.onProperty("pause", (d) => {
      const paused = d === true;
      this.#setSnap({ paused, status: paused ? "paused" : this.#snap.status === "paused" ? "playing" : this.#snap.status });
      this.#refreshIntro();
      if (paused) this.#saveProgress(current);
    });
    ipc.onProperty("volume", (d) => {
      if (typeof d === "number") this.#setSnap({ volume: d });
    });
    ipc.onProperty("eof-reached", (d) => {
      if (d === true) this.#handleEof(current);
    });
    ipc.onProperty("track-list", (d) => {
      if (!Array.isArray(d)) return;
      const label = (type: string): string | null => {
        for (const t of d as Record<string, unknown>[]) {
          if (t.type === type && t.selected === true) {
            const name = (typeof t.title === "string" && t.title) || (typeof t.lang === "string" && t.lang) || `Track ${String(t.id)}`;
            return name;
          }
        }
        return null;
      };
      this.#setSnap({ subTrack: label("sub"), audioTrack: label("audio") });
    });
    ipc.onProperty("chapter-list", (d) => {
      this.#introCandidate = introCandidateFromChapterList(d);
      this.#refreshIntro();
    });
    ipc.onProperty("playlist-current-pos", (d) => {
      if (typeof d === "number") {
        this.#slaveLastPos = d;
        this.#slavePosVersion++;
        this.#syncFromSlavePos(d);
        if (this.#slaveSettleResolve && this.#slaveStart !== null && d === this.#queueIndex - this.#slaveStart) {
          const resolve = this.#slaveSettleResolve;
          this.#slaveSettleResolve = null;
          resolve();
        }
      }
    });
    ipc.onEvent("end-file", (msg) => {
      if (msg.reason === "eof") this.#handleEof(current);
      else if (msg.reason === "error") this.#handleStreamError(current, msg);
    });
    ipc.onEvent("file-loaded", () => {
      // Attach extracted audio only once the (mirrored-to) entry has actually
      // loaded: mpv drops audio-add issued before file-loaded completes.
      if (this.#slaveStart === null || this.#current !== current) return;
      if (this.#slaveSyncForPlayableId !== current.playableId) return;
      if (this.#audioAttachedFor === current.playableId) return;
      this.#attachAudioForEntry(current.playableId, true);
    });
  }

  /** Re-derive the active skip-intro prompt from candidate + position + status (spec §3.5). */
  #refreshIntro(): void {
    const active =
      this.#introCandidate !== null &&
      this.#snap.timePos < this.#introCandidate &&
      this.#snap.timePos <= 90 &&
      (this.#snap.status === "playing" || this.#snap.status === "paused")
        ? this.#introCandidate
        : null;
    if (active !== this.#snap.introEndAt) this.#setSnap({ introEndAt: active });
  }

  #handleEof(current: CurrentPlayback): void {
    if (this.#current !== current || current.eofHandled) return;
    // Slave playlist already advanced + mirrored for this EOF (pos observer
    // ran first): trailing end-file needs no relaunch, timer keeps running.
    if (
      this.#slaveStart !== null &&
      this.#slaveLastPos !== null &&
      this.#slaveStart + this.#slaveLastPos === this.#queueIndex &&
      this.#slaveSyncForPlayableId === current.playableId &&
      Date.now() - this.#slaveSyncAt < 250
    ) {
      return;
    }
    current.eofHandled = true;
    this.#clearSaveTimer();
    this.#saveProgress(current); // ~100% → marks watched

    const nextIndex = this.#queueIndex + 1;
    if (nextIndex > 0 && nextIndex < this.#queue.length) {
      const entry = this.#queue[nextIndex]!;
      const targetWatched = this.#watched.has(entry.playableId);
      const gen = this.#generation;
      const token = this.#navToken;
      this.#setSnap({ status: "ended", timePos: this.#snap.duration });
      void this.#enqueue(async () => {
        if (gen !== this.#generation || token !== this.#navToken) return;
        if (this.#queueIndex !== nextIndex - 1) return; // user moved the playhead meanwhile
        if (
          this.#slaveStart !== null &&
          this.#slaveLastPos !== null &&
          this.#slaveStart + this.#slaveLastPos > this.#queueIndex
        ) {
          return; // mpv playlist already advanced; mirror sync owns the state
        }
        const playable = this.#playables
          .listForTitle(entry.titleId)
          .find((p) => p.id === entry.playableId);
        if (!playable) {
          this.#setSnap({ status: "ended", timePos: this.#snap.duration });
          return;
        }
        const ok = await this.#playQueueIndexLocked(nextIndex, gen);
        if (ok && targetWatched) {
          this.#setSnap({
            watchedNotice: { playableId: entry.playableId, label: playable.label },
          });
        }
      });
    } else {
      this.#setSnap({
        status: "ended",
        timePos: this.#snap.duration,
        nextPlayable: null,
        queueLength: this.#queue.length,
        queueIndex: this.#queueIndex,
      });
    }
    this.#refreshIntro();
  }

  /** Mirror an mpv self-advance (OSC next/prev, playlist EOF) into queue state. */
  #syncFromSlavePos(pos: number): void {
    if (this.#slaveStart === null || !this.#current) return;
    if (this.#slaveSyncSuspended) return; // our own build inserts; reconciled after
    const qIdx = this.#slaveStart + pos;
    if (qIdx < 0 || qIdx >= this.#queue.length || qIdx === this.#queueIndex) return;
    const entry = this.#queue[qIdx]!;
    const playable = this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId);
    if (!playable) return; // dead entry: the relaunch path prunes it
    const current = this.#current;
    this.#saveProgress(current); // persist the entry mpv just left
    current.playableId = entry.playableId;
    current.titleId = entry.titleId;
    current.episodeLabel = playable.label;
    current.eofHandled = false;
    this.#queueIndex = qIdx;
    this.#slaveSyncForPlayableId = entry.playableId;
    this.#slaveSyncAt = Date.now();
    this.#persistQueue();
    const targetWatched = this.#watched.has(entry.playableId);
    this.#setSnap({
      ...this.#queueSnapFields(),
      watchedNotice: targetWatched ? { playableId: entry.playableId, label: playable.label } : null,
    });
    this.#debugLog(`slave sync queueIndex=${qIdx} playable=${entry.playableId}`);
    this.#prefetchNeighbors();
    // Best-effort early audio attach (works when the entry already loaded);
    // the file-loaded handler re-attaches reliably when it lands after us.
    this.#audioAttachedFor = null;
    this.#attachAudioForEntry(entry.playableId, false);
    void this.#buildSlavePlaylist(this.#slaveGen);
  }

  #attachAudioForEntry(playableId: number, mark: boolean): void {
    const cand = this.#freshCacheEntry(playableId)?.candidates[0];
    if (!cand?.audioUrl || !this.#current) return;
    try {
      this.#current.ipc.command("audio-add", cand.audioUrl);
      if (mark) this.#audioAttachedFor = playableId;
    } catch {}
  }

  /**
   * Swap a future playlist entry's embed url for its freshly extracted direct
   * url (remove + insert-at same pos; loadfile replace would clear the whole
   * playlist). Audio attaches via #attachAudioForEntry when it becomes current.
   */
  #upgradeSlaveEntry(playableId: number, directUrl: string): void {
    if (this.#slaveStart === null || !this.#current) return;
    const qIdx = this.#queue.findIndex((e) => e.playableId === playableId);
    if (qIdx < 0) return;
    const pos = this.#slaveEntries.indexOf(qIdx);
    if (pos < 0 || pos === this.#slaveEntries.indexOf(this.#queueIndex)) return; // not queued in mpv, or currently playing
    try {
      this.#current.ipc.command("playlist-remove", pos);
      this.#current.ipc.command("loadfile", directUrl, "insert-at", pos);
      this.#debugLog(`slave upgrade pos=${pos} playable=${playableId}`);
    } catch {}
  }

  /**
   * Url to queue for a not-yet-playing entry, without resolving anything:
   * local file when downloaded, fresh extracted direct url when cached, else
   * the episode page url itself — mpv's yt-dlp resolves the page at load.
   * Null only when externalRef is not a url (fallback: resolve candidates).
   */
  #slaveEntryUrl(playable: PlayableRow): string | null {
    const local = this.#localFileFor?.(playable.id);
    if (local) return local;
    const cached = this.#freshCacheEntry(playable.id);
    if (cached?.extracted) return cached.candidates[0]?.url ?? null;
    return /^https?:\/\//i.test(playable.externalRef) ? playable.externalRef : null;
  }

  /** Re-derive slaveEntries/slaveStart from playlist order (playable ids) after a queue mutation. */
  #slaveEntriesFromOrder(playlistPlayableIds: number[]): void {
    this.#slaveEntries = playlistPlayableIds
      .map((pid) => this.#queue.findIndex((e) => e.playableId === pid))
      .filter((i) => i >= 0);
    if (this.#slaveEntries.length > 0) this.#slaveStart = this.#slaveEntries[0]!;
    if (this.#slaveStart !== null) this.#slaveLastPos = this.#queueIndex - this.#slaveStart;
  }

  /** Build the whole queue into mpv's playlist (idempotent; no-op when already full). */
  async #buildSlavePlaylist(gen: number): Promise<void> {
    if (gen !== this.#slaveGen || !this.#current || this.#slaveStart === null) return;
    const alreadyFull =
      this.#slaveStart === 0 &&
      this.#slaveEntries.length === this.#queue.length &&
      this.#slaveEntries.every((v, i) => v === i);
    if (alreadyFull) return;
    this.#slaveSyncSuspended = true;
    try {
      for (let idx = this.#queueIndex + 1; idx < this.#queue.length; idx++) {
        await this.#ensureSlaveEntry(idx, gen, "append");
        if (gen !== this.#slaveGen || !this.#current) return;
      }
      for (let idx = this.#queueIndex - 1; idx >= 0; idx--) {
        await this.#ensureSlaveEntry(idx, gen, "insert-at");
        if (gen !== this.#slaveGen || !this.#current) return;
      }
      // Insert-at-front echoes (playlist-current-pos bumps) arrive after the
      // writes; wait for the echo matching the final expected pos before
      // unsuspending, so intermediate echoes can't false-sync. Timeout +
      // no-echo fallback trusts the expected pos.
      const expectedPos = this.#slaveStart === null ? null : this.#queueIndex - this.#slaveStart;
      if (expectedPos !== null && this.#slaveLastPos !== expectedPos) {
        const versionAtWait = this.#slavePosVersion;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 300);
          this.#slaveSettleResolve = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.#slaveSettleResolve = null;
        if (this.#slavePosVersion === versionAtWait) this.#slaveLastPos = expectedPos;
      }
    } finally {
      this.#slaveSyncSuspended = false;
      this.#slaveSettleResolve = null;
    }
    // Pos events from our own inserts were suppressed; if the user clicked
    // through mpv during the build, the final pos no longer matches — mirror it.
    if (this.#slaveReconciling || this.#slaveStart === null || this.#slaveLastPos === null) return;
    const qIdx = this.#slaveStart + this.#slaveLastPos;
    if (qIdx !== this.#queueIndex && qIdx >= 0 && qIdx < this.#queue.length) {
      this.#slaveReconciling = true;
      try {
        this.#syncFromSlavePos(this.#slaveLastPos);
      } finally {
        this.#slaveReconciling = false;
      }
    }
  }

  async #ensureSlaveEntry(idx: number, gen: number, mode: "append" | "insert-at"): Promise<void> {
    if (gen !== this.#slaveGen || this.#slaveEntries.includes(idx)) return;
    const entry = this.#queue[idx];
    if (!entry) return;
    const playable = this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId);
    if (!playable) return;
    let url = this.#slaveEntryUrl(playable);
    if (!url) {
      const candidates = await this.#resolveStreamUrls(entry.titleId, playable, false).catch(() => null);
      url = candidates?.[0]?.url ?? null;
    }
    if (gen !== this.#slaveGen || !this.#current || !url) return;
    if (mode === "append") {
      this.#current.ipc.command("loadfile", url, "append");
      this.#slaveEntries.push(idx);
    } else {
      if (this.#slaveStart !== null) this.#slaveStart--;
      this.#current.ipc.command("loadfile", url, "insert-at", 0);
      this.#slaveEntries.unshift(idx);
    }
    this.#debugLog(`slave ${mode} queueIndex=${idx} playable=${entry.playableId}`);
  }

  /** Stream died after a successful load: save progress, surface a clear error, clean up. */
  #handleStreamError(current: CurrentPlayback, msg: Record<string, unknown>): void {
    if (this.#current !== current) return; // startup phase — the launch race handles it
    this.#saveProgress(current);
    this.#clearSaveTimer();
    this.#introCandidate = null;
    this.#current = null;
    current.ipc.close();
    void this.#terminate(current.handle);
    if (this.#slaveStart !== null && !this.#streamErrorRetried.has(current.playableId)) {
      // Mid-playback stream death inside a slave session (flaky embed/extraction):
      // relaunch this entry once with candidate rotation instead of surfacing error.
      this.#streamErrorRetried.add(current.playableId);
      this.#debugLog(`stream error retry-once playable=${current.playableId}`);
      const gen = this.#generation;
      const atIndex = this.#queueIndex;
      void this.#enqueue(async () => {
        if (gen === this.#generation) await this.#playQueueIndexLocked(atIndex, gen);
      });
      return;
    }
    const detail = typeof msg.error === "string" && msg.error ? msg.error : "the stream failed";
    this.#setSnap({ status: "error", error: `Playback error: ${detail}`, introEndAt: null });
  }

  #onExternalExit(current: CurrentPlayback): void {
    if (this.#current !== current) return;
    this.#clearSaveTimer();
    this.#introCandidate = null;
    current.ipc.close();
    this.#current = null;
    // Real mpv exits at EOF (no --keep-open): the ended snapshot + nextPlayable
    // must survive process exit so Up Next can act on it.
    if (current.eofHandled && this.#snap.status === "ended") {
      this.#emit();
      return;
    }
    this.#saveProgress(current);
    const volume = this.#snap.volume;
    this.#snap = { ...idleSnapshot(volume), ...this.#queueSnapFields() };
    this.#emit();
  }

  async #stopLocked(): Promise<void> {
    this.#slaveGen++;
    this.#slaveStart = null;
    this.#slaveEntries = [];
    this.#slaveLastPos = null;
    this.#slaveSyncForPlayableId = null;
    this.#slaveSyncSuspended = false;
    this.#slaveReconciling = false;
    this.#slaveSettleResolve = null;
    this.#audioAttachedFor = null;
    this.#introCandidate = null;
    const current = this.#current;
    if (!current) {
      if (this.#snap.status !== "idle") {
        const volume = this.#snap.volume;
        this.#snap = { ...idleSnapshot(volume), ...this.#queueSnapFields() };
        this.#emit();
      }
      return;
    }
    this.#saveProgress(current);
    this.#clearSaveTimer();
    this.#current = null;
    try {
      current.ipc.command("quit");
    } catch {}
    // Close our end first: a peer that ignores `quit` must not block the exit wait.
    current.ipc.close();
    const exited = await this.#waitExitBounded(current.handle, 1_000);
    if (!exited) await this.#terminate(current.handle);
    const volume = this.#snap.volume;
    this.#snap = { ...idleSnapshot(volume), ...this.#queueSnapFields() };
    this.#emit();
  }

  /** Resolve true if the handle exits within `ms`, false on timeout. Never hangs forever. */
  async #waitExitBounded(handle: MpvHandle, ms: number): Promise<boolean> {
    return Promise.race([
      handle.waitExit().then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
    ]);
  }

  /** SIGTERM → bounded wait → SIGKILL → bounded wait. Always returns in ~2s max. */
  async #terminate(handle: MpvHandle): Promise<void> {
    handle.kill("SIGTERM");
    if (await this.#waitExitBounded(handle, 1_000)) return;
    handle.kill("SIGKILL");
    await this.#waitExitBounded(handle, 1_000);
  }

  /**
   * Cached playables for a title; when none are cached yet (e.g. Enter on a fresh
   * feed/watchlist card), fetch via the provider refs and cache them first.
   * Returns [] when there is no ref or the fetch yields nothing.
   */
  async #ensurePlayables(titleId: number): Promise<PlayableRow[]> {
    const cached = this.#playables.listForTitle(titleId);
    if (cached.length > 0) return cached;
    const refs = this.#refs.listForTitle(titleId);
    const ref = refs.find((r) => r.manual) ?? refs[0];
    if (!ref) return cached;
    const eps = await this.#aggregator.playablesFor(ref.provider, ref.externalId).catch(() => []);
    if (eps.length > 0) this.#playables.replaceForTitle(titleId, ref.provider, eps);
    return this.#playables.listForTitle(titleId);
  }

  async #resolveCandidates(titleId: number, playable: PlayableRow): Promise<ResolvedCandidate[]> {
    return this.#resolveStreamUrls(titleId, playable, false);
  }

  #freshCacheEntry(playableId: number): ResolveCacheEntry | null {
    const hit = this.#resolveCache.get(playableId);
    if (!hit) return null;
    if (Date.now() - hit.resolvedAt >= 45 * 60_000) return null;
    // LRU touch
    this.#resolveCache.delete(playableId);
    this.#resolveCache.set(playableId, hit);
    return hit;
  }

  #storeResolved(playableId: number, candidates: ResolvedCandidate[], extracted: boolean): void {
    this.#resolveCache.delete(playableId);
    this.#resolveCache.set(playableId, { candidates, extracted, extractionTried: extracted, resolvedAt: Date.now() });
    while (this.#resolveCache.size > 5) {
      const oldest = this.#resolveCache.keys().next().value!;
      this.#resolveCache.delete(oldest);
    }
  }

  #debugLog(message: string): void {
    if (!this.#debugLogPath) return;
    try {
      appendFileSync(this.#debugLogPath, `[${new Date().toISOString()}] ${message}\n`);
    } catch {}
  }

  async #resolveStreamUrls(titleId: number, playable: PlayableRow, forceFresh: boolean): Promise<ResolvedCandidate[]> {
    const local = this.#localFileFor?.(playable.id);
    if (local) return [{ url: local }];
    if (!forceFresh) {
      const cached = this.#freshCacheEntry(playable.id);
      if (cached) {
        this.#debugLog(`resolve cache-hit playable=${playable.id} urls=${cached.candidates.length} extracted=${cached.extracted}`);
        return cached.candidates;
      }
      const inflight = this.#resolveInflight.get(playable.id);
      if (inflight) {
        this.#debugLog(`resolve inflight-join playable=${playable.id}`);
        return inflight;
      }
    }
    const refs = this.#refs.listForTitle(titleId);
    const ref = refs.find((r) => r.manual) ?? refs[0];
    if (!ref) {
      this.#debugLog(`resolve no-ref title=${titleId} playable=${playable.id}`);
      return [];
    }
    const startedAt = Date.now();
    this.#debugLog(`resolve start playable=${playable.id} forceFresh=${forceFresh}`);
    const task = (async () => {
      const streams = await this.#aggregator.resolveFor(ref.provider, playable.externalRef);
      return streams.map((s) => ({ url: s.url })).filter((c) => c.url.length > 0);
    })();
    this.#resolveInflight.set(playable.id, task);
    try {
      const candidates = await task;
      if (candidates.length > 0) this.#storeResolved(playable.id, candidates, false);
      this.#debugLog(`resolve ok playable=${playable.id} urls=${candidates.length} ms=${Date.now() - startedAt}`);
      return candidates;
    } catch (cause) {
      this.#debugLog(`resolve error playable=${playable.id} ms=${Date.now() - startedAt} ${cause instanceof Error ? cause.message : String(cause)}`);
      throw cause;
    } finally {
      if (this.#resolveInflight.get(playable.id) === task) this.#resolveInflight.delete(playable.id);
    }
  }

  /**
   * Background warm-up for a queue neighbor. Always page-resolves (cheap,
   * long-lived embed urls); with `extract`, also runs yt-dlp extraction so
   * the launch needs no mpv-side extraction. Extraction is only requested
   * near the need point (≥80% tick) because extracted signed urls expire.
   * Any failure leaves the embed candidates cached as the fallback.
   */
  async #prefetchIdle(titleId: number, playable: PlayableRow, extract: boolean): Promise<void> {
    try {
      if (this.#localFileFor?.(playable.id)) return;
      const entry = this.#freshCacheEntry(playable.id);
      if (entry?.extracted) return;
      if (this.#resolveInflight.has(playable.id) || this.#extractInflight.has(playable.id)) return;
      this.#debugLog(`prefetch start playable=${playable.id} extract=${extract}`);
      const candidates = await this.#resolveStreamUrls(titleId, playable, false).catch(() => null);
      if (!candidates?.length || !extract) return;
      const stored = this.#freshCacheEntry(playable.id);
      if (!stored || stored.extracted || stored.extractionTried) return;
      this.#extractInflight.add(playable.id);
      try {
        for (const cand of candidates.slice(0, 2)) {
          const startedAt = Date.now();
          const direct = await this.#extractDirectUrls(cand.url).catch(() => null);
          if (direct?.length) {
            this.#storeResolved(playable.id, direct, true);
            this.#upgradeSlaveEntry(playable.id, direct[0]!.url);
            this.#debugLog(`extract ok playable=${playable.id} ms=${Date.now() - startedAt} audio=${direct[0]?.audioUrl ? "yes" : "no"}`);
            return;
          }
          this.#debugLog(`extract miss playable=${playable.id} ms=${Date.now() - startedAt}`);
        }
        const current = this.#resolveCache.get(playable.id);
        if (current) current.extractionTried = true;
        this.#debugLog(`extract failed playable=${playable.id} (embed fallback)`);
      } finally {
        this.#extractInflight.delete(playable.id);
      }
    } catch {
      // Prefetch is best-effort background work; never surface failures here.
    }
  }

  #prefetchNeighbors(): void {
    for (const idx of [this.#queueIndex - 1, this.#queueIndex + 1]) {
      const entry = this.#queue[idx];
      if (!entry) continue;
      const playable = this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId);
      if (playable) void this.#prefetchIdle(entry.titleId, playable, false);
    }
  }

  #prefetchNextEntry(extract = false): void {
    if (!this.#current) return;
    const entry = this.#queue[this.#queueIndex + 1];
    if (!entry) return;
    const playable = this.#playables.listForTitle(entry.titleId).find((p) => p.id === entry.playableId);
    if (playable) void this.#prefetchIdle(entry.titleId, playable, extract);
  }

  #resumeSecFor(titleId: number, playableId: number): number {
    const progress = this.#progress.getByTitle(titleId);
    return progress && progress.playableId === playableId ? progress.positionSec : 0;
  }

  #startSaveTimer(): void {
    this.#clearSaveTimer();
    this.#saveTimer = setInterval(() => {
      if (this.#current) this.#saveProgress(this.#current);
    }, this.#saveIntervalMs);
  }

  #clearSaveTimer(): void {
    if (this.#saveTimer) {
      clearInterval(this.#saveTimer);
      this.#saveTimer = null;
    }
  }

  #saveProgress(current: CurrentPlayback): void {
    try {
      const { duration, timePos } = this.#snap;
      if (duration <= 0) return;
      const pct = (timePos / duration) * 100;
      const settings = this.#settings.get();
      if (pct >= settings.prefetchAtPct) {
        this.#streamErrorRetried.delete(current.playableId); // played through: re-arm stream-error retry
        // Retry until extracted/cached: #prefetchIdle no-ops while a resolve
        // is fresh or in flight, so failed attempts retry on the next save
        // tick instead of being marked done forever (transient challenge /
        // timeout failures). Extraction (yt-dlp) runs only from this
        // prefetchAtPct path, close enough to the need point that signed
        // urls stay valid.
        this.#prefetchNextEntry(true);
      }
      if (pct >= settings.watchedAtPct) {
        this.#watched.mark(current.titleId, current.playableId);
        this.#progress.deleteForPlayable(current.playableId);
      } else {
        this.#progress.upsert(current.titleId, current.playableId, timePos, duration);
      }
    } catch {
      // Persistence failures (DB locked/full, FK race) degrade to a missed save —
      // never crash the TUI from a timer/socket callback and orphan mpv.
    }
  }

  #setSnap(patch: Partial<PlaybackSnapshot>): void {
    this.#snap = { ...this.#snap, ...patch };
    this.#emit();
  }

  #emit(): void {
    const snap = this.snapshot();
    for (const cb of this.#listeners) cb(snap);
  }
}

/** Extract direct media urls via yt-dlp (`bv*+ba/b`): one muxed line, or video+audio lines for split formats. */
async function defaultExtractDirectUrls(url: string): Promise<ResolvedCandidate[] | null> {
  try {
    const proc = Bun.spawn(["yt-dlp", "-g", "-f", "bv*+ba/b", "--no-warnings", "--", url], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 25_000,
    });
    const text = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) return null;
    const lines = text.split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
    if (lines.length === 0) return null;
    return lines.length === 1 ? [{ url: lines[0]! }] : [{ url: lines[0]!, audioUrl: lines[1]! }];
  } catch {
    return null;
  }
}

function defaultLauncher(mpvPath: string): MpvLauncher {
  return {
    async launch(args) {
      const argv = [
        mpvPath,
        `--input-ipc-server=${args.ipcSocket}`,
        ...(args.startSec !== undefined && args.startSec > 0 ? [`--start=${args.startSec}`] : []),
        ...(args.title ? [`--title=${args.title}`] : []),
        args.url,
      ];
      const proc = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
      return {
        waitExit: () => proc.exited,
        kill: (signal) => {
          try {
            proc.kill(signal as "SIGTERM");
          } catch {}
        },
      };
    },
  };
}
