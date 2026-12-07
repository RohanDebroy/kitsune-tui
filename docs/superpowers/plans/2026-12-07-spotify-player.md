# Spotify-Style Persistent Player + Queue + Prefetch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persistent mini-player on every view, expandable full player with queue panel, a persisted cross-series play queue (season-built or manual), and resolved-URL prefetching so next/prev starts are instant.

**Architecture:** `PlayQueueRepo` (schema v4) + queue state inside `PlaybackService` (build/jump/advance/persist), a resolve cache with prefetch triggers inside the same service, then UI: `MiniPlayer` + watched-next banner in App chrome, redesigned full player with queue panel, global transport keys gated by focus. Linear playback only — no shuffle/repeat.

**Tech Stack:** TypeScript, Bun test + `@opentui/react` test renderer, SQLite (bun:sqlite) migrations via `runMigrations`, mpv JSON IPC (existing), `FakeMpv` test harness.

**Spec:** `docs/superpowers/specs/2026-12-07-spotify-player-design.md`

## Global Constraints

- Work on branch `spotify-player` (already cut from `main` at spec commit); whole-branch review before merge.
- Queue semantics (spec §3): play on unqueued episode replaces queue with the title's full season in list order, playhead on that episode; play on queued episode jumps playhead, queue kept; manual add de-dupes by playableId; advance is linear through all entries (watched included); no shuffle/repeat/wrap.
- Watched-next banner: auto-advance into a watched entry plays immediately and sets `watchedNotice`; `s` skips to next unwatched (or just dismisses if none), `esc` dismisses; manual next/prev never sets it.
- Prefetch: cache TTL 45 minutes, max 5 entries (LRU by last use); triggers = after successful launch (prev+next), progress ≥90% (next, deduped), next-entry change while playing. Cache-launch total failure → one fresh re-resolve + retry.
- Global transport keys (not typing, not in full player): `p` pause/resume (not on Queue screen, where `p` is local play), `n`/`N` next/prev, `v` expand/collapse. Screen-local bindings always win.
- Mini-bar/banner consume chrome rows (mini 3, banner 1) via a shared extra-rows context subtracted in every screen height budget.
- Gate per task: focused tests pass; final gate `bun test && bun run typecheck`.

## Review Focus

1. **End-of-episode races** — auto-advance firing while the user simultaneously presses next/stop/prev must not double-launch mpv or skip an entry (existing `#generation` + `#enqueue` serialization is the guard; test ended+manual-next coalescing).
2. **Banner key theft** — while the watched-next banner is visible, `s`/`esc` belong to it (ahead of full-player subs `s` and App back), but must release cleanly on track change so normal keys resume.
3. **Chrome budget regression** — with mini-bar visible at 80×24, the focused row must stay visible on Settings/Queue/Details/Home/Search (App-level test, since standalone screen tests can't see App chrome).
4. **Stale signed URLs** — a cached URL past its real expiry must fail over to one fresh re-resolve, never a dead-end "No playable sources" error when a fresh resolve would work.
5. **Persisted queue rot** — restored entries whose playable/title was deleted since must prune + clamp the playhead at startup, never crash or play the wrong episode.

---

### Task 1: Queue persistence (schema v4 + `PlayQueueRepo`)

**Files:**
- Modify: `packages/storage/src/db.ts` (`SCHEMA_VERSION` 3 → 4; v4 step in `runMigrations` after the v3 step)
- Create: `packages/storage/src/play-queue.ts`
- Modify: storage index re-exports (mirror how `downloads.ts`/`progress.ts` are exported — check the index/barrel the service imports use)
- Test: `apps/tui/test/play-queue.test.ts` (new)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - Migration v4 SQL (exact):
    ```sql
    CREATE TABLE IF NOT EXISTS play_queue (
      position INTEGER PRIMARY KEY,
      title_id INTEGER NOT NULL REFERENCES title(id) ON DELETE CASCADE,
      playable_id INTEGER NOT NULL REFERENCES playable(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS play_queue_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      current_index INTEGER NOT NULL DEFAULT 0
    );
    ```
  - `interface PlayQueueEntry { titleId: number; playableId: number }`
  - `class PlayQueueRepo { constructor(db); load(): { entries: PlayQueueEntry[]; currentIndex: number }; save(entries: PlayQueueEntry[], currentIndex: number): void; clear(): void }` — `save` replaces all rows + state in one transaction; `load` orders by position, defaults `{ entries: [], currentIndex: 0 }` when no state row.

- [ ] **Step 1: Write the failing tests**

In `apps/tui/test/play-queue.test.ts` (temp DB via `openDb` + `runMigrations`, seed a title + playables through repos):
- `play queue round-trips entries and playhead` (save 3 entries idx 1 → load deep-equals)
- `play queue save replaces previous state` (save twice, load shows only second)
- `play queue clear empties entries and resets index` (load → `[]`, 0)
- `migration to v4 is idempotent on an existing v3 database` (create DB, run migrations, insert queue rows via repo, run `runMigrations` again → rows intact, `SCHEMA_VERSION === 4`)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/play-queue.test.ts`
Expected: FAIL (module/table missing).

- [ ] **Step 3: Implement migration + repo**

Per Interfaces. Follow the existing per-version transaction pattern in `runMigrations` (step + `setVersion(4)` together).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/play-queue.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/storage/src/db.ts packages/storage/src/play-queue.ts apps/tui/test/play-queue.test.ts
git commit -m "feat(storage): play_queue tables (schema v4) + PlayQueueRepo"
```

### Task 2: PlaybackService queue core + persistence

**Files:**
- Modify: `apps/tui/src/services/playback.ts` (queue state, snapshot fields, play/next/prev rewire, EOF advance, watched notice, skip/dismiss, queue mutation APIs)
- Modify: `apps/tui/src/main.tsx` (pass `playQueue: new PlayQueueRepo(db)` into `PlaybackService` deps)
- Test: `apps/tui/test/playback-service.test.ts` (extend `setup()`; add cases; update UpNext-era expectations)

**Interfaces:**
- Consumes: `PlayQueueRepo` (Task 1), existing `chooseNextPlayable` only for the `playNextForTitle` pick (unchanged).
- Produces:
  - Snapshot additions: `queueLength: number`, `queueIndex: number` (-1 when empty/none), `watchedNotice: { playableId: number; label: string } | null`. Existing fields keep meanings; `nextPlayable` is **removed** (queue replaces it — update all readers in this task).
  - Dep `playQueue?: PlayQueueRepo` (optional for existing test constructions; in-memory queue still works without it).
  - `addToQueue(entries: PlayQueueEntry[]): number` — appends de-duped (by playableId, against existing + within input), preserves playhead; if queue was empty playhead = 0. Returns added count. Persists.
  - `removeFromQueue(index: number): void` — bounds-checked no-op; removing the playing entry stops playback; playhead shifts/clamps. Persists.
  - `moveQueueEntry(from: number, to: number): void` — bounds-checked; playhead follows the moved entry / shifts when the moved range crosses it. Persists.
  - `skipWatched(): Promise<boolean>` — from the current entry, scan forward for the first unwatched entry and play it (clearing the notice); none → clear notice only, return false.
  - `dismissWatchedNotice(): void` — clears `watchedNotice`.
  - `playPlayable(titleId, playableId)` (existing signature): if playable is in queue → jump playhead there, queue unchanged; else replace queue with the title's `listForTitle` order, playhead at that playable. Persists before launch.
  - `playNextForTitle(titleId)` (existing): pick via `chooseNextPlayable` as today, then delegate to the same queue-build/jump path.
  - `nextEpisode()` / `previousEpisode()` (existing signatures): step playhead ±1 within queue (bounds no-op false); no watched-skipping.
  - EOF (`#handleEof`): save progress (auto-mark as today), then if a next queue entry exists, auto-play it immediately (serialized via `#enqueue`); if that entry is watched (`#watched.has`), set `watchedNotice` on successful launch. If none, ended snapshot with playhead on the last entry. The old `chooseNextPlayable` snapshot pick is deleted.
  - On construction: load queue from repo (if provided), prune entries whose playable no longer exists (`#playables` lookup per title list), clamp playhead, and seed idle snapshot title/episode/poster from the playhead entry.

- [ ] **Step 1: Write the failing tests**

Extend `setup()` in `playback-service.test.ts` to construct + pass a `PlayQueueRepo` and return it (existing constructions keep working via the optional dep). Update any existing UpNext/`nextPlayable` assertions to the queue model (search the file for `nextPlayable` and `Up Next`). Add:
- `playing an unqueued episode builds the full-season queue with playhead on it` (seed 4 eps via existing fake provider; play ep2 → snapshot `queueLength 4`, `queueIndex 1`, repo load matches)
- `playing a queued episode jumps the playhead without rebuilding` (queue from ep2; playPlayable ep4 → same entries, `queueIndex 3`)
- `next/previous step through the queue including watched entries` (mark ep3 watched first; next from ep2 plays ep3 anyway; prev returns to ep2; bounds: prev at first = false)
- `auto-advance at EOF plays the next entry and stops at queue end` (short fake behaviors; wait for second launch; then let last end → status `ended`, `queueIndex` stays last)
- `auto-advance into a watched entry sets watchedNotice; skipWatched jumps to next unwatched` (mark ep3 watched pre-play; play ep2 to EOF → ep3 playing with notice `{playableId: ep3}`; `skipWatched()` → ep4 playing, notice null. Separate case: all remaining watched → skip returns false, notice cleared, current keeps playing)
- `addToQueue dedupes and persists; remove/move adjust playhead` (unit-level through service + repo reload in a fresh service instance over the same DB: entries/pruned playhead survive; remove playing entry stops playback)
- `restored queue prunes entries with missing playables` (save queue, delete a playable row directly via repo/DB, new service instance → entry gone, index clamped)
- `manual next racing auto-advance does not double-launch or skip` (let ep1 end so auto-advance to ep2 begins, immediately call `nextEpisode()`; assert exactly one live mpv handle throughout (`fake.maxLiveHandles === 1`) and the landed episode is ep2 or ep3 — never both launched, never ep4)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/playback-service.test.ts`
Expected: FAIL (no queue fields/methods).

- [ ] **Step 3: Implement queue core**

Per Interfaces. Keep `#generation`/`#enqueue` serialization for all play/stop paths; queue mutations that accompany a play happen inside the same enqueued op. `idleSnapshot` gains the new fields defaults (`queueLength: 0, queueIndex: -1, watchedNotice: null`) — careful: idle resets from `#onExternalExit` must preserve queue fields + playhead entry metadata (rebuild snapshot from queue state via a `#syncQueueSnap()` helper used by idle/ended paths).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/playback-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/services/playback.ts apps/tui/src/main.tsx apps/tui/test/playback-service.test.ts
git commit -m "feat(tui): playback queue core (season build, jump, advance, persistence)"
```

### Task 3: Resolve cache + prefetch

**Files:**
- Modify: `apps/tui/src/services/playback.ts` (cache map, inflight dedupe, `#resolveCandidates` rework, launch retry, prefetch triggers)
- Test: `apps/tui/test/playback-service.test.ts` (extend fake provider with resolve counter; add cases)

**Interfaces:**
- Consumes: queue state (Task 2), `Aggregator.resolveFor(providerId, playableRef)` (existing).
- Produces: no new exported surface. Behavior pinned:
  - `#resolveCandidates(titleId, playable)`: local file short-circuit unchanged (uncached). Else cache hit when `now - resolvedAt < 45min` → stored URLs. Miss/expired → `resolveFor`, store `{ urls, resolvedAt: now }`, evict least-recently-used beyond 5 entries.
  - Launch loop (`#playLocked` candidate iteration): if all candidates fail **and** they came from cache, re-resolve bypassing cache once, replace the cache entry, retry the loop once.
  - `#prefetchIdle(titleId, playable)`: fire-and-forget; deduped via inflight map; swallow errors. Triggers: after successful launch (prev entry + next entry), progress tick crossing ≥90% (next entry; once per current entry — the dedupe makes repeats cheap), and queue mutations while playing that change the next entry (`addToQueue`/`removeFromQueue`/`moveQueueEntry`/playhead jumps evaluated in the same call).

- [ ] **Step 1: Write the failing tests**

Extend the fake provider in `playback-service.test.ts` setup with a resolve-call counter (wrap its `resolve` implementation; existing tests that assert resolve behavior keep passing via the counter starting at 0 per setup). Add:
- `second play of the same episode hits the resolve cache` (play ep1 to done-ish/stop, play ep1 again → resolve count unchanged after first play)
- `prefetch resolves next and previous after launch without extra plays` (play ep2 of 4 → eventually resolve counter includes ep1+ep3 prefetches exactly once each; no extra mpv launches)
- `90% tick prefetches next once` (long ep2, drive fake progress past 90% via existing progress-simulation pattern in this file; next resolved once even across further ticks)
- `cached URL launch failure re-resolves fresh and succeeds` (first launch behavior `exit-early` for the cached URL, fresh resolve returns a different URL that launches ok → play returns true, resolve count incremented by the retry)
- `local downloaded file bypasses resolve entirely` (seed `localFileFor` via setup's existing seam if present, else repo done-path row → resolve count 0 across two plays)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/playback-service.test.ts`
Expected: FAIL (resolve counts / cache assertions).

- [ ] **Step 3: Implement cache + prefetch**

Per Interfaces. Keep the existing `#generation` checkpoint behavior in the launch loop (retry must also respect generation aborts). Prefetch must never launch mpv or mutate the snapshot.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/playback-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/services/playback.ts apps/tui/test/playback-service.test.ts
git commit -m "feat(tui): resolve-URL cache + next/prev prefetch (90% backstop)"
```

### Task 4: Mini-player chrome + watched banner + global transport keys

**Files:**
- Create: `apps/tui/src/ui/chrome.ts` (extra-rows context + hook)
- Modify: `apps/tui/src/ui/player.tsx` (add `MiniPlayer` + `WatchedBanner` dumb components)
- Modify: `apps/tui/src/ui/App.tsx` (layout: mini-bar + banner above footer; global transport keys; remove UpNext countdown effect/handlers/render)
- Modify: `apps/tui/src/ui/screens.tsx` (subtract extra chrome rows in Settings/Queue/Details/Home/Search height budgets)
- Test: `apps/tui/test/app-render.test.tsx` (mini-bar visibility/keys, banner actions, 80×24 focused-row visibility), `apps/tui/test/player-render.test.tsx` (mini/bar rendering states)

**Interfaces:**
- Consumes: snapshot fields (Task 2), editor lock ref (existing), `uiReducer` actions (`open`/`back` for expand/collapse).
- Produces:
  - `ui/chrome.ts`: `ChromeRowsContext` (number, default 0), `useExtraChromeRows(): number`, constants coneptually: mini-bar = 3 rows, banner = 1 row.
  - `MiniPlayer(props: { snap, onTogglePause, onNext, onPrev, onExpand })` — renders nothing when `snap.queueLength === 0`. Row 1: poster thumb (Poster 5×3 when `posterUrl`, else EP chip box), `<titleName> EP<label>`, `queueIndex+1/queueLength`, state glyph (`▶`/`⏸`/idle `■`… implementer picks glyphs, tests pin text), transport labels `⏮` pause/play `⏭`. Row 2: seek bar (`bar()`-style, width-adaptive cells) + `fmt(timePos) / fmt(duration)`.
  - `WatchedBanner(props: { label, onSkip, onClose })` — amber (`#ffb454`) text: `EP<label> already watched — [s] Skip to next unwatched · [esc] Close`.
  - App layout: content column gains banner (if `snap.watchedNotice`) then mini-bar (if queue non-empty) above footer; `ChromeRowsContext.Provider value={(mini?3:0)+(notice?1:0)}` wraps content. Screens subtract `useExtraChromeRows()` in their existing budget formulas (Settings `height-10/-12`, Queue `height-13`, Details `chipAreaH`, Home `innerH`, Search `listH` — exact lines greppable via `height -` in `screens.tsx`).
  - Global keys in App handler, order: editorLockedRef → watchedNotice (`s`→`playback.skipWatched()`, `escape`→`playback.dismissWatchedNotice()`, both consumed) → quitPrompt (existing) → helpOpen escape (existing) → transport (only if `!inputFocused` and `screenName !== "player"`): `p` (also `screenName !== "queue"`) → `playback.pauseToggle()`; `n`/`N` → `nextEpisode()`/`previousEpisode()`; `v` → expand (`dispatch open player` when queue non-empty) — then existing `keyToAction` dispatch. In `player` screen: `v`/`escape` collapse via existing back handling (local PlayerScreen keys unchanged except Task 5 queue focus).
  - Delete UpNext countdown: remove `upNextSeconds` state/effect, `handleUpNextPlayNow/Cancel`, UpNext render branch, and the ended-with-next auto-exit branch condition update (`ended && queueIndex >= queueLength-1` → stay; idle → back as today). `UpNextScreen` component deletion is Task 5 (with player redesign) unless unused-import cleanup forces it here.

- [ ] **Step 1: Write the failing tests**

In `app-render.test.tsx` (extend `makeServices` usages with seeded queue via its existing seed callback pattern — seed title/playables + a done/queued download rows is NOT needed; queue state comes from `PlaybackService` over the same DB: seed by calling the real service from `makeServices` return? `makeServices` returns full services incl. playback — in test, `await services.playback.playPlayable(...)` needs FakeMpv launches… simpler: seed `play_queue` rows directly via `PlayQueueRepo` in the seed callback, then a fresh `App` mounts with restored queue):
- `mini-bar shows restored queue on Home and hides when queue empty` (seed queue rows → frame contains title/EP + `1/3` position; empty queue services → frame lacks the bar)
- `global p/n/v work on Home but not while search is focused` (with queue seeded + FakeMpv-backed playback from makeServices: press `p` on Home → fake mpv pause command recorded (mirror existing playback assertions in this file if present, else assert snapshot via a subsequent expand? — implementer picks the observable seam the existing tests use); focus Search (`/`), type `p` → search input contains `p`, playback state unchanged)
- `80x24 with mini-bar visible keeps focused settings row visible` (seed queue, open Settings, navigate to last row (Clear feed cache) → frame contains it)
- Banner: seed queue with current entry watched-marked + next entry next-up… (auto-advance trigger is service-level, covered in Task 2 tests; here assert banner renders when snapshot carries notice — drive via real playback ended flow only if existing test seams make it cheap, else cover in player-render with a hand-built snapshot)

In `player-render.test.tsx`: `MiniPlayer` renders title/position/progress/paused glyph from a hand-built snapshot; renders nothing at `queueLength 0`. `WatchedBanner` renders label + `[s]`/`[esc]` text.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/app-render.test.tsx apps/tui/test/player-render.test.tsx`
Expected: FAIL (no mini-bar/banner/keys).

- [ ] **Step 3: Implement chrome context, mini-player, banner, App wiring, budget adjustments**

Per Interfaces. Keep `PlayerScreen` untouched in this task (Task 5 redesigns it).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/app-render.test.tsx apps/tui/test/player-render.test.tsx apps/tui/test/settings-render.test.tsx apps/tui/test/queue-render.test.tsx apps/tui/test/details-render.test.tsx apps/tui/test/home-render.test.tsx apps/tui/test/search-render.test.tsx`
Expected: PASS (budget changes must not break existing 80×24 pins — update only where the mini-bar legitimately changes visible counts, with the App-level test as the pin).

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/chrome.ts apps/tui/src/ui/player.tsx apps/tui/src/ui/App.tsx apps/tui/src/ui/screens.tsx apps/tui/test/app-render.test.tsx apps/tui/test/player-render.test.tsx
git commit -m "feat(tui): persistent mini-player + watched banner + global transport keys"
```

### Task 5: Full player redesign + queue panel; remove Up Next

**Files:**
- Modify: `apps/tui/src/ui/player.tsx` (`PlayerScreen` redesign; delete `UpNextScreen`)
- Modify: `apps/tui/src/ui/App.tsx` (remove any remaining UpNext references/imports; pass queue callbacks into PlayerScreen)
- Test: `apps/tui/test/player-render.test.tsx` (rewrite player cases; add queue-panel cases), `apps/tui/test/app-render.test.tsx` (UpNext-era tests updated/removed)

**Interfaces:**
- Consumes: snapshot queue fields + `addToQueue`/`removeFromQueue`/`moveQueueEntry` (Task 2), `MiniPlayer` layout neighbors (Task 4).
- Produces: `PlayerScreen` props extended with queue callbacks: `onPlayQueueIndex(index: number)`, `onRemoveQueueEntry(index: number)`, `onMoveQueueEntry(from: number, to: number)` (App wires them to `playback.playPlayable` for the entry's playable via a service `playQueueIndex(index)` — add that service method in Task 2 instead and consume it here; see Task 2 note in self-review).

Layout (spec §7.2): left column poster (14×18-ish via existing Poster sizing patterns), title/EP, series subline, wide seek bar + times, transport glyphs row, vol/subs/audio line, skip-intro line when present. Right queue panel: header `QUEUE — <current entry title or Mixed> · <i>/<n>` ("Mixed" when entries span >1 title), windowed entries (current `▶` highlighted wash, watched entries dimmed with `✓`, entry label = `EP<label>` plus title name when mixed), focus modes: transport (default; existing keys space/←→/↑↓/n/N/s/a/i, with `s` yielding to the watched banner while visible) ↔ queue (`Tab` or `q` toggles; `↑↓` browse, `enter` play from entry, `x` remove, `K/J` reorder; `esc` returns focus to transport first, then collapses via App back). `v` collapses from either mode (App global).

- [ ] **Step 1: Write/update the failing tests**

`player-render.test.tsx`: rewrite PlayerScreen cases (poster/title/bar/transport text at 100×40; queued entries render with current highlighted + watched dimmed; Tab focuses queue → arrows move queue cursor, enter calls `onPlayQueueIndex`, `x` calls remove, `K/J` move; `s` with `watchedNotice` present does not cycle subs (banner owns `s`)). `app-render.test.tsx`: replace UpNext countdown tests with queue auto-advance expectations (ended → next entry playing without countdown screen; queue-end ended stays on player). Delete/replace any `UpNextScreen` imports.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/player-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: FAIL (old PlayerScreen/UpNext still present).

- [ ] **Step 3: Implement full player + queue panel; delete UpNext**

Per Interfaces. Also add `playQueueIndex(index: number): Promise<boolean>` to `PlaybackService` in this task if Task 2 didn't (bounds-checked; sets playhead + plays entries[index]).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/player-render.test.tsx apps/tui/test/app-render.test.tsx apps/tui/test/playback-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/player.tsx apps/tui/src/ui/App.tsx apps/tui/src/services/playback.ts apps/tui/test/player-render.test.tsx apps/tui/test/app-render.test.tsx apps/tui/test/playback-service.test.ts
git commit -m "feat(tui): full player with queue panel; retire Up Next countdown"
```

### Task 6: Details `a` add-to-queue + docs + final gate

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (Details `a` branch; details footer hint)
- Modify: `apps/tui/src/ui/App.tsx` (details hint string)
- Modify: `README.md` (keys table: `a` add-to-queue (Details), `p`/`n`/`N`/`v` transport; player/queue feature notes)
- Test: `apps/tui/test/details-render.test.tsx` (add cases)

**Interfaces:**
- Consumes: `addToQueue` (Task 2).
- Produces: no new exported surface.

Details `a`: targets = `activeSelectedIds` if non-empty else focused episode; call `addToQueue(targets as entries with titleId)`; toast `` `Queued ${added} episode(s)` `` when added > 0, else `Already in queue` when targets exist but all deduped, no-op when no target. Footer details hint becomes `↑↓ episode · g/G first/last · enter play · space select · d/D download · a queue · w mark watched · r refresh · esc back`.

- [ ] **Step 1: Write the failing tests**

In `details-render.test.tsx` (seededService now also needs a PlaybackService? No — DetailsScreen receives `downloads`/`images` props only today; queue adds need a playback-ish prop. Add optional prop `onQueueEpisodes?: (playableIds: number[]) => void` to DetailsScreen; App wires it to `playback.addToQueue(entries)`; tests pass a spy prop):
- `a queues the focused episode` (spy receives `[ep51.id]`, toast `Queued 1 episode(s)`)
- `a queues the whole selection` (select both → spy receives both ids in list order, toast `Queued 2 episode(s)`)
- `a with everything already queued toasts Already in queue` (spy-side dedupe is service-side; at screen level simulate by wiring spy to a real PlaybackService over the same DB seeded with the queue — implementer picks the seam; assert toast text)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/details-render.test.tsx`
Expected: FAIL (`a` unbound).

- [ ] **Step 3: Implement `a` branch + App wiring + hint + README**

Per Interfaces. App wires `onQueueEpisodes={(ids) => playback.addToQueue(ids.map((playableId) => ({ titleId: <details titleId>, playableId })))}` — the DetailsScreen prop should therefore be `(titleId: number, playableIds: number[]) => void` to keep App wiring trivial; adjust Step 1 spy signature accordingly.

- [ ] **Step 4: Run the full gate**

Run: `bun test && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Manual verification checklist (human, Ghostty)**

- [ ] Play EP5 of a season: queue shows 1..52 with EP05 current; mini-bar present on Home/Details/Search/Queue/Settings.
- [ ] Let an episode end: next starts near-instantly (prefetch); into a watched next: banner shows, `s` skips, `esc` dismisses and playback continues.
- [ ] Details: select two episodes from different seasons (two Details visits), `a` each; queue panel shows mixed entries; restart app — queue restored.
- [ ] `p` pauses from Home; typing `p` in Search does not pause.

- [ ] **Step 6: Commit**

```bash
git add apps/tui/src/ui/screens.tsx apps/tui/src/ui/App.tsx apps/tui/test/details-render.test.tsx README.md
git commit -m "feat(tui): a adds episodes to the play queue (Details); docs"
```

Then: whole-branch review vs `main`, fix Critical/Important, present for merge (session pattern).

---

## Self-review notes

- Spec coverage: §3 queue model → Task 2 (+6 manual add); §4 persistence → Tasks 1–2; §5 prefetch → Task 3; §6 watched banner → Tasks 2+4; §7.1 mini-bar → Task 4; §7.2 full player → Task 5; §7.3 global keys → Task 4; §7.4 budgets → Task 4; §8 snapshot → Task 2; §9 testing → in-task; §10 manual → Task 6.
- Task 2 must also add `playQueueIndex(index)` (used by Task 5's panel) — folded into Task 2's service work despite being listed under Task 5's commit files; implementer adds it in Task 2.
- `nextPlayable` removal touches App UpNext effects (Task 4) and PlayerScreen (Task 5); grep for `nextPlayable` across src+tests at each step rather than assuming call sites.
