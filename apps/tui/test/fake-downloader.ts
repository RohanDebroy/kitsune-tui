import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface FakeSpawnArgs {
  url: string;
  template: string;
  logPath: string;
}

export interface FakeBehavior {
  failAfterTicks?: number;
  totalTicks?: number;
  wedged?: boolean;
  /** Complete via separate audio+video fragments + [Merger] line, like real yt-dlp format merging. */
  merge?: boolean;
}

interface FakeProc {
  pid: number;
  args: FakeSpawnArgs;
  alive: boolean;
  stopped: boolean;
  wedged: boolean;
  merge: boolean;
  ticks: number;
  totalTicks: number;
  timer: ReturnType<typeof setInterval> | null;
}

/**
 * In-process fake yt-dlp: appends progress lines to the log file, writes the final
 * file at completion, honours SIGSTOP/SIGCONT/SIGTERM/SIGKILL against a pid registry.
 */
export class FakeDownloader {
  spawns: (FakeSpawnArgs & { pid: number })[] = [];
  signals: { pid: number; signal: string }[] = [];
  #procs = new Map<number, FakeProc>();
  #nextPid = 1000;

  constructor(private readonly behaviorFor?: (spawnIndex: number) => FakeBehavior) {}

  spawn = (args: FakeSpawnArgs): { pid: number } => {
    const pid = ++this.#nextPid;
    const behavior = this.behaviorFor?.(this.spawns.length) ?? {};
    this.spawns.push({ ...args, pid });
    mkdirSync(dirname(args.logPath), { recursive: true });
    writeFileSync(args.logPath, "");
    const proc: FakeProc = {
      pid,
      args,
      alive: true,
      stopped: false,
      wedged: behavior.wedged ?? false,
      merge: behavior.merge ?? false,
      ticks: 0,
      totalTicks: behavior.totalTicks ?? 10,
      timer: null,
    };
    this.#procs.set(pid, proc);
    proc.timer = setInterval(() => this.#tick(proc, behavior), 20);
    return { pid };
  };

  pidAlive = (pid: number): boolean => this.#procs.get(pid)?.alive ?? this.#foreignAlive.has(pid);

  /** Command line for identity checks: spawned procs are yt-dlp; registerForeign simulates pid reuse. */
  commandFor = (pid: number): string | null => {
    const foreign = this.#foreign.get(pid);
    if (foreign !== undefined) return this.#foreignAlive.has(pid) ? foreign : null;
    const proc = this.#procs.get(pid);
    return proc?.alive ? `yt-dlp --impersonate chrome -c -o ${proc.args.template} ${proc.args.url}` : null;
  };

  #foreign = new Map<number, string>();
  #foreignAlive = new Set<number>();

  registerForeign(pid: number, command: string): void {
    this.#foreign.set(pid, command);
    this.#foreignAlive.add(pid);
  }

  signalProcess = (pid: number, signal: string): void => {
    this.signals.push({ pid, signal });
    const proc = this.#procs.get(pid);
    if (!proc || !proc.alive) return;
    if (signal === "SIGSTOP") proc.stopped = true;
    else if (signal === "SIGCONT") proc.stopped = false;
    else if (signal === "SIGTERM") {
      if (proc.wedged) return;
      this.#die(proc);
    } else if (signal === "SIGKILL") {
      this.#die(proc);
    }
  };

  signalsFor(pid: number): string[] {
    return this.signals.filter((s) => s.pid === pid).map((s) => s.signal);
  }

  finishNow(pid: number): void {
    const proc = this.#procs.get(pid);
    if (!proc?.alive) return;
    this.#complete(proc);
  }

  liveHandles(): number {
    return [...this.#procs.values()].filter((p) => p.alive).length;
  }

  proc(pid: number): FakeProc | undefined {
    return this.#procs.get(pid);
  }

  #tick(proc: FakeProc, behavior: FakeBehavior): void {
    if (!proc.alive || proc.stopped) return;
    proc.ticks++;
    if (behavior.failAfterTicks !== undefined && proc.ticks >= behavior.failAfterTicks) {
      appendFileSync(proc.args.logPath, "ERROR: HTTP Error 403: Forbidden\n");
      // Real yt-dlp leaves .part + .ytdl behind on failure.
      const finalPath = proc.args.template.replace("%(ext)s", "mp4");
      writeFileSync(`${finalPath}.part`, new Uint8Array(64));
      writeFileSync(`${finalPath}.ytdl`, "{}");
      this.#die(proc);
      return;
    }
    const pct = Math.min(100, (proc.ticks / proc.totalTicks) * 100);
    // Real yt-dlp separates progress updates with \r, not \n — mirror that.
    appendFileSync(
      proc.args.logPath,
      `[download]  ${pct.toFixed(1)}% of ~   10.00MiB at    5.00MiB/s ETA 00:02\r`,
    );
    if (proc.ticks >= proc.totalTicks) this.#complete(proc);
  }

  #complete(proc: FakeProc): void {
    const finalPath = proc.args.template.replace("%(ext)s", "mp4");
    mkdirSync(dirname(finalPath), { recursive: true });
    if (proc.merge) {
      const base = finalPath.replace(/\.mp4$/, "");
      const fragV = `${base}.f137.mp4`;
      const fragA = `${base}.f140.m4a`;
      writeFileSync(fragV, new Uint8Array(512).fill(3));
      writeFileSync(fragA, new Uint8Array(256).fill(4));
      appendFileSync(proc.args.logPath, `[download] Destination: ${fragV}\n[download] Destination: ${fragA}\n`);
      writeFileSync(finalPath, new Uint8Array(1024).fill(9));
      appendFileSync(proc.args.logPath, `[Merger] Merging formats into "${finalPath}"\n`);
      try { unlinkSync(fragV); } catch {}
      try { unlinkSync(fragA); } catch {}
      this.#die(proc);
      return;
    }
    writeFileSync(finalPath, new Uint8Array(1024).fill(9));
    appendFileSync(proc.args.logPath, `[download] Destination: ${finalPath}\n[download] 100% of    10.00MiB in 00:02\n`);
    this.#die(proc);
  }

  #die(proc: FakeProc): void {
    if (!proc.alive) return;
    proc.alive = false;
    if (proc.timer) clearInterval(proc.timer);
  }
}
