# Phase 7 (Polish) — Design Addendum

Date: 2026-12-06 · Branch: `phase-7-polish`
Parent spec: `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§8 Phase 7 row)
User decisions (2026-12-06 brainstorm):
- Scope: **full spec list** (all six §8 items), one plan mirroring Phases 1–6 task structure.
- Skip Intro UX: **prompt hint + keypress** (`i` on Player; `s` stays subtitles).
- Health marker: **color dot + state label** in header.
- Toasts: **errors + completions** only (no watchlist/settings noise).
- Up Next polish: **poster + labels** and **cancel → Details** (countdown-pause and caught-up→Details not selected).
- Deferred minors from earlier phases (log tail-read, process-group signals) **excluded**; they remain in the SDD ledgers.

## T1 — Provider health marker + global toasts

### Health marker
- Source of truth: `provider_state` rows (`failure_count`, `cooldown_until`), already persisted by the Aggregator circuit breaker (Phase 2/6 wiring in `main.tsx`).
- Derived status per provider:
  - `cooldown_until > now` → **open**: red dot + `● lucifer (cooling 2m)` (remaining rounded up to minutes; under 60s show seconds).
  - `failure_count > 0` → **degraded**: amber dot + `● lucifer (degraded)`.
  - otherwise → **healthy**: green dot + `● lucifer`.
- App holds `ProviderStateRepo` directly (same pattern as `SettingsRepo`/`ShelfLayoutRepo` already passed to App) and re-derives on a 1s interval so cooldown countdown ticks without masking navigation. Multiple providers: show the (single) configured provider; if more than one is ever registered, worst status wins — Lucifer-only today, keep the derivation per-provider-id list simple.
- Text color via OpenTUI `color` prop on the header `<text>`.

### ToastService
- New `apps/tui/src/services/toasts.ts`, subscribe pattern mirroring `DownloadService`: `push(kind: "error" | "done" | "info", message: string)`, listeners receive the current list; each toast auto-expires after ~4s (per-toast timer, cleared on unsubscribe/expire); at most 3 visible (oldest dropped).
- App subscribes and renders the stack bottom-right above the footer (bordered boxes, `✗`/`✓` prefix by kind).
- Wired events (exactly these):
  - **Playback failures**: `handlePlay`/`handlePlayNext` detect failure (snapshot `error` after play attempt) → error toast with the message. Player screen still renders its inline error.
  - **Download transitions**: App already subscribes to download rows; on status transition `downloading|queued → done` → `✓ Downloaded <title> EP<label>`; `→ failed` → `✗ Download failed: <error first line>`. (No toast for cancel/pause/retry.)
  - **Circuit open edge**: health derivation in App watches healthy/degraded → open transition → `✗ Provider unavailable — cooling down, will retry shortly`.
- Search provider-failure warnings remain inline on Search (existing behavior, not duplicated as toasts).

## T2 — Skip Intro

- `PlaybackService` additionally observes mpv properties `chapter-list` and `chapter` over IPC.
  - `chapter-list` items: `{ title?: string, time: number }[]` (mpv native format; tolerate missing/malformed → treat as no chapters).
  - **Intro detection**: `chapters.length >= 2 && chapters[1].time <= 120` → intro is chapter 0, `introEndAt = chapters[1].time`.
- Snapshot gains `introEndAt: number | null`, non-null only while `status` is playing/paused, `timePos < introEndAt`, and `timePos <= 90` (spec §3.5 "first 90s"). Seeking past it (or episode end) naturally clears it.
- `PlaybackService.skipIntro()`: if `introEndAt` active, IPC `seek <introEndAt> absolute`; no-op otherwise.
- `PlayerScreen`: when `snap.introEndAt !== null`, render `[i] Skip intro` in the hints line; key `i` → `onSkipIntro` → `skipIntro()`. No key conflicts (`s` = subtitles unchanged; `i` unused on Player).
- Expected inert on Lucifer Dailymotion HLS (no chapters) — behavior verified live as no-op; chapter path covered by fake-IPC tests.

## T3 — Up Next polish

- `PlaybackSnapshot.nextPlayable` gains `posterUrl: string | null` (from the show's `TitleRow.poster`, resolved where next-unwatched is computed in `PlaybackService`).
- `UpNextScreen` receives `images`/`protocol` props and renders the next-episode poster (width ~14) beside title/EP label + countdown, matching Player layout conventions.
- Cancel semantics: `esc` and `e` dispatch **replace** to the Details screen for `snap.titleId` (instead of `back`), and still stop playback (mpv already ended; `stop()` is idempotent). `endedForRef` logic untouched.
- Countdown behavior unchanged (8s → autoplay; `enter` play now).

## T4 — Shelf reorder + cache clear

- `ShelfLayoutRepo.move(shelfId, dir: 1 | -1)`: swaps `position` with the neighbour in the persisted layout order. (Plan step 1 verifies `shelf_layout` has a position column; if not, schema v4 adds it with backfill by current order.)
- Settings UI: on shelf rows, `K`/`J` move the shelf up/down (mirrors Queue reorder keys), persisted immediately, selection follows the row. Footer hint on Settings mentions `K/J reorder shelves` when a shelf row is focused — simplest: append to settings hint line statically.
- Cache clear: `FeedCacheRepo.clear()` (new) + Settings row **“Clear feed cache”** beside the existing image-cache row, with status text confirmation. Download logs are *not* cleared (reconcile may still need them; retention remains a ledger minor).

## T5 — Docs + gate

- README: status line → Phase 7 complete; keys table gains `i` (Player skip intro), `K/J` (Settings shelf reorder), health-marker note in header description; fix stale “Schema v2” (current: v3, or v4 if T4 migrates); Phase 7 exit checklist; deferred list (Gallery/Characters/Trailer pending metadata provider; MAL/AniList sync; chapter-less sources make Skip Intro inert).
- Gate: `bun test` + `bun run typecheck` green; live PTY smoke (search → play; confirm no regressions; Skip Intro no-op without chapters).
- Manual gate note: Phase 5 Ghostty visual check remains open for the user (kitty protocol appearance) — not blocking.

## Testing

- `toasts` service unit: push/expire/cap/unsubscribe with fake timers or short TTL injection.
- App render: health marker colors/labels for healthy/degraded/open states (stub repo); toast stack render; download-done transition toast.
- Playback fake-IPC: chapter-list events → `introEndAt` appears inside intro window and clears after seek; `skipIntro()` issues absolute seek; no-chapter stream stays null.
- Up Next render: poster + labels; esc/e → Details dispatch (App-level test).
- Storage: `ShelfLayoutRepo.move` ordering + bounds; `FeedCacheRepo.clear` empties.
- Settings render: K/J reorder dispatch on shelf rows.

## Deferred (unchanged)

- Gallery/Characters/Trailer (pending metadata provider), MAL/AniList list sync — spec §1.
- Ledger minors: download log tail-read efficiency; process-group signalling for yt-dlp children; concurrent-instance safety (spec §4 single-process assumption).

## Exit demo (spec §8)

Full v1 feature set with polish items live: health marker reflects a forced circuit-open; Skip Intro prompt appears on a chaptered stream (or verifiably inert without chapters); Up Next shows poster and cancels to Details; shelves reorder from Settings; caches clearable; README/keys accurate.
