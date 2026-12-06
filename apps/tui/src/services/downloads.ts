/** Download queue service (spec §7.2): detached yt-dlp pool, log-tail progress, pause/cancel/retry, reconcile-ready pids. */

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Aggregator } from "@tui-stream/core";
import type {
  DownloadRepo,
  DownloadRow,
  PlayableRepo,
  PlayableRow,
  ProviderRefRepo,
  SettingsRepo,
  TitleRepo,
} from "@tui-stream/storage";

export interface DownloadLiveProgress {
  id: number;
  pct: number | null;
  bytesDone: number;
  bytesTotal: number;
  speed: string | null;
  eta: string | null;
}

export interface DownloadSpawner {
  spawn(args: { url: string; template: string; logPath: string }): { pid: number };
}

type Listener = (rows: ReturnType<DownloadRepo["list"]>, live: Map<number, DownloadLiveProgress>) => void;

interface Job {
  id: number;
  pid: number | null;
  logPath: string;
  templateBase: string;
  cancelled: boolean;
  detached: boolean;
  lastDbWrite: number;
  promise: Promise<void> | null;
}

const UNIT = (u: string): number =>
  ({ B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 })[u] ?? 1;

function parseProgressLine(line: string): { pct: number; total: number; speed: string | null; eta: string | null } | null {
  const m = line.match(/\[download\]\s+(\d+(?:\.\d+)?)% of ~?\s*([\d.]+)\s*([KMGT]?iB)(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/);
  if (!m) return null;
  return {
    pct: Number(m[1]),
    total: Math.round(Number(m[2]) * UNIT(m[3]!)),
    speed: m[4] ?? null,
    eta: m[5] ?? null,
  };
}

function sanitizeTitle(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim() || "title";
}

function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

const defaultSpawner: DownloadSpawner = {
  spawn({ url, template, logPath }) {
    mkdirSync(dirname(logPath), { recursive: true });
    const fd = openSync(logPath, "a");
    const proc = Bun.spawn(["yt-dlp", "--impersonate", "chrome", "-c", "-o", template, url], {
      detached: true,
      stdout: fd,
      stderr: fd,
    });
    try {
      closeSync(fd);
    } catch {}
    (proc as unknown as { unref?: () => void }).unref?.();
    return { pid: proc.pid };
  },
};

export class DownloadService {
  readonly #aggregator: Aggregator;
  readonly #titles: TitleRepo;
  readonly #refs: ProviderRefRepo;
  readonly #playables: PlayableRepo;
  readonly #downloads: DownloadRepo;
  readonly #settings: SettingsRepo;
  readonly #spawner: DownloadSpawner;
  readonly #signalProcess: (pid: number, signal: string) => void;
  readonly #pidAlive: (pid: number) => boolean;
  readonly #logDir: string;
  readonly #pollMs: number;
  readonly #concurrency: number;

  readonly #jobs = new Map<number, Job>();
  readonly #live = new Map<number, DownloadLiveProgress>();
  readonly #listeners = new Set<Listener>();
  #chain: Promise<void> = Promise.resolve();
  #stopped = false;

  constructor(deps: {
    aggregator: Aggregator;
    titles: TitleRepo;
    refs: ProviderRefRepo;
    playables: PlayableRepo;
    downloads: DownloadRepo;
    settings: SettingsRepo;
    spawner?: DownloadSpawner;
    signalProcess?: (pid: number, signal: string) => void;
    pidAlive?: (pid: number) => boolean;
    logDir?: string;
    pollMs?: number;
    concurrency?: number;
  }) {
    this.#aggregator = deps.aggregator;
    this.#titles = deps.titles;
    this.#refs = deps.refs;
    this.#playables = deps.playables;
    this.#downloads = deps.downloads;
    this.#settings = deps.settings;
    this.#spawner = deps.spawner ?? defaultSpawner;
    this.#signalProcess =
      deps.signalProcess ??
      ((pid, signal) => {
        try {
          process.kill(pid, signal as Parameters<typeof process.kill>[1]);
        } catch {}
      });
    this.#pidAlive =
      deps.pidAlive ??
      ((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      });
    this.#logDir = deps.logDir ?? join(homedir(), ".cache", "tui-stream", "download-logs");
    this.#pollMs = deps.pollMs ?? 250;
    this.#concurrency = deps.concurrency ?? 2;
  }

  subscribe(cb: Listener): () => void {
    this.#listeners.add(cb);
    cb(this.list(), new Map(this.#live));
    return () => {
      this.#listeners.delete(cb);
    };
  }

  list(): ReturnType<DownloadRepo["list"]> {
    return this.#downloads.list();
  }

  liveProgress(id: number): DownloadLiveProgress | null {
    return this.#live.get(id) ?? null;
  }

  async enqueue(titleId: number, playableId: number): Promise<number> {
    const row = this.#downloads.enqueue(titleId, playableId);
    this.#stopped = false;
    this.#emit();
    void this.#pump();
    return row.id;
  }

  async enqueueMany(titleId: number, playableIds: number[]): Promise<number[]> {
    const ids: number[] = [];
    for (const pid of playableIds) ids.push(await this.enqueue(titleId, pid));
    return ids;
  }

  pause(id: number): void {
    const job = this.#jobs.get(id);
    if (job?.pid) this.#signalProcess(job.pid, "SIGSTOP");
    this.#downloads.update(id, { status: "paused" });
    this.#emit();
  }

  async resume(id: number): Promise<void> {
    const row = this.#downloads.get(id);
    if (!row || row.status !== "paused") return;
    const job = this.#jobs.get(id);
    if (job?.pid) {
      this.#signalProcess(job.pid, "SIGCONT");
      this.#downloads.update(id, { status: "downloading" });
      if (!job.promise) this.#trackMonitor(job, true); // paused-external shell: start monitoring now
    } else {
      this.#downloads.update(id, { status: "queued" });
      this.#stopped = false;
      void this.#pump();
    }
    this.#emit();
  }

  async cancel(id: number): Promise<void> {
    const existing = this.#downloads.get(id);
    if (!existing || existing.status === "done" || existing.status === "failed") return;
    const job = this.#jobs.get(id);
    if (job) {
      job.cancelled = true;
      if (job.pid) await this.#terminatePid(job.pid);
      await job.promise?.catch(() => {});
      this.#jobs.delete(id);
      this.#live.delete(id);
    }
    this.#downloads.update(id, { status: "cancelled", pid: null });
    this.#emit();
    void this.#pump();
  }

  async retry(id: number): Promise<void> {
    const row = this.#downloads.get(id);
    if (!row || (row.status !== "failed" && row.status !== "cancelled")) return;
    this.#downloads.update(id, { status: "queued", error: null, pid: null });
    this.#stopped = false;
    this.#emit();
    void this.#pump();
  }

  move(id: number, dir: 1 | -1): void {
    this.#downloads.move(id, dir);
    this.#emit();
  }

  clearDone(): void {
    this.#downloads.clearDone();
    this.#emit();
  }

  localFileFor(playableId: number): string | null {
    return this.#downloads.donePathForPlayable(playableId);
  }

  /** Terminate active downloads and requeue them (quit "stop" mode). */
  async stopAll(): Promise<void> {
    this.#stopped = true;
    const jobs = [...this.#jobs.values()];
    for (const job of jobs) {
      job.cancelled = true;
      if (job.pid) await this.#terminatePid(job.pid);
    }
    await Promise.all(jobs.map((j) => j.promise?.catch(() => {})));
    for (const job of jobs) {
      const live = this.#live.get(job.id);
      this.#downloads.update(job.id, {
        status: "queued",
        pid: null,
        ...(live ? { bytesDone: live.bytesDone, bytesTotal: live.bytesTotal } : {}),
      });
      this.#live.delete(job.id);
    }
    this.#jobs.clear();
    this.#emit();
  }

  /** Leave detached yt-dlp processes running (quit "continue" mode); stop polling only. */
  detachAll(): void {
    this.#stopped = true;
    for (const job of this.#jobs.values()) job.detached = true;
    this.#jobs.clear();
    this.#live.clear();
  }

  /**
   * Relaunch reconciliation: reattach to still-running detached jobs (they hold
   * pool slots), finalize dead ones from log/file state, requeue the rest.
   * Any failure falls back to stop+requeue for that row.
   */
  async reconcileOnStartup(): Promise<void> {
    this.#stopped = false;
    for (const row of this.#downloads.list()) {
      try {
        if (row.status === "downloading") {
          const logPath = this.#logPathFor(row.id);
          if (row.pid && this.#pidAlive(row.pid)) {
            this.#attachExternal(row, logPath);
          } else {
            const probe: Job = {
              id: row.id, pid: row.pid, logPath, templateBase: this.#templateBaseFor(row),
              cancelled: false, detached: false, lastDbWrite: 0, promise: null,
            };
            if (!this.#finalize(probe)) {
              this.#downloads.update(row.id, { status: "queued", pid: null });
            }
          }
        } else if (row.status === "paused") {
          if (row.pid && this.#pidAlive(row.pid)) {
            this.#jobs.set(row.id, {
              id: row.id, pid: row.pid, logPath: this.#logPathFor(row.id), templateBase: this.#templateBaseFor(row),
              cancelled: false, detached: false, lastDbWrite: 0, promise: null,
            });
          } else {
            this.#downloads.update(row.id, { status: "queued", pid: null });
          }
        }
      } catch {
        try {
          if (row.pid) this.#signalProcess(row.pid, "SIGTERM");
        } catch {}
        this.#downloads.update(row.id, { status: "queued", pid: null });
      }
    }
    this.#emit();
    void this.#pump();
  }

  #logPathFor(id: number): string {
    return join(this.#logDir, `${id}.log`);
  }

  #templateBaseFor(row: DownloadRow): string {
    const downloadDir = expandHome(this.#settings.get().downloadDir);
    const title = this.#titles.get(row.titleId);
    const playable = this.#playables.listForTitle(row.titleId).find((p) => p.id === row.playableId);
    const name = sanitizeTitle(title?.name ?? "title");
    return join(downloadDir, `${name} EP${playable?.label ?? "?"}`);
  }

  #attachExternal(row: DownloadRow, logPath: string): void {
    if (this.#jobs.has(row.id)) return;
    const job: Job = {
      id: row.id,
      pid: row.pid,
      logPath,
      templateBase: this.#templateBaseFor(row),
      cancelled: false,
      detached: false,
      lastDbWrite: 0,
      promise: null,
    };
    this.#jobs.set(row.id, job);
    this.#trackMonitor(job, true);
  }

  /** Run the monitor for an externally-spawned job; on failure requeue (pump respawns with -c). */
  #trackMonitor(job: Job, requeueOnFail: boolean): void {
    job.promise = (async () => {
      const outcome = await this.#monitor(job);
      if (outcome === "failed" && requeueOnFail) {
        this.#downloads.update(job.id, { status: "queued", pid: null });
      }
    })().finally(() => {
      this.#jobs.delete(job.id);
      this.#live.delete(job.id);
      this.#emit();
      void this.#pump();
    });
  }

  // ---- internals ----

  #enqueueOp<T>(op: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(op, op);
    this.#chain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  #pump(): Promise<void> {
    return this.#enqueueOp(async () => {
      if (this.#stopped) return;
      while (this.#jobs.size < this.#concurrency) {
        const next = this.#downloads.list().find((r) => r.status === "queued");
        if (!next) return;
        await this.#startJob(next.id);
      }
    });
  }

  async #startJob(id: number): Promise<void> {
    if (this.#jobs.has(id)) return;
    const row = this.#downloads.get(id);
    if (!row) return;
    const title = this.#titles.get(row.titleId);
    if (!title) {
      this.#downloads.update(id, { status: "failed", error: "Unknown title" });
      return;
    }
    const job: Job = {
      id,
      pid: null,
      logPath: join(this.#logDir, `${id}.log`),
      templateBase: "",
      cancelled: false,
      detached: false,
      lastDbWrite: 0,
      promise: null,
    };
    this.#jobs.set(id, job);
    // Claim the row synchronously: without this, the pump loop would re-start the
    // same queued row repeatedly while resolve/spawn are still in flight.
    this.#downloads.update(id, { status: "downloading" });
    job.promise = this.#runJob(job, row.titleId, row.playableId, title.name).finally(() => {
      this.#jobs.delete(id);
      this.#live.delete(id);
      this.#emit();
      void this.#pump();
    });
  }

  async #runJob(job: Job, titleId: number, playableId: number, titleName: string): Promise<void> {
    const playable = this.#playableOf(titleId, playableId);
    if (!playable) {
      this.#downloads.update(job.id, { status: "failed", error: "Unknown episode" });
      return;
    }
    const downloadDir = expandHome(this.#settings.get().downloadDir);
    mkdirSync(downloadDir, { recursive: true });
    mkdirSync(this.#logDir, { recursive: true });
    job.templateBase = join(downloadDir, `${sanitizeTitle(titleName)} EP${playable.label}`);
    const template = `${job.templateBase}.%(ext)s`;

    const candidates = await this.#resolveCandidates(titleId, playable).catch(() => [] as string[]);
    if (job.cancelled) return;
    const fresh = this.#downloads.get(job.id);
    if (!fresh || fresh.status === "cancelled" || fresh.status === "paused") return;
    if (candidates.length === 0) {
      this.#downloads.update(job.id, { status: "failed", error: "No playable sources found", pid: null });
      return;
    }

    for (const url of candidates) {
      if (job.cancelled || job.detached) return;
      const { pid } = this.#spawner.spawn({ url, template, logPath: job.logPath });
      job.pid = pid;
      this.#downloads.update(job.id, { status: "downloading", pid, error: null });
      this.#emit();
      const outcome = await this.#monitor(job);
      if (outcome === "cancelled" || outcome === "detached") return;
      if (outcome === "done") return;
      // candidate failed: clean its partials before trying the next source
      this.#cleanupPartials(job.templateBase);
      job.pid = null;
    }

    const tail = this.#readLog(job.logPath);
    const lastError = tail.split("\n").filter((l) => l.trim().length > 0).at(-1) ?? "Download failed";
    this.#downloads.update(job.id, { status: "failed", error: lastError.slice(0, 300), pid: null });
    this.#emit();
  }

  /** Poll the log tail + pid liveness until done / failed / cancelled / detached. */
  async #monitor(job: Job): Promise<"done" | "failed" | "cancelled" | "detached"> {
    for (;;) {
      await new Promise((r) => setTimeout(r, this.#pollMs));
      if (job.detached) return "detached";
      if (job.cancelled) return "cancelled";
      const progress = this.#parseLastProgress(job.logPath, job.id);
      if (progress) {
        // yt-dlp size estimates fluctuate wildly on HLS (0.0% of ~4GiB) — never let
        // bytes_done regress below what we already persisted.
        const prevDone = this.#downloads.get(job.id)?.bytesDone ?? 0;
        if (progress.bytesDone < prevDone) progress.bytesDone = prevDone;
        this.#live.set(job.id, progress);
        const now = Date.now();
        if (now - job.lastDbWrite >= 500) {
          job.lastDbWrite = now;
          this.#downloads.update(job.id, { bytesDone: progress.bytesDone, bytesTotal: progress.bytesTotal });
        }
        this.#emit();
      }
      if (job.pid === null || !this.#pidAlive(job.pid)) {
        return this.#finalize(job) ? "done" : "failed";
      }
    }
  }

  #finalize(job: Job): boolean {
    const logText = this.#readLog(job.logPath);
    const dest = this.#destinationFromLog(logText) ?? this.#globFinalFile(job.templateBase);
    if (dest) {
      try {
        const size = statSync(dest).size;
        if (size > 0) {
          this.#downloads.update(job.id, { status: "done", path: dest, pid: null, bytesDone: size, bytesTotal: size, error: null });
          this.#live.delete(job.id);
          this.#emit();
          return true;
        }
      } catch {}
    }
    return false;
  }

  async #terminatePid(pid: number): Promise<void> {
    this.#signalProcess(pid, "SIGTERM");
    if (await this.#waitPidDead(pid, 1_000)) return;
    this.#signalProcess(pid, "SIGKILL");
    await this.#waitPidDead(pid, 1_000);
  }

  async #waitPidDead(pid: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (!this.#pidAlive(pid)) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return !this.#pidAlive(pid);
  }

  async #resolveCandidates(titleId: number, playable: PlayableRow): Promise<string[]> {
    const refs = this.#refs.listForTitle(titleId);
    const ref = refs.find((r) => r.manual) ?? refs[0];
    if (!ref) return [];
    const streams = await this.#aggregator.resolveFor(ref.provider, playable.externalRef);
    return streams.map((s) => s.url).filter((u) => u.length > 0);
  }

  #playableOf(titleId: number, playableId: number): PlayableRow | null {
    return this.#playables.listForTitle(titleId).find((p) => p.id === playableId) ?? null;
  }

  #readLog(path: string): string {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  }

  #parseLastProgress(logPath: string, id: number): DownloadLiveProgress | null {
    // yt-dlp separates progress updates with \r (not \n) — split on both.
    const tail = this.#readLog(logPath).slice(-16_384);
    const lines = tail.split(/[\r\n]+/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const parsed = parseProgressLine(lines[i]!);
      if (parsed) {
        return {
          id,
          pct: parsed.pct,
          bytesDone: Math.round((parsed.pct / 100) * parsed.total),
          bytesTotal: parsed.total,
          speed: parsed.speed,
          eta: parsed.eta,
        };
      }
    }
    return null;
  }

  #destinationFromLog(logText: string): string | null {
    const matches = [...logText.matchAll(/\[download\] Destination: (.+)$/gm)];
    const last = matches.at(-1);
    return last ? last[1]!.trim() : null;
  }

  #globFinalFile(templateBase: string): string | null {
    try {
      const dir = dirname(templateBase);
      const base = basename(templateBase);
      const candidates = readdirSync(dir)
        .filter((f) => f.startsWith(`${base}.`) && !f.includes(".part"))
        .map((f) => join(dir, f))
        .filter((f) => {
          try {
            return statSync(f).size > 0;
          } catch {
            return false;
          }
        })
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
      return candidates[0] ?? null;
    } catch {
      return null;
    }
  }

  #cleanupPartials(templateBase: string): void {
    try {
      const dir = dirname(templateBase);
      const base = basename(templateBase);
      for (const f of readdirSync(dir)) {
        if (f.startsWith(`${base}.`) && f.includes(".part")) {
          try {
            unlinkSync(join(dir, f));
          } catch {}
        }
      }
    } catch {}
  }

  #emit(): void {
    const rows = this.#downloads.list();
    const live = new Map(this.#live);
    for (const cb of this.#listeners) cb(rows, live);
  }
}
