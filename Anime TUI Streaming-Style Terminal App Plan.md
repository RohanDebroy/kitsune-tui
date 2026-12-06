# Anime TUI: Streaming-Style Terminal App Plan

A design and build plan for a terminal app that feels like a streaming service: browse and press Enter to watch, search to explore, download for offline, and play through an external player. Titles in the wireframes are placeholders.

## 1. Goals

- Home page with the latest airing anime and newest episodes, Netflix-style: hero banner plus shelves.
- Enter on a Home card plays immediately (resume, next unwatched, or latest episode).
- Search returns a list. Selecting a result opens the anime info and the full episode list.
- Show media (posters, banners, gallery art, trailers) inside the TUI.
- Download queue running in the background.
- Play in an external player (mpv first), controlled from the TUI.
- Remember watch progress, watched marks and the watchlist in a local SQLite database.

## 2. Core interaction rule

**Home is for watching. Search is for choosing.**

| Where you are | Enter does | Why |
| --- | --- | --- |
| Home, Continue Watching | Resume at saved position | Zero friction |
| Home, New Episodes | Play that episode now | Latest episode starts right away |
| Home, Airing Now or Watchlist | Play next unwatched episode (or EP 1 if new) | Same one-key rule |
| Home, any card, press `i` | Open details and all episodes | Escape hatch to pick another episode |
| Search, result | Open details and episode list | You are exploring, not resuming |
| Details, episode | Play that episode |  |

**Next episode to play** is computed per anime:

1. If an episode is unfinished, resume it.
2. Otherwise play the first unwatched episode after the last watched one.
3. If fully caught up, play the latest episode.

## 3. Screens and UI

### 3.1 Home: hero plus shelves

```
┌─ ANIME-TUI ────────────────────────────────────────────────────────────┐
│ [Home]  Search  Queue(2)  Settings                    / search  q quit │
├────────────────────────────────────────────────────────────────────────┤
│ ┌────────────────────────────────────────────────────────────────────┐ │
│ │▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒ HERO BANNER ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒│ │
│ │▒▒                                                                ▒▒│ │
│ │▒▒  The Lantern Cartographer                                      ▒▒│ │
│ │▒▒  EP 12 · NEW · ★ 8.7 · Adventure, Fantasy                      ▒▒│ │
│ │▒▒  [ ▶ Play EP 12 ]  [ + Watchlist ]  [ ⓘ Info ]                 ▒▒│ │
│ └────────────────────────────────────────────────────────────────────┘ │
│                                                                        │
│ Continue Watching                                                      │
│ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐                                    │
│ │▒▒▒▒▒▒│ │▒▒▒▒▒▒│ │▒▒▒▒▒▒│ │▒▒▒▒▒▒│                                    │
│ │██▓░░░│ │█░░░░░│ │████▓░│ │██████│  ← progress bars                   │
│ └──────┘ └──────┘ └──────┘ └──────┘                                    │
│  Silver   Orbit    Quiet    Neon        EP 11 · 12m left               │
│                                                                        │
│ New Episodes ▸                                                         │
│ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐                                    │
│ │ NEW  │ │ NEW  │ │      │ │      │                                    │
│ │▒▒▒▒▒▒│ │▒▒▒▒▒▒│ │▒▒▒▒▒▒│ │▒▒▒▒▒▒│                                    │
│ └──────┘ └──────┘ └──────┘ └──────┘                                    │
│  Lantern  Silver   Orbit    Neon                                       │
├────────────────────────────────────────────────────────────────────────┤
│ ←→ row  ↑↓ shelf  enter PLAY  i info  a watchlist  d download          │
└────────────────────────────────────────────────────────────────────────┘
```

- The hero is the top pick, usually the newest episode of something you follow. It auto-focuses Play, so opening the app and pressing Enter starts playback.
- Shelves scroll horizontally. Up and down move between shelves like a TV remote.
- Shelves: Continue Watching, New Today, My Watchlist, Airing Now, Because you watched X.
- Posters are lazy-loaded for visible shelves only.

### 3.2 Search: list view

```
┌─ ANIME-TUI ────────────────────────────────────────────────────────────┐
│  Home  [Search]  Queue(2)  Settings                                    │
├────────────────────────────────────────────────────────────────────────┤
│ Search: lantern█                                                       │
├──────────────────────────────────────────┬─────────────────────────────┤
│ ▶ The Lantern Cartographer  TV  ★ 8.7    │ ┌────────┐ The Lantern     │
│   Lantern Festival Nights   OVA ★ 7.1    │ │▒ POSTER│ Cartographer    │
│   Little Lantern Club       TV  ★ 6.8    │ │▒▒▒▒▒▒▒▒│ 12 eps · Airing │
│                                          │ └────────┘ Adventure       │
│                                          │ A mapmaker charts a...     │
├──────────────────────────────────────────┴─────────────────────────────┤
│ enter open  p play next unwatched  d download  tab filters             │
└────────────────────────────────────────────────────────────────────────┘
```

Results update as you type (debounced). `tab` opens filters for status, year and genre. `p` is a power-user shortcut.

### 3.3 Details and all episodes

Opened from Search, or from Home with `i`.

```
┌─ The Lantern Cartographer ─────────────────────────────────────────────┐
│ ┌────────────────────────────────────────────────────────────────────┐ │
│ │▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒ BANNER IMAGE ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒│ │
│ └────────────────────────────────────────────────────────────────────┘ │
│ ┌──────────────┐  TV · 12 eps · Airing · 2026 · ★ 8.7                  │
│ │▒▒▒▒▒▒▒▒▒▒▒▒▒▒│  Adventure, Fantasy · Studio: Placeholder Works       │
│ │▒▒▒ POSTER ▒▒▒│  Next ep: Fri 22:00 (in 3d 4h)                        │
│ │▒▒▒▒▒▒▒▒▒▒▒▒▒▒│                                                       │
│ └──────────────┘  A mapmaker charts a continent whose roads move       │
│                   at night. Each lantern she lights reveals a route.   │
├─ [Episodes]  Gallery  Characters ──────────────────────────────────────┤
│   12  The Last Lantern                        24m   ○  new             │
│ ▶ 11  Roads That Walk                         24m   ⇣  downloaded      │
│   10  Ink and Salt                            24m   ✓  watched         │
│    9  The Night Market                        24m   ✓  watched         │
│    8  A Map With No Edges                     24m   ↓  queued          │
├────────────────────────────────────────────────────────────────────────┤
│ enter play  d download  t trailer  g gallery  ←→ tabs  space select    │
└────────────────────────────────────────────────────────────────────────┘
```

Status icons: ○ available, ↓ queued or downloading, ⇣ downloaded, ✓ watched. `space` multi-selects episodes and `D` queues the whole selection. The banner collapses on terminals under about 30 rows, and `b` toggles it.

### 3.4 Gallery tab

```
├─ Episodes  [Gallery]  Characters ──────────────────────────────────────┤
│ ┌───────────────────────────────────────────────┐   Thumbnails         │
│ │                                               │   ┌────┐ ┌────┐      │
│ │             SELECTED IMAGE (large)            │   │ ▒▒ │ │[▒▒]│      │
│ │                                               │   └────┘ └────┘      │
│ └───────────────────────────────────────────────┘   ┌────┐ ┌────┐      │
│ 3 / 14   Promotional art                            │ ▒▒ │ │ ▒▒ │      │
│                                                     └────┘ └────┘      │
├────────────────────────────────────────────────────────────────────────┤
│ ←→ prev/next  enter fullscreen  s save to disk  o open in viewer       │
└────────────────────────────────────────────────────────────────────────┘
```

### 3.5 Player (remote-control screen)

```
┌─ NOW PLAYING ──────────────────────────────────────────────────────────┐
│ ┌──────────┐  The Lantern Cartographer                                 │
│ │▒▒ POSTER │  EP 12 · The Last Lantern                                 │
│ │▒▒▒▒▒▒▒▒▒▒│                                                           │
│ └──────────┘  ▶  ━━━━━━━━━━━━━━●─────────────  14:32 / 24:05           │
│                                                                        │
│               [ ⏮ Prev ] [ ⏪ -10s ] [ ⏸ Pause ] [ ⏩ +10s ] [ Next ⏭ ] │
│                                                                        │
│               Vol ▮▮▮▮▮▮▯▯   Subs: English ▾   Audio: Japanese ▾      │
├────────────────────────────────────────────────────────────────────────┤
│ space pause  ←→ seek 5s  ↑↓ volume  n next  s subs  esc back           │
└────────────────────────────────────────────────────────────────────────┘
```

**How it works.** A TUI cannot decode video, so mpv plays in its own window (full quality, hardware decoding, subtitles). The TUI launches mpv with `--input-ipc-server=/tmp/anime-tui.sock` and drives it over mpv's JSON IPC. It sends commands (`pause`, `seek`, `playlist-next`) and observes properties (`time-pos`, `duration`, `pause`, `eof-reached`). That lets the TUI save resume positions, mark episodes watched at about 90%, and trigger Up Next.

**Optional experimental mode:** mpv rendering inside the terminal with `--vo=kitty` or `--vo=sixel`. Quality and frame rate are limited and controls would live in an mpv script, so this is an opt-in setting, not the default.

### 3.6 Up Next (autoplay)

```
┌─ Up Next ──────────────────────────────────┐
│ ┌────────┐  EP 13 · The Cartographer's End │
│ │▒ THUMB │                                 │
│ └────────┘  Playing in 8s...               │
│  [ ▶ Play now ]   [ Cancel ]  [ Episodes ] │
└────────────────────────────────────────────┘
```

Shown when `eof-reached` fires. If you are caught up, it falls back to the details screen. A Skip Intro button appears in the first 90 seconds when chapter or timestamp data exists.

### 3.7 Play source popup (optional)

Skipped when a default player and source are set in Settings.

```
┌─ Play: Lantern Cartographer · EP 11 ───────┐
│ Source:  ● Local file   ○ Stream   ○ Trailer│
│ Player:  ● mpv   ○ vlc   ○ custom…         │
│  [ Play ]   [ Download first ]   [ Cancel ]│
└────────────────────────────────────────────┘
```

A downloaded episode plays from the local file automatically and falls back to streaming otherwise.

### 3.8 Download queue

```
┌─ ANIME-TUI ────────────────────────────────────────────────────────────┐
│  Home  Search  [Queue(2)]  Settings                                    │
├────────────────────────────────────────────────────────────────────────┤
│ Downloading                                         ↓ 4.2 MB/s total   │
│ ▶ Lantern Cartographer · EP 12                                         │
│   ████████████████░░░░░░░░░░░░  58%   142/245 MB   ETA 0:24            │
│   Lantern Cartographer · EP 08                                         │
│   ██░░░░░░░░░░░░░░░░░░░░░░░░░░   9%    22/240 MB   ETA 1:10            │
│                                                                        │
│ Waiting (2)                                                            │
│   Silver Tide Academy · EP 11                              queued      │
│   Orbit Cafe Diaries · EP 08                               queued      │
│                                                                        │
│ Completed (3)                                                          │
│   ✓ Quiet Orchard · EP 09                         done · p to play     │
│   ✗ Neon Ronin Protocol · EP 05      failed (timeout) · r to retry     │
├────────────────────────────────────────────────────────────────────────┤
│ space pause/resume  x cancel  r retry  K/J reorder  c clear done       │
└────────────────────────────────────────────────────────────────────────┘
```

Downloads run in the background and persist across restarts. The tab label shows the active count.

## 4. Navigation flow

```
Home ──enter──► Player ──ends──► Up Next ──► Player (next ep)
  │                │
  │ i              └─esc──► back to where you came from
  ▼
Details + Episodes ◄──enter── Search
  │
  └─enter on episode──► Player

Any episode ──d / D──► Queue ──p──► Player
```

## 5. Keybindings

| Key | Action |
| --- | --- |
| `1`-`4` | Switch tabs |
| `/` | Jump to search |
| `↑↓←→` or `hjkl` | Move |
| `enter` | Play (Home) or open (Search) |
| `i` | Info and episodes |
| `p` | Play next unwatched |
| `d` / `D` | Download one / batch |
| `a` | Add to watchlist |
| `t` | Trailer |
| `b` | Toggle banner |
| `esc` | Back |
| `?` | Help |
| `q` | Quit |

## 6. Media rendering

The app detects terminal support at startup and falls back in this order.

| Method | Quality | Works in |
| --- | --- | --- |
| Kitty graphics protocol | Full resolution | Kitty, Ghostty, WezTerm, Konsole |
| iTerm2 inline images | Full resolution | iTerm2, WezTerm, mintty |
| Sixel | Good, limited palette | foot, WezTerm, Windows Terminal, xterm |
| Half-block characters | Low resolution, works everywhere | Every terminal |

Ghostty uses the Kitty protocol and iTerm2 uses its inline image protocol, so both targets get full-resolution images. Half-block stays the fallback, because tmux and SSH can break the graphics protocols.

**Image pipeline:**

1. Select anime, check the disk cache (`~/.cache/anime-tui/images/<id>-<size>.jpg`).
2. On a miss, fetch asynchronously in a worker, resize to the target cell size, save to cache, render.
3. Show a placeholder (`░░ loading ░░`) so the UI never blocks.
4. Debounce cursor-driven loads (about 150 ms) and cancel stale fetches.
5. Clear terminal images on navigation, popups and resize. Kitty and Sixel images persist on screen until deleted, and this is the most common bug in image-capable TUIs.

Fetch the medium cover for list previews and the large one only for fullscreen.

**Trailers:** `t` hands the trailer URL to mpv (YouTube links work through yt-dlp). No in-terminal video by default.

## 7. Architecture

| Layer | Responsibility |
| --- | --- |
| UI | Screens above as separate views with one shared key handler |
| Metadata provider | Titles, synopsis, schedule, scores, images, trailers. AniList (GraphQL) and Jikan (MAL) both have free APIs |
| Episode source provider | Plugin interface: `search()`, `episodes()`, `stream_url()`. Swap in whichever licensed or legal source you use |
| Playback service | Launches mpv, talks over IPC, emits progress and end-of-file events |
| Download manager | Worker pool with a persistent queue |
| Image service | Cache, resize, protocol detection and rendering |
| Local database | Progress, watched, watchlist, downloads, settings |

**Metadata sources:** AniList returns `coverImage`, `bannerImage`, `trailer`, airing schedule and next-episode timing in one query. Jikan adds `/pictures` for gallery art and `/characters` for character art.

### 7.1 Provider architecture (source-agnostic)

Home and Search read from your own database, and adapters only fill it, so a new provider never touches the UI.

&#91;embedded content: provider architecture · 4 layers, SQLite as source of truth\]

The UI calls services, services read SQLite, and only the aggregator and the registry know that adapters exist.

**Canonical model.** Every adapter translates its service into these types. Nothing above the adapter layer sees provider-specific data.

| Entity | Key fields |
| --- | --- |
| Title | id (yours), kind (anime, movie, show...), name, aliases, year, synopsis, poster, banner, genres, status |
| Playable | id, title\_id, number (null for movies), name, duration, air\_date |
| ProviderRef | title\_id, provider, external\_id, confidence, manual flag |
| Stream | url or file, quality, subtitles, headers (resolved lazily) |

**Adapter contract.** Each adapter declares which capabilities it supports, and the aggregator only calls what is declared. How an adapter gets its data (HTTP API, feed, local files, parsed pages) is private to that adapter.

```python
class Provider(Protocol):
    id: str
    kinds: set[MediaKind]
    capabilities: set[Capability]   # SEARCH, FEEDS, DETAILS, PLAYABLES, RESOLVE

    async def search(self, q: str, page: int) -> list[TitleDTO]: ...
    async def feeds(self) -> list[FeedSpec]: ...
    async def feed(self, feed_id: str, page: int) -> list[TitleDTO]: ...
    async def details(self, ref: str) -> TitleDTO: ...
    async def playables(self, ref: str) -> list[PlayableDTO]: ...
    async def resolve(self, playable_ref: str) -> StreamDTO: ...
```

**Scalability rules.**

- A new provider is one file registered with the registry. No change to UI, services or the database schema.
- The aggregator fans out in parallel with a per-adapter timeout (about 3 to 5 seconds) and returns partial results, so one slow adapter never blocks the UI.
- Each adapter has a circuit breaker with a cooldown, a rate limit and retry with backoff, all configured in the registry. A failing adapter shows a small status marker in the UI.
- Feeds and details are cached in SQLite with a TTL and served stale while they refresh in the background.
- Provider settings (enabled, priority, credentials) live in `provider_state`, so users can switch adapters on and off without code changes.
- Every adapter must pass the same contract test suite, plus a fixture-based test of its own, so breakage shows up before it reaches the UI.

**Matching the same title across providers.**

1. Match on shared external IDs first (AniList, MAL, TMDB, IMDb).
2. Otherwise fuzzy-match normalized title and aliases, with year and episode count as tie-breakers.
3. Offer a manual relink action on the details screen and store the result in `provider_ref` with `manual = true`, so it is never re-guessed.

The metadata provider's ID is the identity anchor. Source adapters attach to it through `provider_ref`, so watch progress follows the title whichever adapter plays it.

**How Home is built.** Home is a list of shelves. Each shelf has a data source, and none of them names a specific provider.

1. Read the saved shelf layout (order, enabled) from `shelf_layout`.
2. Render local shelves immediately from SQLite: Continue Watching, My Watchlist, New Episodes (followed titles with an episode newer than the last one watched).
3. Render remote shelves from `feed_cache` immediately, even if stale.
4. In the background, the aggregator refreshes expired feeds, upserts into `title` and `feed_cache`, and the UI redraws the affected shelf.

Each adapter advertises its feeds through `feeds()`, and those appear in Settings as shelf options users can enable, reorder or hide. The hero banner is picked locally: the newest unwatched episode of a followed title, otherwise the top item of the first feed shelf.

**How Enter plays with several adapters.**

1. Compute the next episode to play from SQLite (resume, next unwatched, or latest).
2. Prefer a downloaded local file if one exists.
3. Otherwise find the title's `provider_ref` entries whose adapters declare RESOLVE, and try them in priority order, falling back to the next on failure.
4. Remember the last adapter that worked for that title and start there next time.

**Additional tables for multi-provider support.**

| Table | Purpose |
| --- | --- |
| `title` | Canonical titles with your own IDs |
| `provider_ref` | title\_id, provider, external\_id, confidence, manual |
| `playable` | Cached episodes or movies per title |
| `feed_cache` | provider, feed\_id, page, payload, fetched\_at, ttl |
| `provider_state` | enabled, priority, failure count, cooldown\_until, credentials reference |
| `shelf_layout` | shelf\_id, position, enabled |

**Project layout.** The dependency rule is that the UI depends on services, services depend on the aggregator and storage, and only the aggregator and registry import concrete adapters.

```
app/
  domain/        # Title, Playable, Stream, enums (no I/O)
  providers/
    base.py      # Provider protocol + capabilities
    registry.py  # discovery, enable/disable, health, limits
    <adapter>.py # one file per service
  aggregator/    # fan-out, matching, merge, ranking
  services/      # HomeService, SearchService, PlaybackService, DownloadService
  storage/       # SQLite, migrations, repositories
  ui/            # screens, widgets, keymaps
```

## 8. Data model

| Table | Fields | Powers |
| --- | --- | --- |
| `progress` | anime\_id, episode, position\_sec, duration, updated\_at | Continue Watching, resume |
| `watched` | anime\_id, episode | Watched marks, next-unwatched logic |
| `watchlist` | anime\_id, added\_at | Watchlist shelf |
| `downloads` | anime\_id, episode, path, status, bytes\_done, bytes\_total | Queue, offline playback |
| `settings` | key, value | Player, image mode, paths |

Decision: SQLite is the single source of truth for all tracking. The UI reads only from it, so every shelf renders instantly and works offline.

**Storage rules**

- All tracking reads and writes go to one local SQLite file. No screen waits on a network call for tracking data.
- `progress` is saved about every 10 seconds during playback and on exit. An episode is marked watched at 90% of its duration.
- Enable WAL mode so the UI can read while the download manager and playback service write.
- Store a `schema_version` value in `settings` and run migrations at startup.
- List sync with MAL or AniList is deferred past the first release. When added, it pushes from SQLite through a `sync_queue` table and never replaces the local database.

## 9. Settings

```
Images:        auto | kitty | sixel | iterm2 | blocks | off
Poster size:   small | medium | large
Show banner:   on | off
Cache limit:   500 MB   [Clear cache]
Default player: mpv | vlc | custom
Default source: local-first | stream
Trailer mode:  external player | in-terminal (experimental)
Autoplay next: on | off     Mark watched at: 90%
Download dir:  ~/Videos/anime
```

## 10. Tech stack options

| Language | TUI library | Image library |
| --- | --- | --- |
| Python | Textual | `textual-image` (Kitty, Sixel, iTerm2, half-block fallback) |
| Go | Bubble Tea | chafa bindings or `ansimage` |
| Rust | Ratatui | `ratatui-image` |

Textual is the fastest to build in, since it ships tabs, tables, progress bars and modals.

## 11. Build phases

| Phase | Scope | Result |
| --- | --- | --- |
| 1. Skeleton | App shell, tabs, keybindings, settings, SQLite schema and migrations | Navigable empty app |
| 2. Metadata | AniList client, Search screen, Details and episode list | Search to episodes works |
| 3. Playback | mpv launcher, IPC controller, progress saving, Player screen | Play, resume, mark watched |
| 4. Home | Next-episode logic, hero, shelves, Enter-to-play | Streaming-style Home |
| 5. Images | Detection, cache, async loader, posters and banner, half-block fallback | Media across screens |
| 6. Downloads | Queue manager, progress UI, local-first playback | Offline watching |
| 7. Polish | Up Next, Skip Intro, Gallery, trailers, watchlist, notifications | Full feature set |

## 12. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Terminals differ in image support | Auto-detect with half-block fallback and a manual override |
| Stale images left on screen | Central renderer that clears on every navigation and resize |
| Slow metadata or image loading | Async workers, cache, debounce, placeholders |
| mpv not installed | Check at startup and show a clear setup message |
| Source provider breaks or changes | Provider plugin interface isolates it from the rest of the app |
| Large queue lost on crash | Persist queue state in SQLite and resume on launch |

## 13. Decisions and open questions

- Terminal: Ghostty first (Kitty graphics protocol), iTerm2 as the second target (inline images). Language is still open and decides the image library.
- Sources: one custom adapter written by the user, behind the provider interface in section 7.1. The app itself ships no source-specific code.
- Watchlist is in the first release. New-episode notifications are out; Home carries a New Today shelf instead.
- Downloads are app-managed in the first release. Sharing them with another app can be added later as an adapter.
