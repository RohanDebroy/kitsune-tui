# Phase 6 (Downloads) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persistent yt-dlp download queue — enqueue from Details (`d`/`D` batch), background worker pool (2) with live progress, pause/resume/cancel/retry/reorder, Queue screen, local-first playback; on TUI quit the user chooses **continue detached** (downloads keep running, next launch reconciles and reattaches) or **stop & requeue**.

**Architecture:** `DownloadService` owns a worker pool. Each job spawns yt-dlp **detached** with stdout/stderr to a per-download log file (`~/.cache/tui-stream/download-logs/<id>.log`) — progress is parsed from the log tail on a poll timer (one code path for attached and detached-then-reattached jobs), bytes/throttle-persisted to SQLite every 500ms. Child PID is persisted (schema v3) so relaunch can reconcile: alive → reattach (poll log + liveness, finalize from log `Destination:` line when the pid exits); dead-with-file → done; dead-without → requeue (respawn with `-c` resumes the partial). Any reconcile failure falls back to stop+requeue. Playback stays local-first via the Phase 3 `localFileFor` seam wired to done rows.

**Tech Stack:** Bun 1.4.5 (`Bun.spawn` detached, `node:fs`), TypeScript strict, OpenTUI React, yt-dlp (installed, `--impersonate chrome`).

**Spec:** `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§3.8 Queue, §7.2 DownloadService, §8 Phase 6 row). User decisions 2026-12-06: on quit, prompt Continue-detached vs Stop-&-requeue; relaunch must recover status (fallback stop+requeue).

## Global Constraints

- Queue state lives in SQLite (`downloads`); in-memory state is only a view (live progress map). Relaunch must reconstruct everything from DB + pid/log files.
- Worker pool = 2 concurrent yt-dlp processes max, **including reattached external ones** (a reattached job occupies a slot until its pid exits).
- yt-dlp invocation: `yt-dlp --impersonate chrome -c -o "<downloadDir>/<sanitized title> EP<label>.%(ext)s" <candidateUrl>`; candidates tried in resolve order (media → mirrors); a failed candidate's partial files (`<base>.part*`) are deleted before trying the next.
- Pause = SIGSTOP, resume = SIGCONT (recorded signals; a paused job keeps its pool slot). Cancel = SIGTERM bounded → SIGKILL (same escalation ladder as playback). Partial files are kept on cancel/pause for `-c` resume.
- Progress parse from `[download]` log lines (pct/size/speed/ETA); DB writes throttled 500ms (`bytes_done`, `bytes_total`); live speed/ETA are display-only.
- Quit prompt appears only when active (downloading/paused) downloads exist: `c` continue detached (stop playback, exit, leave yt-dlp running + pid persisted), `s` stop & requeue (terminate, rows → queued), `esc` abort quit.
- No live yt-dlp/network in unit tests: injected spawner + tmp dirs. Real download verification is the Task 5 smoke.

## Review Focus

1. **Detach + relaunch reconcile**: quit with Continue → yt-dlp survives TUI exit → relaunch shows the job downloading with advancing progress → completion marks done with the real file path (no duplicate spawn). → pinned in Task 3 with fake pid registry.
2. **Reconcile fallback**: pid dead + no output file at relaunch → job requeues and respawns with `-c` (partial resumes); pid recorded but process gone → same path, never stuck "downloading" forever. → pinned in Task 3.
3. **Candidate failure cleanup**: first candidate exits non-zero → its `.part` files removed before candidate 2 starts (no corrupt resume across sources); all candidates fail → row `failed` with the yt-dlp error tail. → pinned in Task 2.
4. **Pause actually freezes progress**: SIGSTOP halts byte growth in log/DB; resume continues from partial. → pinned in Task 2 (fake records signals + stops emitting).
5. **Local-first playback**: a done download plays from disk without any resolve/network call. → pinned in Task 4 (playback localFileFor wiring test).

## File Structure

```
packages/storage/src/db.ts            SCHEMA_VERSION=3 (downloads.pid), step runner (v3 column-guarded)
packages/storage/src/downloads.ts     DownloadRepo (enqueue/list/update/reorder/clearDone/getByPlayable)
packages/storage/test/downloads-repo.test.ts, test/db-v3.test.ts
apps/tui/src/services/downloads.ts    DownloadService (pool, detached spawn→log, progress poll, pause/cancel/retry/reorder, reconcile, stopAll)
apps/tui/src/services/details.ts      DetailsView gains watchedIds + downloadStatus per playable
apps/tui/src/ui/screens.tsx           QueueScreen (real), Details multi-select + status icons + d/D enqueue, Settings downloadDir line stays read-only
apps/tui/src/ui/App.tsx               quit prompt (detach/stop), live queueCount from DownloadService subscription
apps/tui/src/main.tsx                 construct DownloadService (+ reconcile on startup), localFileFor → PlaybackService, quit modes
apps/tui/test/fake-downloader.ts      fake spawner/pid registry/process control for service tests
apps/tui/test/downloads-service.test.ts
apps/tui/test/queue-render.test.tsx
README.md                             Phase 6 status
```

---

### Task 1: Schema v3 + DownloadRepo

**Files:**
- Modify: `packages/storage/src/db.ts` (SCHEMA_VERSION=3, v3 step: `downloads.pid INTEGER` column-guarded)
- Create: `packages/storage/src/downloads.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/downloads-repo.test.ts`, `test/db-v3.test.ts`

**Interfaces:**
- Consumes: v2 schema.
- Produces:
```ts
export type DownloadStatus = "queued" | "downloading" | "paused" | "done" | "failed" | "cancelled";
export interface DownloadRow {
  id: number; titleId: number; playableId: number; path: string | null;
  status: DownloadStatus; bytesDone: number; bytesTotal: number; pid: number | null;
  error: string | null; createdAt: string; updatedAt: string;
}
export class DownloadRepo {
  constructor(db: Database)
  enqueue(titleId: number, playableId: number): DownloadRow   // dedupe: existing queued/downloading/paused/done row for playable returned as-is; failed/cancelled row reset to queued (error cleared)
  get(id: number): DownloadRow | null
  list(): (DownloadRow & { titleName: string; epLabel: string })[]   // created_at ASC (queue order)
  update(id: number, patch: Partial<Pick<DownloadRow, "path"|"status"|"bytesDone"|"bytesTotal"|"pid"|"error">>): void
  move(id: number, dir: 1 | -1): void   // swap created_at with neighbour in queue order
  clearDone(): void                    // delete done + cancelled rows (files stay on disk)
  activeForPlayable(playableId: number): DownloadRow | null  // latest row for playable (any status) — latest by id
  donePathForPlayable(playableId: number): string | null
}
```
- [ ] **Step 1: Write failing tests** — v2→v3 upgrade preserves rows + pid column; enqueue dedupe (active/done returned, failed reset); update round-trip all fields; list order + join names; move swaps order; clearDone keeps queued/downloading; donePathForPlayable.
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement** (runner: sequential version steps in transactions as Phase 2 fix; v3 applies column-guarded add). **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(storage): schema v3 (downloads.pid) + DownloadRepo`

### Task 2: DownloadService core (pool, spawn-to-log, progress, pause/cancel/retry)

**Files:**
- Create: `apps/tui/src/services/downloads.ts`, `apps/tui/test/fake-downloader.ts`
- Test: `apps/tui/test/downloads-service.test.ts`

**Interfaces:**
- Consumes: Task 1 repo; `Aggregator.resolveFor`; `TitleRepo`/`PlayableRepo`/`ProviderRefRepo`; `SettingsRepo` (downloadDir).
- Produces:
```ts
export interface DownloadLiveProgress { id: number; pct: number | null; bytesDone: number; bytesTotal: number; speed: string | null; eta: string | null }
export interface DownloadSpawner {
  spawn(args: { url: string; template: string; logPath: string }): { pid: number };
}
export class DownloadService {
  constructor(deps: {
    aggregator: Aggregator; titles: TitleRepo; refs: ProviderRefRepo; playables: PlayableRepo;
    downloads: DownloadRepo; settings: SettingsRepo;
    spawner?: DownloadSpawner;                 // default: Bun.spawn detached, stdout/stderr → logPath file
    signalProcess?: (pid: number, signal: string) => void;  // default: process.kill
    pidAlive?: (pid: number) => boolean;        // default: kill(pid, 0) probe
    logDir?: string; pollMs?: number;           // defaults ~/.cache/tui-stream/download-logs, 250
    concurrency?: number;                        // default 2
  })
  subscribe(cb: (rows: DownloadRow[], live: Map<number, DownloadLiveProgress>) => void): () => void
  list(): (DownloadRow & { titleName: string; epLabel: string })[]
  liveProgress(id: number): DownloadLiveProgress | null
  enqueue(titleId: number, playableId: number): Promise<number>
  enqueueMany(titleId: number, playableIds: number[]): Promise<number[]>
  pause(id: number): void; resume(id: number): Promise<void>
  cancel(id: number): Promise<void>
  retry(id: number): Promise<void>
  move(id: number, dir: 1 | -1): void
  clearDone(): void
  localFileFor(playableId: number): string | null
  reconcileOnStartup(): Promise<void>            // Task 3 fills behaviour; stub-safe no-op-with-requeue in this task
  stopAll(): Promise<void>                       // terminate actives → queued (quit "stop" mode)
  detachAll(): void                              // mark intentional-detach: stop polling, leave pids running
}
```
Job flow: worker loop picks queued+paused-slot-free rows in order → resolve candidates (localfile none; via refs+aggregator.resolveFor) → per candidate: spawn detached (log file append) → persist pid+status downloading → poll log every pollMs: parse last progress line → live map + throttled DB write (500ms) → pid death: finalize (Destination parse from log tail else glob template base not `.part*`, size>0 → done+path+bytes; else clean partials → next candidate; all fail → failed + error tail last non-empty log line). Pause: signal SIGSTOP + status paused (slot held). Resume: SIGCONT + status downloading. Cancel: SIGTERM bounded → SIGKILL bounded (reuse ladder), status cancelled, partial kept. Retry: reset row queued+error null (bytesDone kept), pump. Internal pump serialized via promise chain like PlaybackService.
- [ ] **Step 1: Write fake downloader + failing tests**
```ts
// fake-downloader.ts: spawner records spawns {url, template, logPath, pid}; writes scripted log lines over time
// (setTimeout appends), creates final file on finish(), kill(pid,sig) records signals + stops emitting on STOP,
// exits on TERM unless wedged flag; pidAlive registry.
test("enqueue spawns yt-dlp with template+log, progress flows to live map + DB bytes")
test("pool caps at 2 concurrent spawns; third job waits queued")
test("pause sends SIGSTOP and freezes progress; resume SIGCONTs and continues")
test("cancel sends SIGTERM, row cancelled, partial kept; retry respawns and completes → done+path")
test("candidate 1 exits failing → partials cleaned, candidate 2 spawns and completes")
test("all candidates fail → status failed with log tail error")
test("move swaps queue order; clearDone removes done/cancelled only")
test("localFileFor returns path only for done rows")
```
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement downloads.ts** (+ default spawner via Bun.spawn detached:true, stdout/stderr to log fd opened append). **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): DownloadService — detached yt-dlp pool, log-tail progress, pause/cancel/retry`

### Task 3: Detach/reconcile lifecycle + quit prompt

**Files:**
- Modify: `apps/tui/src/services/downloads.ts` (reconcileOnStartup real impl, detachAll, stopAll), `src/ui/App.tsx` (quit prompt overlay + live queueCount), `src/main.tsx` (onQuit modes, reconcile call at startup, localFileFor wiring)
- Test: extend `downloads-service.test.ts` (reconcile cases), `app-render.test.tsx` (quit prompt render/keys with stub downloads service)

**Interfaces:**
- Consumes: Task 2.
- Produces:
```ts
// in DownloadService:
reconcileOnStartup(): Promise<void>
//  downloading rows: pid? alive → reattach (occupies slot, poll log+liveness; finalize on death as job end)
//                    pid dead/null → finalize from log/file if present else → queued (+pump)
//  paused rows: leave paused (pid may be stopped-alive: probe; dead → queued)
//  any failure in the above → that row stop+requeue (terminate pid best-effort, status queued)
// detachAll(): stops poll timers only; rows keep pid + status downloading; spawner procs untouched
stopAll(): Promise<void>  // terminate actives bounded → status queued (bytes kept), pump halted
```
App quit flow: `props.onQuit(mode: "detach" | "stop")` — App intercepts q when `downloadsActive>0` (via subscription count of downloading+paused): overlay `Downloads active — [c] Continue detached · [s] Stop & requeue · [esc] Back`; keys handled in App handler before shell mapper. main: detach → `playback.stop(); downloads.detachAll(); destroy` (process exit leaves detached yt-dlp alive; spawner used detached:true + proc.unref()); stop → `await downloads.stopAll(); await playback.stop(); destroy`.
- [ ] **Step 1: Write failing tests**
```ts
test("reconcile: alive pid reattaches (slot held, progress resumes, completes → done+path, no respawn)")
test("reconcile: dead pid + output file present → done with path")
test("reconcile: dead pid + no file → queued and respawned by pump")
test("detachAll leaves fake processes alive; stopAll terminates and requeues")
```
App render test: stub DownloadService (subscribe emits active row; stopAll/detachAll spies via onQuit capture) — press q → prompt visible; press c → onQuit("detach") called; (stub shape cast).
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement.** **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): detach-on-quit + startup reconcile (fallback stop+requeue), quit prompt`

### Task 4: Queue screen + Details multi-select/status

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (QueueScreen real; DetailsScreen select mode + icons, d/D enqueue), `src/services/details.ts` (DetailsView: watchedIds + downloadStatusByPlayableId), `src/ui/App.tsx` (queueCount live, Details onDownload props)
- Test: `apps/tui/test/queue-render.test.tsx`; extend details-render (enqueue keys + icons)

**Interfaces:**
- Consumes: Tasks 2–3 (`DownloadService`), `DetailsService` extended view.
- Produces:
```ts
DetailsView += { watchedIds: number[]; downloadStatusByPlayableId: Record<number, DownloadStatus> }
```
QueueScreen props: `{ service: DownloadService; onPlay(titleId, playableId): void }` — sections Downloading (live bar `█`/pct/size/speed/ETA), Waiting (queued+paused with state label), Completed (done ✓ path basename · p to play; failed ✗ error · r retry; cancelled). Cursor over all rows (flat list with section headers non-focusable). Keys per Global Constraints. Details: space toggles selection set, `d` enqueue focused, `D` enqueue selection (or focused), row prefix `▣/▯`, status icon ○/↓/⇣/✓ by downloadStatus+watched.
- [ ] **Step 1: Write failing tests** — queue render sections+live bar; space/x/r/K/J/c/p dispatch to stub service spies; details: space select + D enqueues selected ids; d enqueues focused; icons reflect watched/downloaded rows; App queueCount reflects active+queued (via stub subscribe in flow-level test or service test if simpler at screen level).
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement.** **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): Queue screen + Details multi-select/status icons`

### Task 5: Phase gate — live smoke + README

**Files:** Modify `README.md` (Phase 6 status, queue keys, quit prompt).

- [ ] **Step 1: Full gate** — `bun install && bun test && bun run typecheck` green.
- [ ] **Step 2: Live smoke (PTY, fresh DB + isolated download dir via Settings default ~/Videos/anime — use a small episode; clean up files after)**: search "great ruler" → Details → `d` on EP1 (combined) → Queue tab shows downloading with % advancing (DB bytes_done > 0) → press `q` → prompt → `c` continue detached → TUI exits, yt-dlp still running (`pgrep yt-dlp`) → relaunch → Queue shows reattached downloading job → `x` cancel → yt-dlp gone, row cancelled; verify partial file exists, then delete smoke artifacts.
- [ ] **Step 3: Commit** — `docs: README Phase 6 status`

## Self-review notes (author check, 2026-12-06)

- **Spec coverage:** §3.8 Queue screen (sections/progress/keys) → Task 4; §7.2 worker pool/persist/pause-resume/cancel/retry/local-first → Tasks 2–4 (`localFileFor` in Task 3 main wiring); §8 Phase 6 row (queue manager, progress UI, local-first) → Tasks 2–4. User decision (detach prompt + relaunch reconcile, fallback stop+requeue) → Task 3. Gallery/trailers remain deferred (no metadata source).
- **Type consistency:** `DownloadRow`/`DownloadStatus` (Task 1) consumed verbatim by service (Task 2), reconcile (Task 3), screens (Task 4); `DownloadLiveProgress` map shape shared service↔QueueScreen; `DetailsView` extension additive (existing tests updated deliberately).
- **Review Focus → tests:** #1 Task 3 reconcile-alive; #2 Task 3 dead-pid paths; #3 Task 2 candidate cleanup; #4 Task 2 pause-freeze; #5 Task 4 local-first (fake localFileFor already proven in Phase 3 seam; Task 4 asserts done-row wiring via service test `localFileFor`).
- **Proportion:** 5 tasks; detach/reconcile is the risky ^^part and gets the fake-registry harness rather than hand-waving.
