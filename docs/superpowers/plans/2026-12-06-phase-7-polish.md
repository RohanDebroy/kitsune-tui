# Phase 7 (Polish) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the spec §8 Phase 7 polish list: provider health marker + global toasts, Skip Intro (prompt + `i` key), Up Next poster/cancel-to-Details, Settings shelf reorder + feed-cache clear, and the final README/keybinding docs pass — completing the v1 feature set.

**Architecture:** Small, additive changes on existing seams. Health derives purely from persisted `provider_state` rows (App already receives repos directly, Settings pattern) with a 1s tick for the cooldown countdown. A new fire-and-forget `ToastService` (DownloadService subscribe pattern) is fed by three edges in App: playback failures, download status transitions, and circuit-open transitions. Skip Intro rides the existing mpv IPC property-observe machinery (`chapter-list` + `time-pos` → derived `introEndAt` in the snapshot; Player shows a hint, `i` sends an absolute seek). Up Next gains the title poster (already on `TitleRow`) and Details-landing cancel. Shelf reorder uses the existing `shelf_layout.position` column + `setOrder`; feed-cache clear is one `DELETE`.

**Tech Stack:** Bun 1.4.5, TypeScript strict, OpenTUI React, mpv JSON IPC (existing client), `bun:sqlite` (existing repos).

**Spec:** `docs/superpowers/specs/2026-12-06-phase-7-design.md` (addendum; parent `docs/superpowers/specs/2026-12-06-tui-stream-design.md` §8 Phase 7 row). User decisions 2026-12-06: full spec list in one phase; Skip Intro = prompt hint + `i` keypress; health marker = color dot + state label; toasts = errors + completions only; Up Next polish = poster+labels and cancel→Details; deferred ledger minors excluded.

## Global Constraints

- DB is the only source of truth: health status derives from `provider_state` rows on every render (plus the 1s countdown tick); no in-memory circuit mirror in the UI layer.
- Toasts are view-only fire-and-forget: no service behavior may depend on toast delivery; toast failure must never break the triggering action.
- Skip Intro **never auto-seeks**. Prompt is active only while: ≥2 chapters, chapter 2 starts ≤120s, `timePos < chapter2.time`, and `timePos ≤ 90` (spec §3.5). No chapters (the Lucifer HLS case) → completely inert, no hint, no seek.
- No live network/mpv in unit tests: fake mpv IPC server + stub/real repos over temp DBs. Live chapter behavior is unverifiable against Lucifer (chapterless HLS) — the inert path is what gets smoked live.
- Dependency rule unchanged (UI → services → storage/core; only `main.tsx` imports a concrete provider). `AppServices`/`BuiltServices` gain fields explicitly; test stubs updated in the same task that adds them.
- Every task ends with `bun test` (full suite) + `bun run typecheck` green before commit.

## Review Focus

1. **Chapterless/malformed chapter data**: absent, empty, non-array, or non-numeric `chapter-list` payloads (and chapter 2 starting >120s) must yield `introEndAt: null` — no hint, no seek, no crash. This is the common real-world path. → pinned in Task 2 fake-IPC tests.
2. **Circuit-toast spam**: a flapping provider must toast once per healthy→open transition, never per probe/render, and never for a pre-existing open circuit at app mount. → pinned in Task 1 App test (baseline at mount, single edge toast).
3. **Fresh DB health**: no `provider_state` row yet (never failed) → healthy green marker, no NaN/negative countdown, no crash on unparseable `cooldown_until`. → pinned in Task 1 health derivation tests.
4. **Up Next cancel loop**: `esc`/`e` landing on Details must not re-trigger Up Next or resurrect the Player screen (`endedForRef` semantics preserved). → pinned in Task 3 App test.
5. **Shelf reorder at bounds**: `K` on the first shelf / `J` on the last is a no-op (order unchanged, selection sane, no crash). → pinned in Task 4 repo + render tests.

## File Structure

```
packages/storage/src/feeds.ts          ProviderStateRepo.list() (+Task 1); FeedCacheRepo.clear() (Task 4)
packages/storage/src/shelves.ts        ShelfLayoutRepo.move() (Task 4)
apps/tui/src/services/toasts.ts        ToastService (Task 1)
apps/tui/src/services/health.ts        deriveProviderHealth pure function (Task 1)
apps/tui/src/services/playback.ts      chapter-list observe → introEndAt; skipIntro(); nextPlayable.posterUrl (Tasks 2–3)
apps/tui/src/ui/player.tsx             Player skip-intro hint + `i` key (Task 2); UpNextScreen poster (Task 3)
apps/tui/src/ui/App.tsx                health marker, toast stack + wiring, Up Next cancel→Details (Tasks 1, 3)
apps/tui/src/ui/screens.tsx            Settings K/J shelf reorder + feed-cache clear row (Task 4)
apps/tui/src/main.tsx                  BuiltServices += toasts/providerStates/providers/feedCache (Tasks 1, 4)
apps/tui/test/fake-mpv.ts              chapters support + absolute seek (Task 2)
apps/tui/test/toasts.test.ts, health.test.ts   (Task 1)
apps/tui/test/playback-service.test.ts, app-render.test.tsx   (Tasks 1–4 pins)
README.md                              Phase 7 status/keys/checklists (Task 5)
```

---

### Task 1: Provider health marker + ToastService

**Files:**
- Create: `apps/tui/src/services/toasts.ts`, `apps/tui/src/services/health.ts`
- Modify: `packages/storage/src/feeds.ts` (`ProviderStateRepo.list()`)
- Modify: `apps/tui/src/ui/App.tsx` (AppServices fields, header marker, toast stack, wiring)
- Modify: `apps/tui/src/main.tsx` (`BuiltServices` += `toasts`, `providerStates`, `providers`)
- Test: `apps/tui/test/toasts.test.ts`, `apps/tui/test/health.test.ts`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: `ProviderStateRepo.get/upsert` (existing), `DownloadService.subscribe` rows (existing), `PlaybackService.snapshot()` (existing).
- Produces:
```ts
// packages/storage/src/feeds.ts
list(): ProviderStateRow[]   // ORDER BY provider

// apps/tui/src/services/health.ts
export type ProviderHealthStatus = "healthy" | "degraded" | "open";
export interface ProviderHealth {
  id: string; label: string; status: ProviderHealthStatus; cooldownRemainingSec: number;
}
export function deriveProviderHealth(
  row: ProviderStateRow | null, id: string, label: string, nowMs: number,
): ProviderHealth
// null row → healthy/0; cooldownUntil parses to > nowMs → open + ceil remaining sec;
// failureCount > 0 → degraded; else healthy. Unparseable cooldownUntil → ignore cooldown.

// apps/tui/src/services/toasts.ts
export type ToastKind = "error" | "done" | "info";
export interface Toast { id: number; kind: ToastKind; message: string }
export class ToastService {
  constructor(opts?: { ttlMs?: number; max?: number })   // defaults ttlMs 4000, max 3
  push(kind: ToastKind, message: string): number          // returns toast id; drops oldest beyond max
  dismiss(id: number): void
  list(): Toast[]
  subscribe(cb: (toasts: Toast[]) => void): () => void    // fires immediately with current list (DownloadService pattern)
}

// App.tsx AppServices +=
//   toasts: ToastService; providerStates: ProviderStateRepo;
//   providers: { id: string; label: string }[]
// main.tsx BuiltServices += same three; providers = [{ id: luciferProvider.id, label: "lucifer" }]
```

- [ ] **Step 1: Write failing tests**
  - `toasts.test.ts`: push/list order; expiry with `ttlMs: 30` (await ~60ms → gone); `max: 3` drops oldest on 4th push; dismiss removes; subscribe fires immediately, unsubscribe stops callbacks.
  - `health.test.ts`: null row → healthy/0; `failureCount: 2` no cooldown → degraded; `cooldownUntil` now+90s → open, remaining 90; cooldown in past + failures 0 → healthy; garbage `cooldownUntil: "soon"` → healthy (no NaN).
  - `app-render.test.tsx`: extend `makeServices()` + the two inline `AppServices` literals with `toasts: new ToastService()`, a real `ProviderStateRepo` over the test DB, `providers: [{ id: "lucifer-donghua", label: "lucifer" }]`. New tests: (a) default header frame contains `● lucifer`; (b) upsert state with future cooldown → frame contains `cooling`; (c) mount with pre-existing open circuit → **no** toast; then clear + re-open → exactly one error toast; (d) download stub emits a row transitioning to `done` → frame contains `Downloaded`; (e) playback stub failing play (snapshot error) → error toast with the message.
- [ ] **Step 2: Run tests verify fail** — `bun test apps/tui/test/toasts.test.ts apps/tui/test/health.test.ts apps/tui/test/app-render.test.tsx` → FAIL (modules/fields missing).
- [ ] **Step 3: Implement**
  - `feeds.ts`: add `list()` (`ORDER BY provider`).
  - `health.ts`: pure derivation per interface above (`Date.parse`, `Number.isNaN` guard, `Math.ceil((until-now)/1000)`, clamp ≥0).
  - `toasts.ts`: id counter, per-toast `setTimeout` expiry clearing its timer on dismiss/dispose-by-cap; emit on every mutation (push/dismiss/expire/cap-drop).
  - `main.tsx`: construct `ToastService`, expose `providerStates` (reuse existing instance), `providers`.
  - `App.tsx`: subscribe toasts → state; render stack above footer (`✗`/`✓`/`•` by kind). Health: `const [now, setNow] = useState(Date.now())` + 1s interval effect; derive per provider via `providerStates.get(id)`; replace static `● lucifer` text with colored per-provider markers (healthy `#3fb68b`, degraded `#d9a13b`, open `#d9534f`; open suffix `(cooling 2m)` ≥60s else `(cooling 45s)`; degraded suffix `(degraded)`). Circuit-open edge: `useRef` map id→status, baseline on first derivation; on transition into `open` push error toast `Provider unavailable — cooling down, will retry shortly`. Download transitions: extend existing downloads subscribe callback with a prev-status `useRef<Map<number,string>>`; `done` → push done `` `Downloaded ${titleName} EP${epLabel}` ``; `failed` → push error `` `Download failed: ${firstLine(error)}` `` (no toast for cancelled/paused/queued). Playback: `handlePlay`/`handlePlayNext` capture the boolean result, then `const s = playback.snapshot(); if (!ok && s.error) toasts.push("error", s.error)`.
- [ ] **Step 4: Run tests verify pass** — `bun test` full + `bun run typecheck` → green (test stubs updated).
- [ ] **Step 5: Commit** — `feat(tui): provider health marker + global ToastService (playback/download/circuit events)`

### Task 2: Skip Intro

**Files:**
- Modify: `apps/tui/src/services/playback.ts` (snapshot `introEndAt`, chapter observe, `skipIntro()`)
- Modify: `apps/tui/src/ui/player.tsx` (`PlayerScreenProps.onSkipIntro`, `i` key, hint)
- Modify: `apps/tui/src/ui/App.tsx` (pass `onSkipIntro`)
- Modify: `apps/tui/test/fake-mpv.ts` (chapters + absolute seek)
- Test: `apps/tui/test/playback-service.test.ts`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: existing `#wireIpc` observe ids 1–6; fake `FakeMpvServer` property-change machinery.
- Produces:
```ts
// PlaybackSnapshot +=  introEndAt: number | null
// PlaybackService.skipIntro(): Promise<void>   // seek absolute to introEndAt when active; else no-op
// PlayerScreenProps +=  onSkipIntro(): void
```

- [ ] **Step 1: Write failing tests**
  - `fake-mpv.ts`: add `chapters: { title: string; time: number }[] | null = null` on `FakeMpvServer`; `#propValue("chapter-list")` returns it; `emitChapters()` sends property-change; seek with `b === "absolute"` sets `timePos = a` (relative unchanged).
  - `playback-service.test.ts`: with chapters `[{time:0},{time:90},{time:1200}]` → after play, `snapshot().introEndAt === 90`; `emitTimePos(95)` → `null`; `emitTimePos(10)` → `90` again; `skipIntro()` → server commands contain `["seek", 90, "absolute"]` and (fake applies absolute) `introEndAt` becomes `null`. No chapters (default) → always `null`. Chapters `[{time:0},{time:300}]` → `null` at t=10. Single chapter → `null`.
  - `app-render.test.tsx`: player screen with active `introEndAt` (drive via fake server in an existing playback-render test setup or stub snapshot) → frame contains `[i] Skip intro`; pressing `i` calls the skip path (seek command recorded on fake server).
- [ ] **Step 2: Run tests verify fail** — `bun test apps/tui/test/playback-service.test.ts apps/tui/test/app-render.test.tsx` → FAIL.
- [ ] **Step 3: Implement**
  - `playback.ts`: `idleSnapshot()` gains `introEndAt: null`. Service field `#introCandidate: number | null = null`, reset in `#stopLocked` and wherever `#current` is cleared (external exit/stream error). In `#wireIpc`: `ipc.observe(7, "chapter-list")`; handler accepts only arrays of objects with finite numeric `time ≥ 0`; candidate = `len >= 2 && times[1] <= 120 ? times[1] : null`; then `#refreshIntro()`. `#refreshIntro()`: `active = candidate !== null && snap.timePos < candidate && snap.timePos <= 90 && (snap.status === "playing" || snap.status === "paused") ? candidate : null`; `#setSnap({ introEndAt: active })` only when changed. Call `#refreshIntro()` from the `time-pos` handler and the `pause` handler. `skipIntro()`: `const end = this.#snap.introEndAt; if (end !== null) this.#current?.ipc.command("seek", end, "absolute")`.
  - `player.tsx`: `i` key → `props.onSkipIntro()`; hints text appends `[i] Skip intro · ` segment only when `snap.introEndAt !== null`.
  - `App.tsx`: `onSkipIntro={() => void playback.skipIntro()}`.
- [ ] **Step 4: Run tests verify pass** — full `bun test` + typecheck.
- [ ] **Step 5: Commit** — `feat(tui): Skip Intro prompt (chapter-aware, i key)`

### Task 3: Up Next polish (poster + cancel→Details)

**Files:**
- Modify: `apps/tui/src/services/playback.ts` (`nextPlayable.posterUrl` in `#handleEof`)
- Modify: `apps/tui/src/ui/player.tsx` (`UpNextScreen` poster)
- Modify: `apps/tui/src/ui/App.tsx` (`handleUpNextCancel` → replace-to-Details; pass `images`/`protocol`)
- Test: `apps/tui/test/playback-service.test.ts`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: `TitleRow.poster` (existing), `Poster` component + `ImageService` (existing), uiReducer `replace` action (existing).
- Produces:
```ts
// PlaybackSnapshot.nextPlayable: { playableId: number; label: string; posterUrl: string | null } | null
// UpNextScreenProps +=  images?: ImageService; protocol?: ImageProtocolMode
```

- [ ] **Step 1: Write failing tests**
  - `playback-service.test.ts`: EOF with a next episode → `snapshot().nextPlayable.posterUrl` equals the title's poster URL seeded in the test title row (null when title has no poster).
  - `app-render.test.tsx`: existing Up Next flow — frame shows next-episode title + `EP<label>`; pressing `esc` lands on Details (episode list visible for that title, Player gone) and does not reopen Up Next on subsequent frames.
- [ ] **Step 2: Run tests verify fail** — FAIL (posterUrl missing; esc pops back).
- [ ] **Step 3: Implement**
  - `playback.ts` `#handleEof`: `posterUrl: this.#titles.get(current.titleId)?.poster ?? null` in the `nextPlayable` object.
  - `player.tsx` `UpNextScreen`: when `nextPlayable?.posterUrl && props.images`, render `<Poster>` (14×8, label = episode label) left of the existing text column (row layout mirroring PlayerScreen).
  - `App.tsx`: `handleUpNextCancel`: `void playback.stop().catch(() => {}); if (snap.titleId !== null) dispatch({ type: "replace", screen: { name: "details", titleId: snap.titleId } }); setSearchFocused(false);` Pass `images={props.services.images} protocol={imageProtocol}` to `UpNextScreen`.
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck (update any existing Up Next cancel expectations to Details-landing).
- [ ] **Step 5: Commit** — `feat(tui): Up Next poster + cancel lands on Details`

### Task 4: Shelf reorder in Settings + feed-cache clear

**Files:**
- Modify: `packages/storage/src/shelves.ts` (`move`), `packages/storage/src/feeds.ts` (`FeedCacheRepo.clear()`)
- Modify: `apps/tui/src/ui/screens.tsx` (Settings `K`/`J` + clear-feed-cache row + hint)
- Modify: `apps/tui/src/ui/App.tsx` (pass `feedCache`), `apps/tui/src/main.tsx` (shared `feedCache` instance in `BuiltServices`/`AppServices`)
- Test: `packages/storage/test/shelves.test.ts` (or existing shelves test file), feed repo test, `apps/tui/test/app-render.test.tsx` (Settings cases)

**Interfaces:**
- Consumes: `ShelfLayoutRepo.getLayout/setOrder` (existing), `Seeded` defaults (existing).
- Produces:
```ts
// shelves.ts
move(shelfId: string, dir: 1 | -1): void   // swap position with neighbour; boundary/unknown id = no-op (transactional)

// feeds.ts
clear(): number   // DELETE FROM feed_cache; returns deleted row count

// AppServices += feedCache: FeedCacheRepo  (same instance FeedService uses)
// SettingsScreen props += feedCache?: FeedCacheRepo
```

- [ ] **Step 1: Write failing tests**
  - Storage: `move` swaps adjacent positions (`getLayout` order reflects), `move` first-up/last-down no-op, unknown id no-op; `FeedCacheRepo.clear()` returns count and empties `get`.
  - Settings render (existing settings test setup with real repos): focus a shelf row, press `J` → layout order changes in repo; press `K` on first shelf → order unchanged; “Clear feed cache” row activates → feed rows gone, status text contains `Feed cache cleared`.
- [ ] **Step 2: Run tests verify fail** — FAIL.
- [ ] **Step 3: Implement**
  - `shelves.ts move`: `getLayout()` → index lookup → bounds check → swap ids in array → `setOrder(ids)` (existing transactional writer).
  - `feeds.ts clear`: `const r = this.db.query("DELETE FROM feed_cache").run(); return r.changes;` (adjust to bun:sqlite `run()` return shape used elsewhere if needed).
  - `main.tsx`: `const feedCache = new FeedCacheRepo(db)` once; pass to `FeedService` and expose in `BuiltServices`/`AppServices`.
  - `screens.tsx` Settings: rows += `...(props.feedCache ? [{ key: "__clearFeedCache", label: "Clear feed cache" }] : [])` after the image-cache row; `formatAny("__clearFeedCache")` → `""` (or entry count if cheap — keep `""`); `apply` handles it: `const n = props.feedCache.clear(); setCacheStatus(\`Feed cache cleared (${n} entries)\`)`. Keyboard: compute `name` with shift-uppercasing for `k`/`j` (Queue pattern); `K`/`J` when selected row key starts `shelf:` → `props.shelves?.move(id, dir)` then `setLayout(props.shelves?.getLayout() ?? layout)` and move selection to the shelf's new index in the refreshed rows. Settings header hint appends `· K/J reorder shelves`.
  - `App.tsx`: pass `feedCache={props.services.feedCache}` to `SettingsScreen`.
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck.
- [ ] **Step 5: Commit** — `feat(tui): Settings shelf reorder (K/J) + feed-cache clear`

### Task 5: README + docs gate

**Files:**
- Modify: `README.md`
- Test: full gate (no new tests)

- [ ] **Step 1: Update README**
  - Status line → Phase 7 complete (health marker, toasts, Skip Intro, Up Next polish, shelf reorder, cache clear).
  - Keys table: `i` (Player: skip intro when shown), `K`/`J` (Settings: reorder shelf; Queue row already lists reorder — keep separate row), note header health dot meaning. Fix stale “Schema v2” → actual current version (check `SCHEMA_VERSION` in `packages/storage/src/db.ts` at edit time).
  - Phase 7 exit checklist (all items checked after gate): health marker states from `provider_state`; toasts on playback/download/circuit events; Skip Intro inert without chapters; Up Next poster + cancel→Details; shelf reorder persisted; feed+image caches clearable; `bun test` + typecheck green.
  - Deferred section: Gallery/Characters/Trailer + MAL/AniList sync (pending metadata provider, spec §1); download-log retention + process-group signals remain ledger minors.
- [ ] **Step 2: Gate + smoke**
  - Run: `bun test && bun run typecheck` → all green.
  - Live PTY smoke (isolated `TUI_STREAM_DB`/`HOME`, pattern from Phase 6 smoke): search → open Details → play (mpv) → confirm Player renders, no Skip Intro hint (chapterless), header shows healthy `● lucifer`; quit cleanly. Ground truth = DB rows + process state, not PTY text.
- [ ] **Step 3: Commit** — `docs: README Phase 7 status, keys, checklists`

---

## Review Focus closure

After Task 5: whole-branch review of `phase-7-polish` vs `main` (fresh reviewer), fix Critical/Important with RED→GREEN tests, then merge to `main` and re-verify the gate. Deferred minors from Phases 5–6 ledgers stay deferred (log tail-read, process-group signals, concurrent-instance safety, Phase 5 Ghostty visual manual check).
