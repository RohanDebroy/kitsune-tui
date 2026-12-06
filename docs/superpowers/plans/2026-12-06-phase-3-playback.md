# Phase 3 (Playback) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Play episodes in mpv driven over JSON IPC from the TUI — Details Enter plays, Search `ctrl+p` plays next-unwatched, Player remote screen controls pause/seek/volume/subs/episode-skip, progress saves every 10s, watched@90% (setting), resume on replay, Up Next overlay at EOF, mpv stopped cleanly on TUI quit.

**Architecture:** `PlaybackService` (apps/tui) owns one mpv child + its IPC socket: launches with `--input-ipc-server` + `--start=<resume>`, tries resolve candidates in order waiting for mpv `file-loaded`, observes `time-pos/duration/pause/eof-reached/volume/track-list`, sends pause/seek/volume/cycle commands. Progress/watched persist via new storage repos; next-episode choice is a pure function. UI screens are dumb: `PlayerScreen`/`UpNextScreen` render service snapshots and emit key actions; `App` owns screen-stack transitions (player/upnext variants, auto-back on idle/ended, header Now-Playing indicator).

**Tech Stack:** Bun 1.4.5 (`node:net` unix socket IPC, `Bun.spawn`/`Bun.which`), TypeScript strict, OpenTUI React, mpv 0.42 (installed) + yt-dlp on PATH (mpv uses it for Dailymotion embed URLs).

**Spec:** `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§2 next-to-play, §3.5 Player, §3.6 Up Next, §7.1 PlaybackService, §8 Phase 3 row). User decision 2026-12-06: TUI quit stops mpv (IPC quit, SIGTERM fallback) after saving progress.

## Global Constraints

- mpv binary name is `"mpv"` on PATH (`Bun.which` check at startup; missing → Play actions toast `mpv not found — install: brew install mpv`, app otherwise fully usable).
- IPC socket: `<os.tmpdir()>/tui-stream-<pid>.sock` (per-launch; injectable in tests). At most **one** live mpv handle at any time — every new launch stops the previous one first.
- Candidate policy: resolve candidates tried in aggregator order; each launch confirmed by mpv `file-loaded` within `startupTimeoutMs` (default 8000) or the handle exits — otherwise kill and try the next candidate. All fail → snapshot `status:"error"` with a clear message, no process left running.
- Progress: save every `saveIntervalMs` (default 10_000) while playing, plus on pause, episode switch, EOF, stop, and external mpv exit. Only when `duration > 0`. At `position/duration × 100 >= settings.watchedAtPct` (default 90) → mark watched + delete progress.
- Seek step ±5s (clamped by mpv), volume step ±5 clamped 0–100, next/prev episode = stop + relaunch with fresh resolve (never playlist surgery).
- Up Next: on EOF, if `settings.autoplayNext` and a next playable exists → overlay with 8s countdown (Play now / Cancel / Episodes); caught-up → stop and return to the previous screen.
- Local-file seam: `deps.localFileFor?(playableId)` — when it returns a path, that path is the only candidate (Phase 6 wires downloads; Phase 3 leaves it undefined except tests).
- No live mpv in unit tests: fake launcher + fake IPC server (shared helper `test/fake-mpv.ts`). Real playback verification is the Task 6 live smoke.

## Review Focus

1. **First candidate dies instantly** (geo embed rejected): service tries the next candidate automatically; user gets playback or one clear error — never a dead window or silent hang. → pinned in Task 3.
2. **User closes the mpv window mid-episode**: TUI detects exit, saves progress at last known position, Player screen exits cleanly (no zombie screen, no hang on quit). → pinned in Task 3 (fake external exit).
3. **Seek past 90% then quit**: episode marked watched; replaying the title picks the *next* unwatched, not a resume of the finished one. → pinned in Tasks 2+3.
4. **Rapid `n` presses**: launches serialize through stop-then-launch; fake-launcher live-handle count never exceeds 1 (no orphan mpv processes/sockets). → pinned in Task 3.
5. **TUI quit during playback**: progress saved, mpv receives quit (SIGTERM fallback), app exits; verified in Task 6 live smoke (`pgrep mpv` empty after quit).

## File Structure

```
packages/storage/src/progress.ts        ProgressRepo (upsert/getByTitle/delete/listRecent), WatchedRepo (mark/has/listForTitle)
packages/storage/src/index.ts           barrel
packages/storage/test/progress-repo.test.ts
apps/tui/src/services/next-episode.ts   pure chooseNextPlayable(playables, progress, watchedIds)
apps/tui/src/services/playback.ts       PlaybackService + MpvIpcClient + default launcher (Bun.spawn)
apps/tui/src/ui/player.tsx              PlayerScreen + UpNextScreen (dumb components over snapshots/callbacks)
apps/tui/src/ui/state.ts                + {name:"player"} | {name:"upnext"} screens + "replace" action
apps/tui/src/ui/App.tsx                 playback wiring: onPlay from details/search, header Now Playing, upnext transitions, auto-back on idle/ended
apps/tui/src/ui/screens.tsx             DetailsScreen onPlay prop (Enter plays instead of toast); SearchScreen ctrl+p → onPlayNext
apps/tui/src/main.tsx                   construct PlaybackService (mpv availability), quit → playback.stop() before destroy
apps/tui/test/fake-mpv.ts               fake launcher + in-process fake mpv IPC server (shared by service/player tests)
apps/tui/test/next-episode.test.ts      pure logic cases
apps/tui/test/playback-service.test.ts  launch/candidates/progress/watched/EOF/next-prev/stop/external-exit
apps/tui/test/player-render.test.tsx    PlayerScreen + UpNextScreen render/keys with stub callbacks
apps/tui/test/app-render.test.tsx       flow test extended: Details Enter → Player screen (fake mpv)
README.md                               Phase 3 status
```

---

### Task 1: Progress/Watched repositories

**Files:**
- Create: `packages/storage/src/progress.ts`
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/progress-repo.test.ts`

**Interfaces:**
- Consumes: Phase 2 storage (`title`/`playable` tables exist).
- Produces:
```ts
export interface ProgressRow { titleId: number; playableId: number; positionSec: number; duration: number | null; updatedAt: string }
export class ProgressRepo {
  constructor(db: Database)
  upsert(titleId: number, playableId: number, positionSec: number, duration: number | null): void
  getByTitle(titleId: number): ProgressRow | null        // the (single) unfinished playable progress for a title; latest updated_at wins if several
  deleteForPlayable(playableId: number): void
  listRecent(limit: number): (ProgressRow & { titleName: string; epLabel: string })[]  // JOIN title+playable, updated_at DESC (Home shelf in Phase 4 consumes)
}
export class WatchedRepo {
  constructor(db: Database)
  mark(titleId: number, playableId: number): void        // idempotent (INSERT OR IGNORE)
  has(playableId: number): boolean
  watchedIdsForTitle(titleId: number): Set<number>
}
```
- [ ] **Step 1: Write failing tests** — upsert/get round-trip + overwrite; getByTitle latest-wins; deleteForPlayable; listRecent join names + order; watched mark idempotent/has/ids set.
- [ ] **Step 2: Run → FAIL** (`bun test packages/storage/test/progress-repo.test.ts`).
- [ ] **Step 3: Implement progress.ts** (prepared statements, `INSERT OR REPLACE` progress keyed by (title,playable); watched `INSERT OR IGNORE`).
- [ ] **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(storage): progress + watched repositories`

### Task 2: Next-episode choice (pure)

**Files:**
- Create: `apps/tui/src/services/next-episode.ts`
- Test: `apps/tui/test/next-episode.test.ts`

**Interfaces:**
- Consumes: `PlayableRow` (storage), progress row shape (Task 1).
- Produces:
```ts
export interface NextPlayable { playable: PlayableRow; resumeSec: number }
/**
 * Spec §2: resume unfinished → first unwatched after last watched → latest.
 * Input playables are in stored order (number asc, unnumbered last).
 */
export function chooseNextPlayable(
  playables: PlayableRow[],
  progress: { playableId: number; positionSec: number } | null,
  watchedIds: ReadonlySet<number>,
): NextPlayable | null
```
Rules: empty list → null; progress exists + playable present + not watched → that playable with resumeSec=positionSec; else lastWatchedNumber = max `number` among watched-and-present playables (null if none); first playable in order that is unwatched and (`number == null` last-resort only when no numbered unwatched exists... simpler: among unwatched in list order pick first with number > lastWatchedNumber (treat null numbers as +∞ only if no numbered candidate); if none → latest playable (last in list) resume 0.
- [ ] **Step 1: Write failing tests** — resume-unfinished; next unwatched after last watched (watched {1,2} → 3); progress on watched ep ignored (falls through to next); caught-up → latest; empty → null; unnumbered special after numbered unwatched exists picks numbered first.
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement per rules above.** **Step 4: PASS.** **Step 5: Commit** — `feat(tui): pure next-to-play selection (resume/next-unwatched/latest)`

### Task 3: PlaybackService + mpv IPC

**Files:**
- Create: `apps/tui/src/services/playback.ts`
- Test: `apps/tui/test/fake-mpv.ts`, `apps/tui/test/playback-service.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `Aggregator.resolveFor`; `TitleRepo`/`PlayableRepo`/`ProviderRefRepo`; `SettingsRepo` (`watchedAtPct`, `autoplayNext`).
- Produces:
```ts
export interface PlaybackSnapshot {
  status: "idle" | "starting" | "playing" | "paused" | "ended" | "error";
  titleId: number | null; playableId: number | null;
  titleName: string | null; episodeLabel: string | null;
  timePos: number; duration: number; paused: boolean; volume: number;
  subTrack: string | null; audioTrack: string | null;
  error: string | null;
  nextPlayable: { playableId: number; label: string } | null; // set when status==="ended"
}
export interface MpvHandle { waitExit(): Promise<number>; kill(signal?: string): void }
export interface MpvLauncher {
  launch(args: { ipcSocket: string; url: string; startSec?: number; title?: string }): Promise<MpvHandle>;
}
export class PlaybackService {
  constructor(deps: {
    aggregator: Aggregator; titles: TitleRepo; refs: ProviderRefRepo; playables: PlayableRepo;
    progress: ProgressRepo; watched: WatchedRepo; settings: SettingsRepo;
    launcher?: MpvLauncher;            // default: Bun.spawn(["mpv", ...])
    mpvPath?: string;                  // default "mpv"
    mpvAvailable?: boolean;            // default: Bun.which(mpvPath) !== null
    socketPath?: () => string;         // default: join(tmpdir(), `tui-stream-${process.pid}.sock`)
    saveIntervalMs?: number;           // default 10_000
    startupTimeoutMs?: number;         // default 8_000
    localFileFor?: (playableId: number) => string | null;
  })
  subscribe(cb: (s: PlaybackSnapshot) => void): () => void
  snapshot(): PlaybackSnapshot
  isPlayingPlayable(playableId: number): boolean
  playPlayable(titleId: number, playableId: number): Promise<boolean>
  playNextForTitle(titleId: number): Promise<boolean>
  pauseToggle(): Promise<void>; seekBy(sec: number): Promise<void>;
  setVolume(delta: number): Promise<void>; cycleSub(): Promise<void>; cycleAudio(): Promise<void>;
  nextEpisode(): Promise<boolean>; previousEpisode(): Promise<boolean>;
  stop(): Promise<void>
}
```
Behaviour: internal `MpvIpcClient` (node:net unix socket, newline JSON): `connect(path, timeoutMs)`, `command(...args)` (command_id reply correlation not required—fire-and-forget with reply drain), `observe(id, property)`; events `file-loaded`, `end-file {reason}`, `property-change`. Service flow for play: if same playable already starting/playing/paused → return true (no relaunch). Else stop current (save+quit, await exit ≤2s then kill). Resolve candidates: localFileFor first if set else `aggregator.resolveFor(providerId, playable.externalRef)` (provider from refs: manual-first pick, same as DetailsService); candidate URLs in order. Per candidate: launch → connect IPC (retry connect few hundred ms) → observe props → await `file-loaded` vs handle exit vs startup timeout → success: status playing (paused=false from property), start save timer, wire exit watcher (external exit → final save, status idle (or ended-handling if reason eof)). Failure: kill handle, next candidate. All fail → status error `Could not start playback — all sources failed`, return false. `playNextForTitle`: load playables+progress+watched → chooseNextPlayable → playPlayable (null → false). EOF (`end-file` reason eof or `eof-reached` true): final save (marks watched at ~100%), compute next via chooseNextPlayable (post-mark watched set), status ended + nextPlayable. Save tick: if duration>0 saveProgress (watched check inside). `stop()`: save, IPC `quit`, await exit 2s → SIGTERM; clear timer; status idle (keep title/playable ids? reset all to null/0 except preserve nothing—snapshot idle with nulls).
- [ ] **Step 1: Write fake-mpv helper + failing tests**
```ts
// fake-mpv.ts: createFakeMpv(opts {behavior: "ok"|"exit-early"|"hang"}) → {launcher, server controls}
//  - launcher.launch records args, starts node:net server on ipcSocket (unique tmp path per launch),
//    handle.waitExit resolves on kill()/server close; behavior exit-early: handle exits 0 after 20ms without IPC.
//  - server: on command observe_property → reply success + initial property-change(time-pos 0,duration 1200,pause false,volume 80,track-list []);
//    records commands[]; exposes emitTimePos(sec), emitEof(), closeFromOutside() (external mpv-window close: destroy socket + resolve exit).
test("play launches mpv with --start resume + observes; pause/seek/volume/sub commands reach fake")
test("progress saved on interval; >=watchedAtPct marks watched + deletes progress")
test("first candidate exits early → second candidate launches and plays")
test("all candidates fail → status error, no live handles")
test("external exit mid-playback → progress saved, status idle")
test("EOF → ended with nextPlayable; playNextForTitle resumes unfinished with --start")  // two tests
test("rapid nextEpisode x3 → launcher live-handle count never exceeds 1")
test("stop() sends quit, saves progress, status idle; mpvAvailable=false → playPlayable false + error snapshot, launcher never called")
```
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement playback.ts** (IPC client + service per Interfaces; serialize launches with an internal promise chain so rapid calls can't race two launches). **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): PlaybackService — mpv launch/IPC, candidate fallback, progress+watched tracking`

### Task 4: Player + Up Next UI, App wiring

**Files:**
- Create: `apps/tui/src/ui/player.tsx`
- Modify: `apps/tui/src/ui/state.ts` (+player/upnext screens, `replace` action), `src/ui/App.tsx`, `src/ui/screens.tsx` (Details `onPlay` prop; Search `ctrl+p` → `onPlayNext`)
- Test: `apps/tui/test/player-render.test.tsx`; extend `app-render.test.tsx` flow (Details Enter → Player screen via fake mpv launcher)

**Interfaces:**
- Consumes: Task 3 (`PlaybackService`, `PlaybackSnapshot`), Task 2 logic via service.
- Produces:
```tsx
// player.tsx — dumb components
export function PlayerScreen(props: {
  snap: PlaybackSnapshot;
  onPause(): void; onSeek(sec: number): void; onVolume(delta: number): void;
  onNext(): void; onPrev(): void; onCycleSub(): void; onCycleAudio(): void;
}): ReactNode
// keys: space pause · ←/→|h/l seek ∓5 · ↑/↓ volume ±5 · n next · N prev (shift-normalized) · s subs · a audio
// render: title — episode, progress bar [████░░░░] mm:ss / mm:ss, status (▶ Playing/⏸ Paused/Starting…/error text), Vol bar, Subs/Audio names
export function UpNextScreen(props: { snap: PlaybackSnapshot; secondsLeft: number; onPlayNow(): void; onCancel(): void; onEpisodes(): void }): ReactNode
// keys: enter → Play now · esc → Cancel · e → Episodes; countdown text "Playing in {ceil}s…"
```
App wiring: subscribe snapshot into state; `openPlayer(titleId, playableId)` helper: `const ok = await playback.playPlayable(...)` — if already playing same → just dispatch open/replace player. Details Enter: `onPlay(ep.id)`; Search ctrl+p: `onPlayNext(row.id)` → `playback.playNextForTitle` → if ok open player. Screen transitions: snapshot `ended` + nextPlayable + autoplay → dispatch `{type:"open", screen:{name:"upnext"}}` once (guard ref by playableId); UpNext Play now/expiry → `playPlayable(titleId,nextId)` + `{type:"replace", screen:{name:"player"}}`; Cancel/Episodes → `playback.stop()` + dispatch back (Episodes: back twice? stack details→player→upnext: Cancel stops (idle) → PlayerScreen effect auto-exit handles pops; Episodes → stop + back×2 via dispatch back twice in handler (stop first so player effect doesn't fight: player effect only fires when player mounted; after first back player mounts with idle snapshot → its effect calls onExit → second back. Rely on that chain, Episodes handler = same as Cancel path but App knows underlying is details anyway (player was opened from details/search; after auto-exit lands wherever player was opened from ✓). Ended without next → PlayerScreen effect: status ended && !nextPlayable → onExit (App: stop() + back). Idle (external exit/stop) while player mounted → onExit() back (no stop needed if already idle; App onExit: if snapshot.status!=="idle" void stop(); dispatch back). Header: when snap has titleName and status in starting/playing/paused and screen not player/upnext → trailing header text `▶ {titleName} {episodeLabel}`.
State additions: screens `{name:"player"} | {name:"upnext"}`; action `{type:"replace"; screen: Screen}` (swap top without push); tab-title mapping: player/upnext highlight no tab (or Search? leave none active).
- [ ] **Step 1: Write failing tests** — PlayerScreen render (progress bar/time from snap; space→onPause; ArrowRight→onSeek(5); n→onNext; s→onCycleSub); UpNextScreen render + Enter→onPlayNow; App flow extension: flow test's Details Enter now opens Player (fake launcher injected into PlaybackService in flow services) frame contains episode label + progress `[`.
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement player.tsx + App/screens/state wiring.** **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): Player remote screen + Up Next, Details/Search play wiring`

### Task 5: main wiring + quit-stop

**Files:**
- Modify: `apps/tui/src/main.tsx` (construct PlaybackService with repos+settings; `onQuit: async () => { await playback.stop().catch(()=>{}); renderer?.destroy(); }`; AppServices gains `playback`)
- Test: covered by Task 4 flow test construction pattern (main itself exercised by Task 6 live smoke); typecheck gate.

**Interfaces:** Consumes Task 3 service. Produces: live app plays via mpv; `q` saves progress + stops mpv.
- [ ] **Step 1: Wire main.tsx.** **Step 2: typecheck + full tests.** **Step 3: Commit** — `feat(tui): wire PlaybackService in composition root, stop mpv on quit`

### Task 6: Phase gate — live smoke + README

**Files:** Modify `README.md` (Phase 3 status, mpv prerequisite done, player keys).

- [ ] **Step 1: Full gate** — `bun install && bun test && bun run typecheck` green (record counts).
- [ ] **Step 2: Live smoke (PTY, real mpv + yt-dlp)**: fresh DB → search "great ruler" → Details → Enter ep 1 (combined) → verify: mpv process running (`pgrep -f mpv`), TUI Player screen shows advancing time; press space (pause — mpv paused), ← seek; press `n` (next episode launches); close mpv window externally (pkill mpv) → TUI returns to Details, DB progress row exists for that episode; replay same episode → resumes near saved position (DB position_sec > 0 before relaunch); `q` during playback → TUI exits AND `pgrep mpv` empty.
- [ ] **Step 3: Commit** — `docs: README Phase 3 status + playback keys`

## Self-review notes (author check, 2026-12-06)

- **Spec coverage:** §2 next-to-play → Task 2; §3.5 Player remote → Tasks 3–4; §3.6 Up Next → Task 4 (8s, caught-up fallback); §7.1 launch/IPC/progress/watched@90/local-first seam → Task 3; §8 Phase 3 exit demo (Enter plays, quit mid-ep → resume, EOF → next) → Tasks 4+6. Skip Intro intentionally absent (Phase 7, needs chapter data). Home Enter-to-play is Phase 4 (Home screen) — Phase 3 entry points are Details Enter + Search ctrl+p.
- **Type consistency:** `PlaybackSnapshot`/`MpvLauncher`/`MpvHandle` defined Task 3, consumed verbatim by Tasks 4–5; `chooseNextPlayable` signature Task 2 used by Task 3 service; screen variants + `replace` action Task 4 state.ts consumed by App same task; repo methods Task 1 used by Tasks 3/5 exactly as named.
- **Review Focus → tests:** #1 Task 3 candidate-fallback; #2 Task 3 external-exit; #3 Tasks 2+3 watched-at-90 + next-pick; #4 Task 3 rapid-next live-handle invariant; #5 Task 6 live smoke (pgrep) + Task 3 stop() test.
- **Proportion:** 6 tasks for the Phase 3 spec section; IPC client is the one genuinely intricate piece and gets the fake-server harness rather than hand-waved coverage.
