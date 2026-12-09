# Kitsune

A fast terminal player for donghua (Chinese animation): browse and search, play in **mpv** with a synced play queue, download episodes with a persistent **yt-dlp** queue, and pick up exactly where you left off. Everything — progress, watched state, queue, downloads — lives in one local SQLite database. No account, no telemetry.

Currently sourced exclusively from the Lucifer Donghua provider — Japanese anime is not supported yet. The provider layer is pluggable and a Japanese-anime provider is planned, so more sources can be added without touching the UI.

## Features

- **Home & Search** — Continue Watching (with inline progress), New Episodes, watchlist and feed shelves, with a poster preview pane. Posters render in-terminal (Kitty / Sixel / iTerm2 protocols, half-block fallback).
- **Details** — episode grid with per-episode status (`watched`, `downloaded`, `downloading N%`, `queued`, `paused`), multi-select download/enqueue, manual watched marking, one-key refresh.
- **Playback (mpv over IPC)** — resume position, watched marking at a configurable percentage, Skip Intro on chaptered streams, subtitle/audio cycling, volume, and seek by keyboard or by dragging the mini-player seek bar.
- **Whole-queue playlist sync** — the entire play queue is built into mpv's playlist (episode page URLs resolved lazily by mpv/yt-dlp at load; the next episode is pre-extracted to direct URLs as you approach its end). Next/prev clicked *inside* mpv — or natural end-of-file advance — mirror back into the TUI queue in the same session, no relaunch. Queue edits (add/remove/reorder) while playing update mpv's playlist live.
- **Spotify-style player chrome** — a persistent mini-player on every screen, a queue drawer overlay (`v`, `Tab` expands to the full player), and a play queue that survives restarts.
- **Downloads** — persistent yt-dlp queue (2 concurrent) with pause/resume/cancel/retry/reorder and live progress. Removing a finished download sends the file to Trash. Quitting asks whether to continue detached (reattached on next launch) or stop & requeue. Downloaded episodes play locally first.
- **Settings** — download directory (native folder picker on macOS, text-editor fallback), prefetch-extraction threshold, watched percentage, image-cache limits and clearing, shelf layout.
- **Health & feedback** — provider health indicator in the header (circuit breaker) and transient toasts for playback/download events.

## Requirements

- [Bun](https://bun.sh) (runtime + package manager)
- [mpv](https://mpv.io) on `PATH` — `brew install mpv`
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on `PATH` — mpv uses it to resolve streams, and downloads use it directly
- A terminal with graphics support works best — **Ghostty** (Kitty protocol) recommended, iTerm2 also good; any terminal works with the half-block poster fallback

## Run

```bash
bun install
bun run dev
```

## Keys

Global keys work from any screen except while typing in Search or a text editor.

| Key | Action |
| --- | --- |
| `1`–`4` | Home / Search / Queue / Settings |
| `/` | Jump to Search and focus the input |
| `↑↓` `←→` / `hjkl` | Move / adjust (per screen) |
| `enter` | Open details · Play (context-dependent) |
| `p` / `space` | Pause / resume |
| `n` / `N` | Next / previous in play queue |
| `v` | Queue drawer / expand player |
| `?` | Help overlay |
| `esc` | Back / close drawer |
| `q` / `ctrl+c` | Quit (downloads prompt: continue detached or stop & requeue) |

Per screen:

| Screen | Keys |
| --- | --- |
| Home | `enter` play · `i` details · `a` watchlist |
| Search | `enter` open details · `ctrl+p` play next unwatched |
| Details | `enter` play episode · `space` select · `d`/`D` download selected/all · `e` enqueue · `w` mark watched · `g`/`G` first/last episode · `r` refresh episodes |
| Player | `←→` seek · `↑↓` volume · `s` subtitles · `a` audio · `i` skip intro (while prompted) |
| Queue (downloads) | `space` pause/resume · `x` cancel · `r` retry · `K`/`J` reorder · `enter` play downloaded · `del` remove (confirm; finished files go to Trash) · `c` clear finished |
| Queue drawer | `enter` play (stay in drawer) · `x` remove · `K`/`J` move · `C` clear queue (confirm) · `tab` open full player |
| Settings | `←→`/`enter` change value · `enter` on Download directory browses (native picker on macOS) · `e` edit path as text · `K`/`J` reorder shelves |

## Data & configuration

| What | Where |
| --- | --- |
| Database (progress, watched, queue, downloads) | `~/.local/share/kitsune/app.db` |
| Poster image cache | `~/.cache/kitsune/images/` |
| Downloads | configurable in Settings (default: `~/Videos/anime`) |

Upgrading from the former **TUI-Stream** name? On first launch the old database directory (`~/.local/share/tui-stream/`) is moved to the new location automatically — progress, queue and download state carry over.

Environment variables:

| Variable | Purpose |
| --- | --- |
| `KITSUNE_DB` | Override the database path |
| `KITSUNE_FETCHER=browser` | Force the browser fetching path (Cloudflare debugging; launches Chrome on first challenged load) |
| `KITSUNE_DEBUG_LOG=/path/to/log` | Opt-in diagnostics log (resolve/prefetch/playback timings) |

## Development

```bash
bun test           # full test suite (no network: fixtures + fakes)
bun run typecheck  # strict TypeScript across all workspaces
```

Monorepo layout (dependency rule: UI → services → aggregator/storage; only `apps/tui/src/main.tsx` imports a concrete provider):

- `apps/tui` — OpenTUI application: screens, player/queue UI, services over mpv IPC, composition root
- `packages/core` — domain types, Provider contract, Registry, Aggregator (circuit breaker + resilient fetching), generic site-parsing utilities
- `packages/storage` — `bun:sqlite` (WAL mode), schema migrations, repositories
- `providers/lucifer` — Lucifer Donghua adapter (parsers pinned by captured fixtures)

## Roadmap

- AniList-powered discovery and metadata enrichment (planned)
- Additional providers

## License

No license file yet — all rights reserved for now.
