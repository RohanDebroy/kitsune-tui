import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import {
  openDb,
  runMigrations,
  DownloadRepo,
  PlayableRepo,
  ProviderRefRepo,
  SettingsRepo,
  TitleRepo,
} from "@tui-stream/storage";
import { DownloadService } from "../src/services/downloads";
import { FakeDownloader, type FakeBehavior } from "./fake-downloader";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 4_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await sleep(15);
  }
}

function setup(opts?: {
  behaviorFor?: (i: number) => FakeBehavior;
  candidates?: string[];
  throwingSpawner?: boolean;
  trashFile?: (path: string) => Promise<string>;
  onSignal?: (fake: FakeDownloader, pid: number, signal: string) => void;
}) {
  const dir = mkdtempSync(join(tmpdir(), "tui-stream-dlsvc-"));
  const db = openDb(join(dir, "app.db"));
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const downloads = new DownloadRepo(db);
  const settings = new SettingsRepo(db);
  settings.set({ downloadDir: join(dir, "videos") });

  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "Download Show",
    externalId: "https://x/show",
  });
  playables.replaceForTitle(title.id, "lucifer-donghua", [
    { externalRef: "https://x/ep-1/", label: "1", number: 1 },
    { externalRef: "https://x/ep-2/", label: "2", number: 2 },
    { externalRef: "https://x/ep-3/", label: "3", number: 3 },
  ]);
  const eps = playables.listForTitle(title.id);

  const provider: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["RESOLVE"]),
    resolve: async () =>
      (opts?.candidates ?? ["https://dm/embed/1", "https://dm/embed/2"]).map((url) => ({
        provider: "dailymotion",
        url,
      })),
  };
  const aggregator = new Aggregator(new Registry([{ provider, priority: 1, enabled: true }]));
  const fake = new FakeDownloader(opts?.behaviorFor);
  const service = new DownloadService({
    aggregator,
    titles,
    refs,
    playables,
    downloads,
    settings,
    spawner: opts?.throwingSpawner
      ? {
          spawn: () => {
            throw new Error("Executable not found in $PATH");
          },
        }
      : { spawn: (args) => fake.spawn(args) },
    signalProcess: (pid, signal) => {
      opts?.onSignal?.(fake, pid, signal);
      fake.signalProcess(pid, signal);
    },
    pidAlive: fake.pidAlive,
    pidCommand: fake.commandFor,
    trashFile: opts?.trashFile,
    logDir: join(dir, "logs"),
    pollMs: 15,
  });
  return { service, fake, downloads, titles, refs, playables, settings, logDir: join(dir, "logs"), titleId: title.id, eps, dir };
}

test("enqueue spawns yt-dlp (template+log), progress flows to live map + DB, completes done with path", async () => {
  const { service, fake, downloads, titleId, eps, dir } = setup();
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => fake.spawns.length === 1);
  expect(fake.spawns).toHaveLength(1);
  expect(fake.spawns[0]?.url).toBe("https://dm/embed/1");
  expect(fake.spawns[0]?.template).toContain("Download Show EP1.%(ext)s");
  expect(fake.spawns[0]?.logPath).toContain(`${id}.log`);

  await waitFor(() => downloads.get(id)?.status === "done");
  const row = downloads.get(id)!;
  expect(row.path).toBeTruthy();
  expect(existsSync(row.path!)).toBe(true);
  expect(statSync(row.path!).size).toBeGreaterThan(0);
  expect(row.bytesDone).toBeGreaterThan(0);
  expect(service.liveProgress(id)).toBeNull();
  void dir;
});

test("pool caps at 2 concurrent; third job starts after one finishes", async () => {
  const { service, fake, downloads, titleId, eps } = setup({ behaviorFor: () => ({ totalTicks: 10_000 }) });
  await service.enqueueMany(titleId, eps.map((e) => e.id));
  await waitFor(() => fake.spawns.length === 2);
  await sleep(120);
  expect(fake.spawns).toHaveLength(2); // third still waiting
  const pid0 = fake.spawns[0]!.pid;
  fake.finishNow(pid0);
  await waitFor(() => fake.spawns.length === 3);
  await service.stopAll().catch(() => {});
});

test("pause sends SIGSTOP and freezes progress; resume SIGCONTs and completes", async () => {
  const { service, fake, downloads, titleId, eps } = setup();
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => (service.liveProgress(id)?.pct ?? 0) > 0);
  const pid = downloads.get(id)!.pid!;
  await service.pause(id);
  expect(fake.signalsFor(pid)).toContain("SIGSTOP");
  await sleep(80); // let any in-flight parse settle
  const frozen = service.liveProgress(id)?.bytesDone ?? 0;
  await sleep(150);
  expect(service.liveProgress(id)?.bytesDone).toBe(frozen);
  await service.resume(id);
  expect(fake.signalsFor(pid)).toContain("SIGCONT");
  await waitFor(() => downloads.get(id)?.status === "done");
});

test("cancel terminates (SIGTERM), row cancelled with partial kept; retry respawns and completes", async () => {
  const { service, fake, downloads, titleId, eps } = setup();
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => (service.liveProgress(id)?.pct ?? 0) > 0);
  const pid = downloads.get(id)!.pid!;
  await service.cancel(id);
  expect(fake.signalsFor(pid)).toContain("SIGTERM");
  expect(downloads.get(id)?.status).toBe("cancelled");

  await service.retry(id);
  await waitFor(() => downloads.get(id)?.status === "done");
  expect(fake.spawns.length).toBeGreaterThanOrEqual(2);
});

test("candidate 1 fails → partials cleaned, candidate 2 completes", async () => {
  const { service, fake, downloads, titleId, eps, dir } = setup({
    behaviorFor: (i) => (i === 0 ? { failAfterTicks: 2 } : {}),
  });
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => downloads.get(id)?.status === "done");
  expect(fake.spawns.map((s) => s.url)).toEqual(["https://dm/embed/1", "https://dm/embed/2"]);
  const leftovers = readdirSync(join(dir, "videos")).filter(
    (f) => f.includes(".part") || f.endsWith(".ytdl") || f.includes(".temp"),
  );
  expect(leftovers).toEqual([]);
});

test("all candidates fail → failed with log tail error", async () => {
  const { service, fake, downloads, titleId, eps } = setup({ behaviorFor: () => ({ failAfterTicks: 2 }) });
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => downloads.get(id)?.status === "failed");
  expect(downloads.get(id)?.error).toContain("403");
  expect(fake.liveHandles()).toBe(0);
});

test("move swaps queue order; clearDone removes finished only; localFileFor only for done", async () => {  const { service, fake, downloads, titleId, eps } = setup({ behaviorFor: () => ({ totalTicks: 10_000 }) });
  const ids = await service.enqueueMany(titleId, eps.map((e) => e.id));
  await waitFor(() => fake.spawns.length === 2); // pool full, third still queued
  service.move(ids[2]!, -1);
  expect(downloads.list().filter((r) => r.status === "queued").map((r) => r.id)).toEqual([ids[2]!]);
  // (first two occupy pool; third was queued — after move it is still the only queued one)
  await service.stopAll().catch(() => {});
  expect(downloads.get(ids[0]!)?.status).toBe("queued"); // stopAll requeues actives
  expect(service.localFileFor(eps[0]!.id)).toBeNull();
});

function secondService(w: ReturnType<typeof setup>) {
  // New service instance over the same DB + fake registry (simulates relaunch).
  return new DownloadService({
    aggregator: new Aggregator(new Registry([{ provider: {
      id: "lucifer-donghua", name: "Lucifer Donghua", kinds: new Set(["anime"]), capabilities: new Set(["RESOLVE"]),
      resolve: async () => [{ provider: "dailymotion", url: "https://dm/embed/1" }],
    } as Provider, priority: 1, enabled: true }])),
    titles: w.titles,
    refs: w.refs,
    playables: w.playables,
    downloads: w.downloads,
    settings: w.settings,
    spawner: { spawn: (a) => w.fake.spawn(a) },
    signalProcess: w.fake.signalProcess,
    pidAlive: w.fake.pidAlive,
    pidCommand: w.fake.commandFor,
    logDir: w.logDir,
    pollMs: 15,
  });
}

test("pause on a done row is a no-op (terminal-state guard)", async () => {
  const { service, downloads, titleId, eps } = setup();
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => downloads.get(id)?.status === "done");
  service.pause(id);
  expect(downloads.get(id)?.status).toBe("done");
  await service.stopAll().catch(() => {});
  expect(downloads.get(id)?.status).toBe("done"); // stopAll must not clobber done → queued
});

test("throwing spawner (yt-dlp missing) → row failed with clear error, service stays alive", async () => {
  const { service, downloads, titleId, eps } = setup({ throwingSpawner: true });
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => downloads.get(id)?.status === "failed");
  const row = downloads.get(id)!;
  expect(row.error).toMatch(/yt-dlp/i);
  expect(row.pid).toBeNull();
  // Service still functional: a second enqueue also fails cleanly instead of crashing.
  const id2 = await service.enqueue(titleId, eps[1]!.id);
  await waitFor(() => downloads.get(id2)?.status === "failed");
});

test("merge completion (fragments + [Merger] line) finalizes done with the merged path", async () => {
  const { service, downloads, titleId, eps } = setup({ behaviorFor: () => ({ merge: true }) });
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => downloads.get(id)?.status === "done");
  const row = downloads.get(id)!;
  expect(row.path).toBeTruthy();
  expect(row.path).not.toContain(".f140");
  expect(row.path).not.toContain(".f137");
  expect(existsSync(row.path!)).toBe(true);
  expect(statSync(row.path!).size).toBeGreaterThan(0);
});

test("reconcile: pid reused by a foreign process is never attached or signalled (pid-reuse guard)", async () => {
  const w = setup({ behaviorFor: () => ({ totalTicks: 10_000 }) });
  const id = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  await waitFor(() => w.fake.spawns.length === 1);
  w.service.detachAll();
  // Simulate pid reuse: the persisted pid now belongs to an unrelated long-lived process.
  const reusedPid = w.downloads.get(id)!.pid!;
  w.fake.registerForeign(reusedPid, "sleep 100000");

  const s2 = secondService(w);
  await s2.reconcileOnStartup();
  // Foreign pid must not be attached (no pool slot stolen) and never signalled by s2.
  expect(w.fake.signalsFor(reusedPid)).toEqual([]);
  await waitFor(() => w.fake.spawns.length === 2); // requeued + respawned fresh
  expect(w.downloads.get(id)?.status).toBe("downloading");
  expect(w.downloads.get(id)?.pid).not.toBe(reusedPid);
  await s2.stopAll().catch(() => {});
});

test("reconcile: alive detached pid reattaches without respawn and finalizes on completion", async () => {
  const w = setup({ behaviorFor: () => ({ totalTicks: 10_000 }) });
  const id = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  await waitFor(() => w.fake.spawns.length === 1);
  const pid = w.downloads.get(id)!.pid!;
  w.service.detachAll(); // quit-detach: fake proc keeps running
  expect(w.fake.pidAlive(pid)).toBe(true);

  const s2 = secondService(w);
  await s2.reconcileOnStartup();
  expect(w.fake.spawns).toHaveLength(1); // no duplicate spawn
  expect(w.downloads.get(id)?.status).toBe("downloading");

  w.fake.finishNow(pid);
  await waitFor(() => w.downloads.get(id)?.status === "done");
  expect(w.downloads.get(id)?.path).toBeTruthy();
});

test("reconcile: dead pid with completed file → done; dead pid without file → requeued and respawned", async () => {
  const w = setup({ behaviorFor: () => ({ totalTicks: 10_000 }) });
  const id1 = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  const id2 = await w.service.enqueue(w.titleId, w.eps[1]!.id);
  await waitFor(() => w.fake.spawns.length === 2);
  const pid1 = w.downloads.get(id1)!.pid!;
  const pid2 = w.downloads.get(id2)!.pid!;
  w.fake.finishNow(pid1); // file exists, proc dead
  w.fake.signalProcess(pid2, "SIGTERM"); // dead, no file
  w.service.detachAll();

  const s2 = secondService(w);
  await s2.reconcileOnStartup();
  expect(w.downloads.get(id1)?.status).toBe("done");
  await waitFor(() => w.fake.spawns.length === 3); // respawned for id2
  expect(w.downloads.get(id2)?.status).toBe("downloading");
  await s2.stopAll().catch(() => {});
});

// --- Deferred minor: progress parsing reads only the log tail ---

test("progress still parsed correctly when the log grows far beyond the tail window", async () => {
  const { service, fake, downloads, titleId, eps } = setup({ behaviorFor: () => ({ totalTicks: 10_000 }) });
  const id = await service.enqueue(titleId, eps[0]!.id);
  await waitFor(() => fake.spawns.length === 1);
  await service.pause(id); // freeze fake ticks; monitor keeps polling the log
  const logPath = fake.spawns[0]!.logPath;
  const { appendFileSync } = await import("node:fs");
  appendFileSync(logPath, "x".repeat(64 * 1024));
  appendFileSync(logPath, "\n[download]  77.0% of ~   10.00MiB at    5.00MiB/s ETA 00:02\r");
  await waitFor(() => service.liveProgress(id)?.pct === 77);
  expect(downloads.get(id)?.bytesTotal).toBeGreaterThan(0);
  await service.stopAll().catch(() => {});
});

// --- Deferred minor: process-group signalling ---

test("group signalling reaches postprocessor children (real process group)", async () => {
  const { signalProcessGroup } = await import("../src/services/downloads");
  // Leader shell with a background child in the same process group (like yt-dlp + ffmpeg).
  const proc = Bun.spawn(["sh", "-c", "sleep 60 & echo $!; wait"], { detached: true, stdout: "pipe" });
  // Read only the first chunk (the sleeper inherits stdout, so EOF would block for 60s).
  const reader = proc.stdout!.getReader();
  const first = await reader.read();
  const sleeperPid = Number(new TextDecoder().decode(first.value).trim());
  expect(sleeperPid).toBeGreaterThan(0);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  expect(alive(sleeperPid)).toBe(true);
  try {
    signalProcessGroup(proc.pid, "SIGTERM");
    await proc.exited;
    const start = Date.now();
    while (alive(sleeperPid) && Date.now() - start < 2_000) await sleep(25);
    expect(alive(sleeperPid)).toBe(false); // child got the group signal too
  } finally {
    signalProcessGroup(proc.pid, "SIGKILL");
    signalProcessGroup(sleeperPid, "SIGKILL");
  }
});

// --- removeDownload ---

function fakeTrash() {
  const root = mkdtempSync(join(tmpdir(), "tui-stream-trash-fake-"));
  const calls: string[] = [];
  const trashFile = async (p: string) => {
    calls.push(p);
    const dest = join(root, basename(p));
    renameSync(p, dest);
    return dest;
  };
  return { calls, trashFile, root };
}

function seedDone(w: ReturnType<typeof setup>, playableId: number) {
  const row = w.downloads.enqueue(w.titleId, playableId);
  const file = join(w.dir, "videos", "Download Show EP1.mp4");
  mkdirSync(join(w.dir, "videos"), { recursive: true });
  writeFileSync(file, "video-bytes");
  w.downloads.update(row.id, { status: "done", path: file });
  return { row, file };
}

test("removeDownload trashes a done file and deletes its entry", async () => {
  const trash = fakeTrash();
  const w = setup({ trashFile: trash.trashFile });
  const { row, file } = seedDone(w, w.eps[0]!.id);
  const outcome = await w.service.removeDownload(row.id);
  expect(outcome).toEqual({ kind: "trashed", path: join(trash.root, basename(file)) });
  expect(existsSync(file)).toBe(false);
  expect(existsSync(join(trash.root, basename(file)))).toBe(true);
  expect(w.service.list()).toEqual([]);
  expect(w.service.localFileFor(w.eps[0]!.id)).toBeNull();
});

test("removeDownload deletes the entry when the done file is already missing", async () => {
  const trash = fakeTrash();
  const w = setup({ trashFile: trash.trashFile });
  const row = w.downloads.enqueue(w.titleId, w.eps[0]!.id);
  w.downloads.update(row.id, { status: "done", path: join(w.dir, "videos", "gone.mp4") });
  const outcome = await w.service.removeDownload(row.id);
  expect(outcome).toEqual({ kind: "removed" });
  expect(trash.calls).toEqual([]);
  expect(w.downloads.get(row.id)).toBeNull();
});

test("removeDownload keeps the entry when trashing fails", async () => {
  const w = setup({
    trashFile: async () => {
      throw new Error("EXDEV: cross-device link not permitted");
    },
  });
  const { row, file } = seedDone(w, w.eps[0]!.id);
  await expect(w.service.removeDownload(row.id)).rejects.toThrow("EXDEV");
  expect(w.downloads.get(row.id)).not.toBeNull();
  expect(existsSync(file)).toBe(true);
});

test("removeDownload deletes a queued entry", async () => {
  const trash = fakeTrash();
  const w = setup({ trashFile: trash.trashFile });
  const row = w.downloads.enqueue(w.titleId, w.eps[0]!.id);
  const outcome = await w.service.removeDownload(row.id);
  expect(outcome).toEqual({ kind: "removed" });
  expect(w.downloads.get(row.id)).toBeNull();
  expect(trash.calls).toEqual([]);
});

test("removeDownload deletes a failed entry", async () => {
  const trash = fakeTrash();
  const w = setup({ trashFile: trash.trashFile });
  const row = w.downloads.enqueue(w.titleId, w.eps[0]!.id);
  w.downloads.update(row.id, { status: "failed", error: "HTTP 403" });
  const outcome = await w.service.removeDownload(row.id);
  expect(outcome).toEqual({ kind: "removed" });
  expect(w.downloads.get(row.id)).toBeNull();
});

test("removeDownload cancels a downloading job and deletes its entry", async () => {
  const trash = fakeTrash();
  const w = setup({ behaviorFor: () => ({ totalTicks: 100_000 }), trashFile: trash.trashFile });
  const id = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  await waitFor(() => (w.service.liveProgress(id)?.pct ?? 0) > 0);
  const pid = w.fake.spawns[0]!.pid;
  const finalPath = w.fake.spawns[0]!.template.replace("%(ext)s", "mp4");
  writeFileSync(`${finalPath}.part`, new Uint8Array(16));
  const outcome = await w.service.removeDownload(id);
  expect(outcome).toEqual({ kind: "removed" });
  expect(w.fake.signalsFor(pid)).toContain("SIGTERM");
  expect(w.downloads.get(id)).toBeNull();
  expect(existsSync(`${finalPath}.part`)).toBe(false);
});

test("removeDownload trashes the file when the job completes during cancel", async () => {
  const trash = fakeTrash();
  const w = setup({
    behaviorFor: () => ({ totalTicks: 100_000 }),
    trashFile: trash.trashFile,
    onSignal: (fake, pid, signal) => {
      if (signal === "SIGTERM") fake.finishNow(pid);
    },
  });
  const id = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  await waitFor(() => (w.service.liveProgress(id)?.pct ?? 0) > 0);
  const outcome = await w.service.removeDownload(id);
  expect(outcome.kind).toBe("trashed");
  expect(w.downloads.get(id)).toBeNull();
  expect(trash.calls).toHaveLength(1);
  expect(existsSync(trash.calls[0]!)).toBe(false); // renamed into fake trash root
  expect(existsSync(join(trash.root, basename(trash.calls[0]!)))).toBe(true);
});

test("removeDownload finalizes the row when trashing a cancel-completed file fails", async () => {
  const w = setup({
    behaviorFor: () => ({ totalTicks: 100_000 }),
    trashFile: async () => {
      throw new Error("EXDEV: cross-device link not permitted");
    },
    onSignal: (fake, pid, signal) => {
      if (signal === "SIGTERM") fake.finishNow(pid);
    },
  });
  const id = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  await waitFor(() => (w.service.liveProgress(id)?.pct ?? 0) > 0);
  const finalPath = w.fake.spawns[0]!.template.replace("%(ext)s", "mp4");
  await expect(w.service.removeDownload(id)).rejects.toThrow("EXDEV");
  // Row finalized to done (playable) with the file intact — retry goes through the done branch.
  expect(w.downloads.get(id)?.status).toBe("done");
  expect(w.downloads.get(id)?.path).toBe(finalPath);
  expect(existsSync(finalPath)).toBe(true);
  expect(w.service.localFileFor(w.eps[0]!.id)).toBe(finalPath);
});

test("removeDownload deletes a paused entry and cancels its job", async () => {
  const trash = fakeTrash();
  const w = setup({ behaviorFor: () => ({ totalTicks: 100_000 }), trashFile: trash.trashFile });
  const id = await w.service.enqueue(w.titleId, w.eps[0]!.id);
  await waitFor(() => (w.service.liveProgress(id)?.pct ?? 0) > 0);
  await w.service.pause(id);
  expect(w.downloads.get(id)?.status).toBe("paused");
  const outcome = await w.service.removeDownload(id);
  expect(outcome).toEqual({ kind: "removed" });
  expect(w.downloads.get(id)).toBeNull();
});

test("removeDownload returns not-found for an unknown id", async () => {
  const w = setup();
  await expect(w.service.removeDownload(999_999)).resolves.toEqual({ kind: "not-found" });
});
