# TUI-Stream

A Netflix-style terminal streaming app: **Home is for watching** (Enter plays), **Search is for choosing** (Enter opens details), playback in mpv over IPC, downloads via a persistent yt-dlp queue, all tracking in one local SQLite database.

> **Status: Phase 1 (Skeleton) complete.** Navigable app shell, persisted settings, full SQLite schema, and provider contracts proven against fixture stubs. Live scraping (Phase 2), mpv playback (Phase 3), Home shelves (Phase 4), images (Phase 5), and downloads (Phase 6) follow the phased plan. See `docs/superpowers/specs/2026-12-06-tui-stream-design.md`.

## Run

```bash
bun install
bun run dev        # launch the TUI
```

- Target terminals: **Ghostty** (Kitty graphics) first, iTerm2 second. Any terminal works (half-block fallback lands with images in Phase 5).
- Database: `~/.local/share/tui-stream/app.db` (override with `TUI_STREAM_DB=/path/to/db.sqlite`).
- Phase 3+ playback needs mpv: `brew install mpv`. Downloads (Phase 6) need `yt-dlp` on PATH.

## Keys

| Key | Action |
| --- | --- |
| `1`–`4` | Home / Search / Queue / Settings |
| `/` | Jump to search and focus |
| `?` | Help overlay |
| `↑↓←→` / `hjkl` | Move / adjust on a screen |
| `enter` | Play (Home) or open (Search) — wiring lands in later phases |
| `esc` | Back |
| `q` | Quit |

## Development

```bash
bun test           # all unit/render/integration tests (no network)
bun run typecheck  # strict TS across all four workspaces
```

Monorepo layout (dependency rule: UI → services → aggregator/storage; only `apps/tui/src/main.tsx` imports a concrete provider):

- `apps/tui` — OpenTUI app: screens, services, composition root
- `packages/core` — domain DTOs, Provider contract, Registry, Aggregator, Fetcher
- `packages/storage` — `bun:sqlite` (WAL), migrations, repositories
- `providers/lucifer` — Lucifer Donghua adapter (fixture stub in Phase 1, live in Phase 2)

## Phase 1 exit checklist

- [x] Navigable shell: tabs `1`–`4`, `?` help, `esc` back-stack, `q` quit
- [x] Settings persist across restarts (SQLite `settings` table)
- [x] DB created with all 11 tables, WAL on, `schema_version = 1`
- [x] Search demoable against the fixture stub (no network): type `great ruler` → title lists and is upserted into `title`/`provider_ref`
- [x] `bun test` (45 tests) and `bun run typecheck` green
