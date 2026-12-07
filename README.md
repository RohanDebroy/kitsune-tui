# TUI-Stream

A Netflix-style terminal streaming app: **Home is for watching** (Enter plays), **Search is for choosing** (Enter opens details), playback in mpv over IPC, downloads via a persistent yt-dlp queue, all tracking in one local SQLite database.

> **Status: Phase 7 (Polish) complete — v1 feature set done.** Provider health marker + global toasts in the header, Skip Intro prompt on chaptered streams, Up Next poster with cancel→Details, Settings shelf reorder (`K`/`J`) and cache clears. See `docs/superpowers/specs/2026-12-06-tui-stream-design.md` and `docs/superpowers/specs/2026-12-06-phase-7-design.md`.

## Run

```bash
bun install
bun run dev        # launch the TUI
```

- Target terminals: **Ghostty** (Kitty graphics) first, iTerm2 second. Any terminal works (half-block fallback lands with images in Phase 5).
- Database: `~/.local/share/tui-stream/app.db` (override with `TUI_STREAM_DB=/path/to/db.sqlite`). Schema v3.
- Playback needs **mpv** on PATH (`brew install mpv`) and `yt-dlp` (mpv uses it for Dailymotion streams). Downloads (Phase 6) also need `yt-dlp`.
- Force the browser fetching path (Cloudflare debugging): `TUI_STREAM_FETCHER=browser bun run dev`. First challenged load launches Chrome (system Chrome preferred; otherwise `bunx playwright install chromium`).

## Keys

| Key | Action |
| --- | --- |
| `1`–`4` | Home / Search / Queue / Settings |
| `/` | Jump to search and focus |
| `↑↓` / `←→` | Move between shelves/cards (Home), episodes (Details) |
| `g` / `G` | First/last card in shelf (Home), first/last episode (Details) |
| `enter` | Open details (Search) · Play episode (Details) |
| `space` / `←→` / `↑↓` | Pause · Seek 5s · Volume (Player) |
| `n` / `N` | Next / previous episode (Player) |
| `s` / `a` | Cycle subtitles / audio (Player) |
| `i` | Skip intro (Player, only while the prompt is shown) |
| `ctrl+p` | Play next unwatched (Search) |
| `d` / `D` | Download focused / selected episodes (Details) |
| `space` | Pause/resume (Queue) · Select episode (Details) |
| `x` / `r` / `K`/`J` / `D` / `c` | Cancel · Retry · Reorder · Remove… (prompt; done→Trash, in-progress→cancel+forget) · Clear finished entries (Queue) |
| `a` | Add focused/selected episodes to play queue (Details) |
| `p` / `n` / `N` / `v` | Pause/resume · Next/prev in queue · Expand/collapse player (when not typing) |
| `K` / `J` | Reorder shelf up/down (Settings, on a shelf row) |
| `enter` / `e` | Browse for download directory (native picker on macOS; falls back to text editor) / Edit download directory as text (Settings, on the Download directory row) |
| `?` | Help overlay |
| `esc` | Back |
| `q` | Quit |

The header dot shows provider health from the circuit breaker: green = healthy, amber = degraded (recent failures), red `(cooling …)` = circuit open and counting down. Transient toasts (bottom of screen) report playback failures, download completions/failures, and circuit-open transitions.

## Homepage layout

Redesigned 2026-12-07 (list + preview): grouped title list on the left (Continue Watching with inline progress, New Episodes, My Watchlist, feed shelves), big poster preview pane on the right following focus. `↑↓` moves through titles, `←→` jumps sections, `enter` plays, `i` details, `a` watchlist. (Supersedes the 2026-12-06 hero-panel/shelf-card layout.)

## Phase 7 exit checklist

- [x] Provider health marker from `provider_state`: green/amber/red + `(cooling …)` countdown, derived live each second
- [x] Global toasts: playback failures, download done/failed, circuit-open edge (silent at mount)
- [x] Skip Intro: `[i] Skip intro` prompt while inside an intro-like first chapter (≤90s window, chapter 2 ≤120s); completely inert on chapterless streams
- [x] Up Next: next-episode poster + labels; `esc`/`e` land on Details
- [x] Shelf reorder: `K`/`J` on Settings shelf rows, persisted in `shelf_layout.position`
- [x] Cache clears: image cache + feed cache rows in Settings
- [x] Grouped Settings (sections + cache-limit row) with editable download directory (native folder picker on macOS, text overlay fallback)
- [x] `bun test` and `bun run typecheck` green

## Deferred beyond v1

- Gallery / Characters / Trailer tabs — pending a metadata provider (spec §1)
- AniList metadata enrichment (synopsis/year/genres/banner/score) — planned & verified feasible 2026-12-07, deferred; design sketch in spec §1 "Deferred: AniList enrichment"
- MAL / AniList list sync — spec §1
- Download-log retention/cleanup and process-group signalling for yt-dlp children — internal minors, see `.superpowers/sdd/` ledgers

## Development

```bash
bun test           # all unit/render/integration tests (no network; fixtures + fakes)
bun run typecheck  # strict TS across all four workspaces
```

Monorepo layout (dependency rule: UI → services → aggregator/storage; only `apps/tui/src/main.tsx` imports a concrete provider):

- `apps/tui` — OpenTUI app: screens, services (Search/Details/Feed), composition root
- `packages/core` — domain DTOs, Provider contract, Registry, Aggregator (circuit breaker), resilient fetching, generic site-parsing utilities
- `packages/storage` — `bun:sqlite` (WAL), migrations, repositories
- `providers/lucifer` — Lucifer Donghua adapter (live; parsers pinned by captured fixtures in `test/fixtures/`)

## Phase 6 exit checklist

- [x] Queue manager: pool of 2, persistent rows, live progress (log-tail parsing), pause/resume/cancel/retry/reorder/remove (done→Trash)/clear; persistent play queue + mini-player
- [x] Details: `d` single + `D` batch enqueue, multi-select, status icons (○ ↓ ⇣ ✓)
- [x] Local-first playback for finished downloads; Queue `p` plays completed episodes
- [x] Quit prompt: continue detached (relaunch reconciles/reattaches) or stop & requeue
- [x] `bun test` and `bun run typecheck` green

## Phase 5 exit checklist

- [x] Posters on Home cards, Details (poster + banner), Search preview, Player thumb
- [x] Fetch-once disk cache (`~/.cache/tui-stream/images/`, LRU eviction by `cacheLimitMb`, clearable in Settings); repeat views never refetch
- [x] Image mode setting live-mapped to OpenTUI protocols (auto/kitty/sixel/iterm2→auto/blocks/off); poster size setting affects card art
- [x] Loading/error placeholders; no stale images on navigation/resize
- [x] `bun test` and `bun run typecheck` green
- [ ] Manual Ghostty visual check (kitty protocol appearance) — headless smoke verifies cache population only

## Phase 4 exit checklist

- [x] Home shows hero + local shelves from SQLite instantly and feed shelves from cache/background refresh
- [x] Enter-to-play per shelf (resume / newest episode / next-unwatched); `i` details; `a` watchlist toggle (persisted)
- [x] Shelf enable toggles in Settings persist and affect Home layout
- [x] Long lists window on both axes — no clipped first/last episodes
- [x] `bun test` and `bun run typecheck` green

## Phase 3 exit checklist

- [x] Details Enter plays in mpv; Player screen controls pause/seek/volume/subs/next-prev over IPC
- [x] Progress saves every 10s + on pause/exit; quit mid-episode → replay resumes
- [x] Watched@90% (setting) marks watched; next-unwatched selection skips it
- [x] EOF → Up Next overlay (8s countdown, Play now/Cancel/Episodes); caught-up falls back to Details
- [x] `q` quits TUI and stops mpv (no orphan processes); mpv missing → clear setup message
- [x] `bun test` and `bun run typecheck` green

## Phase 2 exit checklist

- [x] Search "great ruler" live → results (live AJAX or WP REST fallback)
- [x] Enter → Details lists the full episode list from SQLite (50 entries for The Great Ruler S1, URLs verbatim)
- [x] Reopening Details serves from DB instantly; background refresh keeps it fresh (1h TTL)
- [x] Cloudflare challenge path: fetch falls back to stealth Chrome and reuses `cf_clearance` (`TUI_STREAM_FETCHER=browser` forces it for smoke)
- [x] `bun test` and `bun run typecheck` green
