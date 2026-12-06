# TUI-Stream — Design Spec

**Date:** 2026-12-06
**Status:** Approved design (brainstorming session, 2026-12-06)
**Source plan:** `Anime TUI Streaming-Style Terminal App Plan.md` (in this repo root)
**Provider reference:** `great-ruler-s1/packages/core/src/adapters/lucifer-donghua.ts` (Lucifer Donghua adapter, to be rewritten from — not depended on)

A Netflix-style terminal streaming app: Home is for watching (Enter plays), Search is for choosing (Enter opens details), playback happens in mpv driven over IPC from the TUI, downloads run in a persistent yt-dlp queue, and all tracking lives in one local SQLite database that the UI reads exclusively.

---

## 1. Decisions

| # | Decision | Choice | Rationale |
|---|---|---|---|
| D1 | Codebase home | **Fresh monorepo in this folder; streamkit core rewritten from scratch per the plan doc** | No dependency on the old repo; its TS adapter/core become a reference implementation to port from |
| D2 | Language / TUI stack | **TypeScript + Bun + OpenTUI** | Adapter port is near 1:1 from the TS reference; OpenTUI native `<image>` proven for posters in the old TUI; `bun:sqlite` built in |
| D3 | Metadata source | **Lucifer-only in v1** | Lucifer yields title/poster/kind/latest-episode/genres-sometimes. No synopsis, score, banner, trailer, characters. AniList can be added later as another provider behind `provider_ref` with zero UI changes |
| D4 | Player | **mpv-only, driven over JSON IPC** (`--input-ipc-server`) | Enables resume, watched@90%, Up Next. mpv is not yet installed on this machine (`brew install mpv` is a Phase 3 prerequisite) |
| D5 | Fetching / Cloudflare | **Fetch + browser fallback from Phase 2** | Bun fetch + cookie jar normally; on challenge detection, stealth Chrome via Playwright captures `cf_clearance` + rendered DOM, then resumes fetch. Verified live 2026-12-06: plain fetch currently returns 200, so fallback is for intermittent challenges |
| D6 | Monorepo layout | **Layered workspaces (Layout A)** | Plan §7.1 dependency rule made mechanical: only the composition root imports a concrete provider |
| D7 | Spec scope | **Full design (all 7 phases) + implementation plan for Phase 1 only** | Phase-gated build; each subsequent phase gets its own plan → build → demo cycle |

### Non-goals (v1)

- AniList/Jikan metadata (synopsis, scores, banner art, trailers, characters, gallery) — deferred until a metadata provider is added. **Planned (deferred 2026-12-07, see "Deferred: AniList enrichment" below).**
- MAL/AniList list sync (plan §8 already defers this).
- In-terminal video (`--vo=kitty/sixel`) — opt-in experiment at most, never default.
- Search facet filters (status/year/genre) — Lucifer data has no such facets; pagination instead.
- Any source-specific code in the app shell — the app ships knowing only the `Provider` contract.

### Deferred: AniList metadata enrichment (planned 2026-12-07, not yet implemented)

Verified live 2026-12-07: AniList GraphQL (`https://graphql.anilist.co`) needs no API key for public queries. `Media(search: "The Great Ruler", type: ANIME)` returns id 134088 with English `description`, `seasonYear`, `genres`, `averageScore`, `episodes`, `bannerImage` — clean superset of what Lucifer pages carry (Lucifer does have a per-anime Synopsis block, but we don't parse it; AniList English text is better).

Planned approach when picked up:
- Small metadata client (separate from the stream `Provider` registry): search by derived title query, verify match by normalized English/romaji title + seasonYear (±1) — season mismatches are the main risk (S1/S2 are separate AniList entries).
- Persist match in `provider_ref` (`provider="anilist"`, `external_id` = AniList id) so each title is matched once; store `synopsis` (HTML-stripped), `year`, `genres`, `banner`; `averageScore` needs a schema v4 column (`title.score`).
- Trigger: fire-and-forget on DetailsService refresh (same pattern as stale refresh); failures silent, never block streaming. Display: synopsis in Details/Home preview (already rendered when present), score near title when available.
- Out of scope even then: MAL/AniList list sync (separate feature), characters/gallery/trailers (later still).
- In-terminal video (`--vo=kitty/sixel`) — opt-in experiment at most, never default.
- Search facet filters (status/year/genre) — Lucifer data has no such facets; pagination instead.
- Any source-specific code in the app shell — the app ships knowing only the `Provider` contract.

---

## 2. Live-site verification (2026-12-06)

Checked directly against `https://luciferdonghua.in` before designing:

- Homepage and WP REST search (`/wp-json/wp/v2/search?search=great%20ruler`) return 200 to plain HTTPS fetch with a browser UA. Cloudflare is present (`server: cloudflare`, `cf-cache-status: DYNAMIC`) but not challenging right now.
- Episode page `…/the-great-ruler-da-zhuzai-episode-35-subtitle/` (200, 454KB) contains `window.luciferEpMap` with 52 entries (`{"…episode-52-subtilte/":"52", …}` — note the site's own typo `subtilte` in the EP52 URL; **episode URLs must always be used verbatim, never synthesized**) and 62 `lucifer-epcard` mentions, plus a `.mirror` server `<select>`.
- Posters are served as `.webp` (e.g. `…/uploads/2026/11/martial-universe-season-7-….webp?resize=247,350`). This drives the Phase 5 image spike (§8).

---

## 3. Architecture

### 3.1 Workspaces

```
TUI-Stream/
  package.json                 Bun workspaces root: scripts (dev, test, typecheck, smoke)
  tsconfig.base.json           strict TS; per-package configs extend it
  apps/
    tui/                       @tui-stream/tui — OpenTUI app
      src/
        ui/                    screens: Home, Search, Details, Player, UpNext,
                               Queue, Settings, Help overlay, shared widgets
        services/              HomeService, SearchService, DetailsService,
                               PlaybackService, DownloadService, ImageService
        main.tsx               composition root (wires providers, storage, net)
  packages/
    core/                      @tui-stream/core — no UI, no SQLite
      src/domain/              Title, Playable, StreamDTO, ProviderRef, enums
      src/providers/           Provider contract, Capability, DTOs, Registry,
                               generic HTML/episode/media utilities for adapters
      src/aggregator/          fan-out, timeouts, circuit breaker, matching/merge,
                               stale-while-revalidate refresh
      src/net/                 Fetcher interface + FetchFetcher + BrowserFetcher
    storage/                   @tui-stream/storage
      src/                     bun:sqlite open (WAL), migrations, repositories
  providers/
    lucifer/                   @tui-stream/provider-lucifer — the one adapter
      src/                     LuciferProvider + site-specific parsers
      test/fixtures/           saved HTML/JSON captured from the live site
```

### 3.2 Dependency rules (enforced by package boundaries)

- UI depends on **services** only. Services depend on **storage** and the **aggregator**.
- Only the aggregator/registry layer knows providers exist; only `apps/tui/src/main.tsx` imports `@tui-stream/provider-lucifer`.
- `packages/core` imports no UI and no storage. `providers/lucifer` imports only core types/utilities and the `Fetcher` interface — never a concrete fetcher.
- A new provider = one new folder under `providers/` + one registration line in the composition root. No UI, service, or schema changes.

### 3.3 Data flow

1. **Render path reads SQLite only.** Every screen renders from repositories — instant, offline-capable, never blocked on network (plan §7.1/§8 rule).
2. **Refresh path:** services trigger aggregator refreshes in the background (feeds, details, playables). The aggregator upserts into SQLite and emits change events; affected screens re-read and redraw.
3. **Search:** input debounced 300ms → `SearchService` → `Aggregator.search` (Lucifer live-search AJAX on page 1, WP REST fallback) → upsert `title` + `provider_ref` → results list renders from DB. Selecting a result opens Details, which ensures playables are cached (background refresh if stale) and renders the episode list from DB.
4. **Play:** `PlaybackService` computes the next playable from DB (§5), prefers a downloaded local file, otherwise asks the aggregator to resolve via the title's `provider_ref` entries in priority order, falling back across mirror servers on failure; the last-good server per title is remembered.

### 3.4 Resilience (aggregator / registry)

- Parallel fan-out with a **5s per-adapter timeout**; partial results always returned — one slow/failing provider never blanks a screen.
- **Circuit breaker** per provider: failure count + `cooldown_until` in `provider_state`; a small health marker in the app header shows provider status.
- **Retry with backoff** in `net` (fetch/browser layer).
- **Stale-while-revalidate:** feeds TTL 30m; details/playables TTL 5m per title — DB served immediately, background refresh when older (amended 2026-12-06 from the original 1h, per user decision).
- Provider enable/disable/priority are data (`provider_state`), changeable in Settings without code changes.

---

## 4. Canonical model & database

SQLite is the single source of truth (plan §8). WAL mode, single-process writes via `bun:sqlite`, `schema_version` stored in `settings`, migrations run at startup. Default DB path: `~/.local/share/tui-stream/app.db`. Image cache is filesystem-only (§8).

| Table | Key fields | Powers |
|---|---|---|
| `title` | id (ours), kind, name, aliases, year?, synopsis?, poster?, banner?, genres, status | everything |
| `provider_ref` | title_id, provider, external_id, confidence, manual | adapter attachment, manual relink |
| `playable` | id, title_id, provider, external_ref (episode page URL), number?, label, name?, duration?, air_date? | episode lists, resolve |
| `feed_cache` | provider, feed_id, page, payload, fetched_at, ttl | rails rendered stale |
| `provider_state` | provider, enabled, priority, failure_count, cooldown_until | circuit breaker (last-good stream server per title is kept in `settings`) |
| `shelf_layout` | shelf_id, position, enabled | Home shelf order/visibility |
| `progress` | title_id, playable_id, position_sec, duration, updated_at | Continue Watching, resume |
| `watched` | title_id, playable_id, watched_at | next-unwatched logic |
| `watchlist` | title_id, added_at | Watchlist shelf |
| `downloads` | playable_id, title_id, path?, status, bytes_done, bytes_total, error?, created_at, updated_at | queue, offline play |
| `settings` | key, value (JSON) | player, images, paths, thresholds |

Nullable title fields (`synopsis`, `banner`, `year`) exist in schema from day one; Lucifer simply leaves them null in v1.

---

## 5. Provider contract

```ts
type Capability = "SEARCH" | "FEEDS" | "DETAILS" | "PLAYABLES" | "RESOLVE";

interface Provider {
  readonly id: string;                 // "lucifer-donghua"
  readonly name: string;
  readonly kinds: Set<MediaKind>;
  readonly capabilities: Set<Capability>;

  search(query: string, page: number): Promise<TitleDTO[]>;       // SEARCH
  feeds(): Promise<FeedSpec[]>;                                     // FEEDS
  feed(feedId: string, page: number): Promise<TitleDTO[]>;          // FEEDS
  details(ref: string): Promise<TitleDTO>;                          // DETAILS
  playables(ref: string): Promise<PlayableDTO[]>;                   // PLAYABLES
  resolve(playableRef: string): Promise<StreamDTO[]>;               // RESOLVE — ordered candidates
}
```

The aggregator calls only declared capabilities. Adapters receive a `Fetcher` (`get(url)`, `post(url, body)` → `{status, finalUrl, html, headers}`, cookie jar included) and never touch the network directly.

### 5.1 Lucifer adapter mapping (port from reference)

| Capability | Implementation (ported logic) |
|---|---|
| `search` | Page 1: theme live-search AJAX `POST /wp-admin/admin-ajax.php` (`action=ts_ac_do_search`) → posters/genres/latest-episode in one JSON response. Later pages / AJAX failure: WP REST `/wp-json/wp/v2/search?search=&per_page=&page=` (total from `x-wp-total` header), then best-effort thumbnail enrichment from the `?s=` HTML page keyed by normalized title. Search indexes **series**, not episodes. `/anime/<slug>/` URLs are 301-to-homepage and are never stored as episode URLs. |
| `feeds` / `feed` | Homepage poster sections, allowlisted by heading: Popular Today, Latest Release, Top Movies, Completed, Recommendation. Items: title, URL, thumbnail, episode badge, kind badge. Max 12 per section (reference behaviour). |
| `details` | From hub/episode page: series title, poster (`img.wp-post-image`, else `extractImageUrl` fallback), episode count from the episode map. Synopsis/score/banner = null in v1. |
| `playables` | In order: (1) parse `window.luciferEpMap` JSON (with trailing-comma recovery, URLs unescaped `\/` → `/`, used verbatim), (2) `.lucifer-epcard[data-label]` cards, (3) if start page is a hub, fetch its newest episode and read its map, (4) generic episode links on the page, (5) bounded next/prev neighbourhood crawl. Deduped by URL, sorted by episode number, start URL included only if it is itself an episode page. |
| `resolve` | Fetch episode page → extract media (iframes, `meta[itemprop=embedUrl]`, player scripts, JSON-escaped URLs, direct `.mp4`/`.m3u8`; providers seen: dailymotion/youtube/vimeo/direct) → `StreamDTO[]` in page order; `.mirror` `<select>` servers appended as fallback candidates for the aggregator to try in order. |

Generic HTML helpers (anchors/attrs/absolutize), generic episode-link extraction, neighbour crawling, and media extraction live in `packages/core/src/providers/` utilities — ported from the reference core — so a second adapter starts from the same base. All Lucifer-specific selectors stay in `providers/lucifer`.

### 5.2 Matching (designed-in, single-provider in v1)

1. Shared external IDs first (when a second provider exists).
2. Else fuzzy normalized title/aliases with year + episode count tie-breakers.
3. Manual relink on the Details screen stores `provider_ref.manual = true` and is never re-guessed.

With one provider in v1, matching is identity; the schema and aggregator seams exist so AniList-class providers slot in later.

---

## 6. Screens, navigation, keybindings

Back-stack navigation (`esc` pops). Tabs `1–4` (Home/Search/Queue/Settings), `/` focuses search, `?` help, `q` quit (asks `y/n` while downloads are active). Header shows tab labels, active-download count, Now Playing indicator, and provider health marker. Footer shows context key hints; transient toasts report errors/completions.

**Core interaction rule (plan §2): Home is for watching. Search is for choosing.**

| Where | Enter | `i` | Notes |
|---|---|---|---|
| Home · Continue Watching | Resume at saved position | Details + episodes | |
| Home · New Episodes | Play that episode now | Details + episodes | |
| Home · feed shelf / Watchlist | Play next unwatched (EP1 if new) | Details + episodes | |
| Search · result | Open Details + episode list | — | `p` = play next unwatched (power shortcut) |
| Details · episode | Play that episode | — | `d` download one, `space` select, `D` queue selection |

**Next-to-play per title:** unfinished episode → resume; else first unwatched after last watched; else latest episode.

- **Home:** hero (auto-focused Play; newest unwatched episode of an in-progress/watchlisted title, else top item of the first feed shelf) + shelves — Continue Watching (progress bars), New Episodes (followed titles with cached playables newer than last watched), My Watchlist, then feed shelves from `shelf_layout`. Cards are **large portrait posters (2:3)** with episode/kind badges and progress bars; shelves scroll horizontally, ↑↓ moves between shelves. Remote shelves render from `feed_cache` even when stale.
- **Search:** debounced input, results list, poster preview pane (kind badge, latest episode, genres when known — no score/synopsis in v1). Pagination with `[` (previous page) / `]` (next page); facet filters deferred.
- **Details:** poster header (no banner art exists in Lucifer data — an enlarged poster crop fills the banner slot; collapses under ~30 terminal rows, `b` toggles), meta line (kind · episode count · latest badge · genres if known), episode list with status icons (○ available · ↓ queued/downloading · ⇣ downloaded · ✓ watched). **Gallery/Characters tabs and `t` trailer are hidden in v1** — no source exists; they appear only with a future metadata provider.
- **Player:** remote-control screen over mpv IPC (below). `esc` detaches to the previous screen while mpv keeps playing in its own window; the header Now Playing indicator reopens the remote.
- **Up Next:** overlay when `eof-reached` fires — 8s countdown → next episode; if caught up, fall back to Details.
- **Queue:** downloading (live %/MB/ETA), waiting, completed/failed sections; `space` pause/resume, `x` cancel, `r` retry, `K/J` reorder, `c` clear done, `p` play completed.
- **Settings:** images mode (auto | kitty | sixel | iterm2 | blocks | off), poster size (small | medium | large), show banner, cache limit + clear, default player (mpv), source (local-first | stream), autoplay next, mark-watched-at % (default 90), download dir (`~/Videos/anime`), provider enable/priority, shelf enable/reorder. Trailer mode setting deferred with the trailer feature.

---

## 7. Playback, downloads, images, errors

### 7.1 PlaybackService — mpv IPC

- Startup check for mpv; if missing, Play actions show a setup toast (`brew install mpv`) while the rest of the app stays usable.
- Launch: `mpv --input-ipc-server=<os.tmpdir>/tui-stream-<pid>.sock --start=<resume-sec> <url>` plus referrer/headers when the `StreamDTO` carries them.
- Observe over the socket: `time-pos`, `duration`, `pause`, `eof-reached`, `volume`, `track-list`. Send: pause toggle, `seek ±5s`, volume ±5, `cycle sub`, episode switch = relaunch mpv for next/prev episode (deterministic vs playlist surgery).
- Save `progress` every 10s and on pause/exit/EOF. At ≥90% of duration (setting): insert `watched`, delete `progress`.
- External mpv exit → socket close → final save attempt, cleanup, header indicator clears.
- Local file wins: a `downloads.status = done` row for the playable short-circuits resolve entirely.
- Skip Intro (Phase 7, conditional): shown in the first 90s only when mpv reports chapters; sends `seek` past the intro chapter.

### 7.2 DownloadService — persistent yt-dlp queue

- Worker pool of 2; jobs persisted in `downloads` (`queued | downloading | paused | done | failed | cancelled`), so the queue survives restarts — `downloading` rows requeue on launch.
- Per job: resolve playable → spawn `yt-dlp --impersonate chrome -c -o "<downloadDir>/<sanitized title> EP<num>.%(ext)s" <url>`; parse progress lines (`%`, sizes, ETA/speed) → DB update throttled to 500ms → Queue screen redraw.
- Pause = SIGSTOP/SIGCONT on the yt-dlp process; cancel = SIGTERM (partial file kept; `-c` resumes on retry); retry re-resolves then respawns.
- yt-dlp missing → clear error on queue actions (yt-dlp is installed on the target machine).
- Batch: `space`-select episodes on Details, `D` enqueues the whole selection.

### 7.3 ImageService

- OpenTUI `<image>` performs protocol rendering (Kitty / iTerm2 / Sixel / half-block detection is the renderer's job); our layer owns everything else.
- Cache: `~/.cache/tui-stream/images/<url-hash>-<w>x<h>.<ext>`, atomic tmp+rename writes, **500MB cap with LRU eviction by mtime**, `[Clear cache]` in Settings.
- Poster-shaped placeholder (`░░ loading ░░` box) so the UI never blocks; cursor-driven loads debounced 150ms with per-pane generation tokens cancelling stale fetches; medium images for lists, large only for hero/Details.
- Images unmount on navigation/resize (screen switch drops image components) — the stale-image bug class from plan §6 is handled by construction + Phase 5 manual verification.
- **Phase 5 opening spike:** verify OpenTUI renders Lucifer's `.webp` posters in Ghostty. If unsupported, cache-fill transcodes to JPEG/PNG (macOS `sips`, or ImageMagick when present) and stores the transcoded file. The transcode tool choice is an output of that spike, recorded in the Phase 5 plan.

### 7.4 Error handling

- Typed errors (`ProviderTimeout`, `CircuitOpen`, `ChallengeFailed`, `MpvMissing`, `YtDlpMissing`, `NetworkError`) → toast + inline shelf/row state with `r` retry. Stale cache renders wherever data exists; spinners only on genuinely empty states.
- Challenge handling lives entirely in `net`: `FetchFetcher` detects challenge pages → `BrowserFetcher` (Playwright stealth Chrome) loads the page, harvests `cf_clearance` into the shared cookie jar, returns rendered DOM → fetch resumes. If the browser path fails, surface `ChallengeFailed` with a retry affordance.
- Scraped-data parse failures return empty results, log, and count against provider health (feeding the circuit breaker).

---

## 8. Build phases

Each phase ends with a runnable app and green `bun test` + typecheck. Phases 1–2 need no user action; Phase 3 requires `brew install mpv`.

| Phase | Scope | Exit demo |
|---|---|---|
| **1. Skeleton** | Bun workspaces (4 packages), strict TS configs, OpenTUI shell (header tabs, footer hints, help overlay, back-stack), Settings screen persisted, SQLite open/WAL/migrations with **all** tables, repositories, core domain + Provider contract types, Registry/Aggregator/Fetcher interfaces with stubs, Lucifer package stub serving fixtures (no network) | Navigable empty app; settings survive restart; DB created with full schema; search screen demoable against fixture stub; tests + typecheck green |
| **2. Provider** | Lucifer port (search/feeds/details/playables/resolve + generic utilities), FetchFetcher + BrowserFetcher fallback, real aggregator (timeouts, circuit breaker, TTL/SWR), live Search and Details-from-DB | Search "great ruler" → Details lists all 52 episodes from DB; re-entry is instant and works offline; killing network still shows cached data |
| **3. Playback** | mpv launcher + IPC controller, Player remote screen, progress@10s, watched@90%, resume, next-unwatched computation, basic Up Next, mpv-missing guidance | Enter on Home plays; quit mpv mid-episode → Continue Watching resumes there; episode ends → Up Next plays the next |
| **4. Home** | Hero pick, local shelves (Continue Watching / New Episodes / Watchlist) + feed shelves from `shelf_layout`, Enter-to-play rule, watchlist actions `a`, background feed refresh, Settings shelf toggles | Streaming-style Home matching the approved mockup (big portrait cards, text-first until Phase 5) |
| **5. Images** | WebP spike → transcode decision, ImageService (cache/LRU/debounce/placeholders), posters on Home/Search/Details, image-mode + poster-size settings | Posters on all screens in Ghostty; rapid tab-switching and resizes leave zero stale artifacts; second visit is cache-instant |
| **6. Downloads** | DownloadService (yt-dlp pool, progress parsing, pause/cancel/retry/reorder), Queue screen, persistence + relaunch-resume, batch `D`, local-first playback | Queue single + batch downloads; kill app mid-download → relaunch resumes; downloaded episode plays from disk |
| **7. Polish** | Up Next polish, Skip Intro where chapters exist, provider health marker + toasts, shelf reorder in Settings, cache clear, README + keybinding docs | Full v1 feature set. Gallery/Characters/Trailer explicitly remain deferred pending a metadata provider (§1) |

---

## 9. Testing strategy

- **Parser unit tests** (`providers/lucifer`): saved live fixtures — `luciferEpMap` (incl. trailing-comma recovery and verbatim-URL cases), ep-cards, media extraction and mirror/resolve ordering, home sections, live-search JSON, WP REST payloads, mirror options. Fixtures are minimal excerpts captured from the live site (episode page + homepage verified 2026-12-06).
- **Provider contract suite:** one shared suite every `Provider` must pass against a fake `Fetcher` — search returns well-formed `TitleDTO[]`, feed ids are stable, playables are deduped/sorted, resolve returns ordered candidates. Breakage shows up here before the UI.
- **Aggregator unit tests** with fake providers: 5s timeout → partial results, circuit breaker opens/cools down, SWR serves stale then refreshes, priority ordering.
- **Storage tests:** migrations from empty and from each prior version on temp DBs; repository CRUD; WAL sanity.
- **Service integration tests:** fake mpv IPC socket server (progress saves, watched@90%, EOF event); fake yt-dlp executable emitting progress lines (download lifecycle, pause/cancel/retry, relaunch-resume).
- **Render tests:** OpenTUI test-renderer snapshots per screen with stub services (pattern follows the reference repo's `tui-render.test.tsx`).
- **Manual gates per phase:** live smoke (`bun run smoke search "great ruler"`, browser-fallback path forced once) + Ghostty checklist (navigation, resize, image clearing from Phase 5).
- **Definition of done per phase:** `bun test` and `bun run typecheck` green, exit demo above performed.

---

## 10. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Terminal image differences (Ghostty first, iTerm2 second) | OpenTUI protocol handling + manual override setting + half-block fallback; Phase 5 spike before committing cache format |
| `.webp` posters unrenderable by OpenTUI | Phase 5 spike; transcode-on-cache-fill (`sips`/ImageMagick) — decision recorded in Phase 5 plan |
| Stale images on screen | Unmount images on every navigation/resize; central ImageService owns all rendering; manual Ghostty gauntlet in Phase 5 exit |
| mpv not installed | Startup check with setup message (Phase 3); app fully usable for browse/search/download meanwhile |
| Playwright browser fallback weight (Chromium download, stealth upkeep) | Isolated in `net/BrowserFetcher` behind the `Fetcher` interface; fetch path is the default and verified working today |
| Site structure changes break Lucifer parsing | Fixture-based parser tests + contract suite; all selectors confined to `providers/lucifer` |
| Queue lost on crash | Queue persisted in SQLite; `downloading` → requeued on launch (Phase 6) |
| Scope creep toward AniList-era features | Non-goals (§1) explicit; Gallery/Characters/Trailer gated on a future metadata provider |

---

## 11. Deferred / open items (by design)

- Metadata provider (AniList or Jikan) — adds synopsis/scores/banners/trailers/gallery and unlocks the hidden Details tabs; requires the §5.2 matching machinery to be exercised for real.
- MAL/AniList list sync via a future `sync_queue`.
- In-terminal playback experiment (`--vo=kitty/sixel`).
- Poster transcode tool — decided by the Phase 5 spike, not now.
- Default paths (`~/.local/share/tui-stream/`, `~/.cache/tui-stream/`, `~/Videos/anime`) — constants in Phase 1, Settings-overridable where the plan calls for it (download dir, cache limit).
