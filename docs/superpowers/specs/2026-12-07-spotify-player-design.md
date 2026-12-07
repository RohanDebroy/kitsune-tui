# Spotify-style persistent player, play queue, and resolve prefetch — design

Date: 2026-12-07
Status: design approved in chat 2026-12-07; written-spec review pending.

## 1. Context (current state)

- Playback plays in a separate mpv window; the TUI shows a remote-control
  `PlayerScreen` (poster, status/bar, volume/subs/audio lines, transport
  keys). `UpNextScreen` counts down at episode end and auto-plays the next
  unwatched episode (`chooseNextPlayable`).
- Every play resolves stream URLs from scratch:
  `PlaybackService.#resolveCandidates` checks a local download first, else
  `Aggregator.resolveFor(provider, externalRef)` (yt-dlp extraction in the
  provider). Nothing is cached, so each play — especially "next" — pays
  full resolve latency.
- `PlaybackSnapshot` carries now-playing metadata + `nextPlayable` (used by
  Up Next). Progress is saved on a timer; reaching `watchedAtPct` marks the
  episode watched and deletes its progress row.
- App chrome is a two-row header (brand + tabs), content, and a footer hint
  line. Screens budget their content height from the full terminal height
  minus a fixed chrome allowance.

## 2. Goals / non-goals

Goals:

1. A Spotify-style persistent mini-player available on every view while a
   queue exists, expandable to a full player with a queue panel.
2. A real play queue: playing an episode queues its whole season in order
   with the playhead on the played episode; manual queueing (single or
   selected, across series/seasons) is supported and persisted.
3. Resolve-URL prefetching so next/prev starts are instant: last/current/
   next entries stay warm in a small cache.

Non-goals:

- Shuffle/repeat (linear playback only — decided in brainstorming Q6).
- Mouse transport controls (keyboard only, as today).
- Add-to-queue keys on Home/Search in v1 (Details `a` is the manual-queue
  entry point; playing from anywhere still builds the season queue).
- Schema changes beyond the queue tables in §4; downloaded-file handling
  (Downloads feature) is unchanged.

## 3. Queue model

An entry is `{ titleId, playableId }`. The queue is an ordered list plus a
playhead index.

- **Play with no matching entry:** pressing play on an episode that is not
  in the current queue **replaces** the queue with that title's full season
  in list order (all episodes, watched included) and sets the playhead to
  the played episode. Playback proceeds forward through the list.
- **Play an episode already queued:** the queue is kept; the playhead jumps
  to that entry.
- **Manual add (`a` in Details):** queues the space-selected episodes, or
  the focused episode when nothing is selected, appended in list order and
  de-duplicated by playableId. Entries may come from any series/season
  (each Details visit can add). Adding never interrupts current playback;
  if the queue was empty, the playhead points at the first entry (stopped).
- **Advance:** strictly linear. Manual next/prev (`n`/`N`) step the
  playhead ±1 (bounds are no-ops). Auto-advance at episode end moves to the
  next entry regardless of watched state (§6 covers the watched case). At
  the last entry, playback ends (ended snapshot; mini-bar shows the final
  entry and `p` replays it).
- **Queue panel ops (full player):** `↑↓` browse entries, `enter` play from
  the browsed entry (playhead moves), `x` remove entry (playhead adjusts;
  removing the playing entry stops playback), `K/J` reorder entries.

## 4. Persistence

- Migration adds `play_queue(position INTEGER PRIMARY KEY, title_id,
  playable_id)` and a singleton `play_queue_state(id=1, current_index)`.
- `PlaybackService` saves entries + playhead on every queue mutation
  (best-effort; DB failures must not break playback) and loads on startup,
  pruning entries whose playable no longer exists (playhead clamped).
- Loaded queue with no active playback yields an idle snapshot whose
  mini-bar shows the playhead entry (stopped state, `p` starts it).

## 5. Resolve prefetch cache

`PlaybackService` keeps an in-memory cache `playableId → { urls, resolvedAt }`:

- **Lookup:** local download first (unchanged, uncached). Otherwise a cache
  entry younger than 45 minutes is used directly; older/missing entries go
  through `Aggregator.resolveFor` and are stored.
- **Launch fallback:** if every candidate URL from cache fails to launch,
  re-resolve fresh once (bypassing cache, replacing the entry) and retry.
- **Prefetch triggers (fire-and-forget, de-duplicated inflight):**
  after a successful launch (previous + next queue entries), when the
  progress tick first crosses 90% (next entry — backstop), and when the
  next entry changes while playing (queue edits/jumps re-evaluate).
  Prefetch errors are swallowed; a later real play re-resolves on demand.
- **Eviction:** keep at most 5 entries, evicting least-recently-resolved.

## 6. Watched-next notice (non-interruptive)

When **auto-advance** (episode ended) lands on an already-watched entry,
playback starts immediately and a banner appears above the mini-bar:
`EP<label> already watched — [s] Skip to next unwatched · [esc] Close`
(amber styling). While visible (and not typing): `s` jumps to the next
unwatched entry (if none exists, dismiss only and keep playing), `esc`
dismisses. Manual next/prev never triggers it. The banner clears on track
change, skip, close, or queue end.

## 7. UI

### 7.1 Mini-player (persistent)

Visible whenever the queue is non-empty, above the footer, on every view
(hidden only while the full player is expanded):

- Line 1: poster thumb (or EP chip), `<Title> EP<label>`, queue position
  (`5/52`), state glyph, transport `⏮ ▶/⏸ ⏭`.
- Line 2: seek bar sized to the available width, `current / duration`.

### 7.2 Full player (`v` expands, replaces content)

- Left: poster, episode title, series name, wide seek bar with times,
  transport row, volume/subs/audio line, skip-intro line when present.
- Right: queue panel — header (`QUEUE — <current title or Mixed> · <i>/<n>`),
  entries in order (current highlighted with `▶`, watched entries dimmed
  with `✓`, next entry tagged), windowed for long queues.
- Focus modes: transport (default; today's PlayerScreen keys) ↔ queue
  (toggle with `Tab` or `q`): `↑↓` browse, `enter` play from entry,
  `x` remove, `K/J` reorder. `esc` in queue mode returns focus to
  transport; `esc`/`v` in transport mode collapses back to the previous
  browsing screen.

### 7.3 Global transport keys

Active on all views **unless** a text input/editor is focused (Search input
or the Settings path editor — the existing editor lock applies) — and
screen-local bindings win where they already exist (Queue `p` play,
Details space-select, full-player space pause):

- `p` pause/resume (where not locally bound)
- `n` / `N` next / previous queue entry
- `v` expand/collapse full player

On the full-player screen itself the App-level transport keys are disabled
(its local handlers own space/`n`/`N`); only `v` collapse remains global.
While the watched-next banner is visible it claims `s` (skip) ahead of the
full player's subtitle cycle, which yields until the banner closes.

The watched-next banner (§6) temporarily claims `s`/`esc` ahead of the
usual bindings while visible.

### 7.4 Height budgets

Every screen that budgets content height from the terminal height must
subtract the mini-bar (3 rows incl. spacing) and watched banner (1 row)
when visible — e.g. via a shared chrome-rows helper consumed by Settings,
Queue, Details chips, and Home/Search windowing. At 80×24 the focused row
must always remain visible with the bar shown.

## 8. Snapshot changes

`PlaybackSnapshot` gains: `queueLength: number`, `queueIndex: number`
(-1 when none), `watchedNotice: { playableId, label } | null`. Existing
fields keep their meanings (`nextPlayable` becomes derivable from the queue
but stays for Up Next compatibility during transition — the plan may drop
it once the queue panel lands; behavior, not field names, is pinned here).
The legacy Up Next countdown overlay is superseded by queue auto-advance;
it remains only if the queue is empty (should not happen once playback has
started through the queue paths — plan to remove or repurpose).

## 9. Testing

- Service: season-queue build (order, playhead, watched included), play-
  queued-entry jump keeps queue, manual add dedupe/order, next/prev bounds,
  auto-advance into watched entry emits notice + skip scans to next
  unwatched, persistence round-trip (save → new service instance → same
  queue/playhead, missing playables pruned).
- Prefetch: fake aggregator counting resolves — second play of same episode
  hits cache (no re-resolve), 90% tick prefetches next exactly once,
  cache-entry launch failure re-resolves once and succeeds, local-file
  playables never call resolve.
- Render/App: mini-bar visible on Home/Details/Search with queue, hidden
  when empty; `p`/`n`/`v` work on Home but not while Search is focused or
  the Settings editor is open; full-player queue ops (play-from-entry,
  remove, reorder); watched-next banner actions (`s`/`esc`); 80×24 focused
  row visible with mini-bar on Settings/Queue/Details.
- Full gate: `bun test && bun run typecheck`.

## 10. Manual verification (Ghostty)

- Play EP5 of a season: mini-bar appears on other views; browsing away and
  back keeps playback; `p` pauses from Home.
- Let an episode end into a watched next entry: it starts playing with the
  banner; `s` skips to the next unwatched; `esc` dismisses.
- Next-episode start is near-instant after the 90% point (no resolve spinner
  delay) on a streamed (non-downloaded) episode.
