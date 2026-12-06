# TUI-Stream

A Netflix-style terminal streaming app: **Home is for watching** (Enter plays), **Search is for choosing** (Enter opens details), playback in mpv over IPC, downloads via a persistent yt-dlp queue, all tracking in one local SQLite database.

> **Status: Phase 2 (Provider) complete.** Live Lucifer Donghua search (AJAX + WP REST fallback), homepage feeds, full episode discovery (`luciferEpMap` → ep-cards → hub-newest → crawl), mirror-aware stream resolution, resilient fetching (fetch → stealth-Chrome Cloudflare fallback), circuit breaker, and TTL caching — Search → Details works against the real site and renders episodes from SQLite. Playback (Phase 3), Home shelves (Phase 4), images (Phase 5), and downloads (Phase 6) follow. See `docs/superpowers/specs/2026-12-06-tui-stream-design.md`.

## Run

```bash
bun install
bun run dev        # launch the TUI
```

- Target terminals: **Ghostty** (Kitty graphics) first, iTerm2 second. Any terminal works (half-block fallback lands with images in Phase 5).
- Database: `~/.local/share/tui-stream/app.db` (override with `TUI_STREAM_DB=/path/to/db.sqlite`). Schema v2.
- Phase 3+ playback needs mpv: `brew install mpv`. Downloads (Phase 6) need `yt-dlp` on PATH.
- Force the browser fetching path (Cloudflare debugging): `TUI_STREAM_FETCHER=browser bun run dev`. First challenged load launches Chrome (system Chrome preferred; otherwise `bunx playwright install chromium`).

## Keys

| Key | Action |
| --- | --- |
| `1`–`4` | Home / Search / Queue / Settings |
| `/` | Jump to search and focus |
| `↑↓` | Move in search results / episode list |
| `enter` | Open details (Search) · Play arrives in Phase 3 |
| `d` | Download — arrives in Phase 6 |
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

## Phase 2 exit checklist

- [x] Search "great ruler" live → results (live AJAX or WP REST fallback)
- [x] Enter → Details lists the full episode list from SQLite (50 entries for The Great Ruler S1, URLs verbatim)
- [x] Reopening Details serves from DB instantly; background refresh keeps it fresh (1h TTL)
- [x] Cloudflare challenge path: fetch falls back to stealth Chrome and reuses `cf_clearance` (`TUI_STREAM_FETCHER=browser` forces it for smoke)
- [x] `bun test` and `bun run typecheck` green
