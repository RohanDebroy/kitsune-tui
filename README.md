# TUI-Stream

A Netflix-style terminal streaming app: **Home is for watching** (Enter plays), **Search is for choosing** (Enter opens details), playback in mpv over IPC, downloads via a persistent yt-dlp queue, all tracking in one local SQLite database.

> **Status: Phase 6 (Downloads) complete.** Persistent yt-dlp queue (pool of 2, live progress, pause/resume/cancel/retry/reorder) with a real Queue screen; Details multi-select (`space`, `d`/`D`); downloaded episodes play locally first. Quitting mid-download offers **continue detached** (relaunch reconciles and reattaches) or **stop & requeue**. See `docs/superpowers/specs/2026-12-06-tui-stream-design.md`.

## Run

```bash
bun install
bun run dev        # launch the TUI
```

- Target terminals: **Ghostty** (Kitty graphics) first, iTerm2 second. Any terminal works (half-block fallback lands with images in Phase 5).
- Database: `~/.local/share/tui-stream/app.db` (override with `TUI_STREAM_DB=/path/to/db.sqlite`). Schema v2.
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
| `ctrl+p` | Play next unwatched (Search) |
| `d` / `D` | Download focused / selected episodes (Details) |
| `space` | Pause/resume (Queue) · Select episode (Details) |
| `x` / `r` / `K`/`J` / `c` | Cancel · Retry · Reorder · Clear finished (Queue) |
| `?` | Help overlay |
| `esc` | Back |
| `q` | Quit |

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

- [x] Queue manager: pool of 2, persistent rows, live progress (log-tail parsing), pause/resume/cancel/retry/reorder/clear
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
