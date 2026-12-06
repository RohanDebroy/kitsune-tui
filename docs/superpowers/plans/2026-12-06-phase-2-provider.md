# Phase 2 (Provider) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]` syntax for tracking).

**Goal:** Live Lucifer Donghua provider (search/feeds/details/playables/resolve) behind resilient fetching (fetch → stealth-Chrome fallback), circuit breaker + TTL caching in SQLite, and a working Search → Details flow rendering episodes from the DB.

**Architecture:** Port the reference repo's generic parsers into `packages/core/src/providers/` and its HTTP/browser layers into an upgraded `net` (domain/path `CookieJar`, challenge detection, `BrowserFetcher` lazy-loaded, `ResilientFetcher` auto chain). The Lucifer adapter becomes a thin live implementation over those utilities + the `Fetcher` interface. Aggregator gains a persisted circuit breaker (injected store callbacks, core stays storage-free) and single-provider passthroughs; new `FeedService`/`DetailsService` own TTL/SWR policy over SQLite (migration v2 adds freshness timestamps). UI wires Search Enter → Details screen; Home/playback/downloads remain later phases.

**Tech Stack:** Bun 1.4.5, TypeScript strict, `bun:sqlite`, OpenTUI React, `playwright` + `playwright-extra` + `puppeteer-extra-plugin-stealth` (core deps, lazy dynamic import), system Chrome for live smoke.

**Spec:** `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§3.3–3.4 data flow/resilience, §4 tables, §5 provider contract + §5.1 Lucifer mapping, §7.4 errors, §8 Phase 2 row). Reference implementation to port from: `/Users/rohandebroy/Downloads/vids/great-ruler-s1/packages/core/src/` (`core/html.ts`, `core/episodes.ts`, `core/media.ts`, `core/search.ts`, `core/home.ts`, `core/challenge.ts`, `core/http.ts`, `core/browser.ts`, `adapters/lucifer-donghua.ts`). Live fixtures already captured: `providers/lucifer/test/fixtures/{episode-page.html,home-page.html,hub-page.html,live-search.json,wp-search.json}` (verified 2026-12-06: epMap 50 entries incl. verbatim `episode-52-subtilte`, dm player `xcj74/k1Gv7iBW1oYBBhzXTSi`, 23 home cards across Popular Today + Latest Release).

## Global Constraints

- Episode/series URLs are used **verbatim** from the site — never synthesized or "fixed" (the live epMap itself contains `…episode-52-subtilte/`).
- No live network in unit tests: `FakeFetcher` route maps + captured fixtures only. Live/browser verification is manual smoke (Task 8).
- Timeouts/TTLs (spec §3.4): aggregator per-provider 5s; fetch 30s; browser navigation 30s; feed TTL 30m; details/playables TTL 1h; circuit opens after 3 consecutive failures for 60s; neighbour crawl capped at 100 pages.
- `playwright*` deps are lazy-imported inside `BrowserFetcher` only; importing `@tui-stream/core` must never launch a browser or require the packages at module top level. Unit tests never launch a browser (injected fake solver).
- Schema changes are additive migrations only (`v1 → v2` adds columns; never renames/drops). Unknown/corrupt versions throw clearly (Phase 1 fix preserved).
- UI reads SQLite via services; screens never call providers/fetchers directly. Only `apps/tui/src/main.tsx` constructs concrete fetchers/providers.
- Env knobs: `TUI_STREAM_DB` (Phase 1), `TUI_STREAM_FETCHER=browser` forces browser-first chain for smoke/debugging.

## Review Focus

1. **Challenge on the live-search POST**: user still gets results (cookies warmed via browser, else WP REST fallback) — never a hang or blank screen. → pinned in Task 4 (AJAX 500/challenge → REST) and Task 3 (POST warm-retry).
2. **Episode page without `luciferEpMap`** (site markup change): ep-cards → generic links → bounded crawl fallbacks still yield a correct list. → pinned in Task 4 (map-stripped fixture variant).
3. **Details refresh fails while cached episodes exist** (site down mid-session): cached list stays on screen with a warning; no crash, no blank. → pinned in Task 6.
4. **Circuit opens for Lucifer** (site down for a while): search fails fast with a typed error instead of waiting 5s per keystroke-debounce; recovers automatically after cooldown. → pinned in Task 5 with injected clock.
5. **Cookie leakage**: cookies scoped to `luciferdonghua.in` (incl. `cf_clearance`) must never be sent to another origin. → pinned in Task 3 `CookieJar` unit tests (domain/path mismatch).

## File Structure

```
packages/core/
  package.json                    + deps playwright, playwright-extra, puppeteer-extra-plugin-stealth
  src/providers/html.ts           port: decodeEntities, stripTags, attr, absolutize, openingTags, anchors, extractImageUrl, unescapeUrl
  src/providers/episodes.ts       port: normalizeUrl, sameUrl, episodeNumber, dedupe/sort, extractGenericEpisodeLinks,
                                  extractNext/PrevUrl, genericNeighbourUrls, extractMirrorOptions, extractSeriesTitleFromHtml,
                                  crawlNeighbourhood(fetcher, seed, {maxPages, neighbourUrls})
  src/providers/media.ts          port: extractMediaLinks(html, url): StreamDTO[] (dailymotion/youtube/vimeo/direct)
                                  + mergeStreamCandidates(...lists) dedupe
  src/providers/search.ts         port: parseLiveSearchResults, parseWordPressSearch, extractSearchThumbnails (→ TitleDTO[]/Map)
  src/providers/home.ts           port: parseHomeSections (→ {title, items}[])
  src/challenge.ts                port: looksLikeChallenge
  src/net.ts                      upgraded: CookieJar (domain/path), FetchFetcher (jar+headers, NetworkError wrapping),
                                  BrowserFetcher (lazy playwright-extra+stealth), ResilientFetcher (auto chain), Fetcher/PageData (+rendered?)
  src/aggregator.ts               + circuit breaker (injected store/clock) + passthroughs detailsFor/playablesFor/feedFor/resolveFor
  src/index.ts                    barrel (+ providers/* re-exports for adapters)
  test/providers-*.test.ts, test/net*.test.ts, test/aggregator-circuit.test.ts
packages/storage/
  src/db.ts                       SCHEMA_VERSION=2, MIGRATION_V2 (title.details_fetched_at, playable.fetched_at)
  src/titles.ts                   + TitleRow.detailsFetchedAt, setDetailsFetchedAt, findByProviderRef; PlayableRepo fetched_at + latestFetchedAt
  src/feeds.ts (new)              FeedCacheRepo, ProviderStateRepo
  test/db-v2.test.ts, test/feeds.test.ts (+ titles fetched_at assertions)
providers/lucifer/
  src/lucifer.ts                  live implementation over Fetcher + core providers/* utils (replaces stub)
  src/fixtures.ts                 DELETED (stub constants gone)
  test/fixtures/                  already committed (episode/home/hub pages, live-search.json, wp-search.json)
  test/lucifer.test.ts            rewritten: FakeFetcher routes over fixtures
apps/tui/
  src/services/feed.ts (new)      FeedService: specs + items with 30m SWR over feed_cache
  src/services/details.ts (new)   DetailsService: DB-first details/playables with 1h SWR
  src/ui/screens.tsx              SearchScreen cursor+Enter→onOpen; DetailsScreen (replaces placeholder);
                                  honest Phase-3/6 toasts on episode Enter/d; Home hint reworded (no unimplemented 'a')
  src/ui/App.tsx                  details wiring, footer hints, AppServices {search, settings, details, queueCount}
  src/main.tsx                    ResilientFetcher (+ TUI_STREAM_FETCHER=browser), createLuciferProvider(fetcher),
                                  circuit callbacks via ProviderStateRepo, DetailsService/FeedService construction
  test/details-service.test.ts, test/feed-service.test.ts, test/details-render.test.tsx (+ search-flow render test in app-render)
README.md                         Phase 2 status + smoke instructions
```

---

### Task 1: Core generic provider utilities (ports)

**Files:**
- Create: `packages/core/src/providers/html.ts`, `episodes.ts`, `media.ts`, `search.ts`, `home.ts`, `packages/core/src/challenge.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/providers.test.ts` (inline-snippet unit tests; captured-fixture assertions live in Task 4)

**Interfaces:**
- Consumes: core DTOs (`TitleDTO`, `PlayableDTO`, `StreamDTO`).
- Produces (exact signatures Tasks 3–4 consume):
```ts
// html.ts — behaviour-identical ports of reference core/html.ts
export function decodeEntities(input: string): string;
export function stripTags(input: string): string;
export function attr(tag: string, name: string): string | null;
export function absolutize(href: string, base: string): string | null;
export function openingTags(html: string, tagName: string): Generator<string>;
export function anchors(html: string): Generator<string>;
export function extractImageUrl(html: string, baseUrl: string): string | null;
export function unescapeUrl(raw: string): string;
// episodes.ts (EpisodeRef → PlayableDTO {externalRef,label,number})
export function normalizeUrl(url: string): string;
export function sameUrl(a: string, b: string): boolean;
export function episodeNumber(label: string, url: string): number | undefined;
export function dedupeEpisodes(eps: PlayableDTO[]): PlayableDTO[];
export function sortEpisodes(eps: PlayableDTO[]): PlayableDTO[];
export function extractGenericEpisodeLinks(html: string, baseUrl: string): PlayableDTO[];
export function extractNextUrl(html: string, baseUrl: string): string | null;
export function extractPrevUrl(html: string, baseUrl: string): string | null;
export function genericNeighbourUrls(html: string, baseUrl: string): string[];
export function extractMirrorOptions(html: string, baseUrl: string): { name: string; url: string }[];
export function extractSeriesTitleFromHtml(html: string): string | null;
export function extractTitleFromHtml(html: string): string | null;
export function crawlNeighbourhood(fetcher: Fetcher, seed: string, opts: {
  maxPages: number; neighbourUrls?: (html: string, url: string) => string[];
}): Promise<PlayableDTO[]>;
// media.ts
export function extractMediaLinks(html: string, pageUrl: string): StreamDTO[]; // {provider, url: embed-or-canonical}
export function mergeStreamCandidates(...lists: StreamDTO[][]): StreamDTO[];    // dedupe by provider+url, order preserved
// search.ts
export function parseLiveSearchResults(payload: unknown, baseUrl: string): TitleDTO[];
export function parseWordPressSearch(payload: unknown, baseUrl: string): TitleDTO[];
export function extractSearchThumbnails(html: string, baseUrl: string): Map<string, string>;
// home.ts
export interface HomeItem { title: string; url: string; thumbnail?: string; badge?: string; kind?: string }
export interface HomeSection { title: string; items: HomeItem[] }
export function parseHomeSections(html: string, baseUrl: string): HomeSection[];
// challenge.ts
export function looksLikeChallenge(html: string, status?: number): boolean;
```
DTO mapping rules: live-search `group`/`post_type` → `kind`: `"anime"` group or `post_type: "TV"` → `"anime"`, `post_type: "MOVIE"` or group containing `movie` → `"movie"`, else `"other"`; `latestEpisodeLabel = post_latest` verbatim (may be `"50 [102] [4K]"`); poster thumbnail `resize=` rewritten to `resize=247,350` (reference behaviour). WP REST: `subtype: "anime"` → instant `"anime"`, else `"other"`.

- [ ] **Step 1: Write failing tests** (inline snippets modelled on the captured fixtures' shapes)
```ts
test("extractGenericEpisodeLinks finds /episode-12/ links, skips share hosts, dedupes+sorts")
test("extractMirrorOptions reads the mirror <select> (name+url, absolutized)")
test("extractNextUrl/PrevUrl honour rel=next/prev and class nav-next")
test("episodeNumber parses 'Ep 03', episode-52-subtilte URLs, and bare labels")
test("extractMediaLinks: dailymotion data-video script → geo player URL with video id; iframe embed kept; deduped")
test("parseLiveSearchResults: {anime:[{all:[…]}]} → DTOs with genres split, latest verbatim, poster resize rewritten")
test("parseWordPressSearch: non-array → []; items without url/title skipped")
test("parseHomeSections: allowlisted headings only, ≤12 items/section, badge+kind captured")
test("looksLikeChallenge: 'Just a moment...' title and cf-chl markers true; normal page false")
test("crawlNeighbourhood walks next links and stops at maxPages (FakeFetcher counting pages)")
```
- [ ] **Step 2: Run tests to verify failure** — `bun test packages/core/test/providers.test.ts` → FAIL module missing.
- [ ] **Step 3: Port implementations** from the reference files listed in the header, adapting types as above. `crawlNeighbourhood` drops `DiscoverContext`/adapter coupling: signature exactly as Interfaces; internally uses `extractGenericEpisodeLinks` + seed-as-episode + neighbour queue (reference algorithm, maxPages bound, dedupe+sort at end, seed included only if it parses as an episode URL).
- [ ] **Step 4: Run tests + typecheck** — PASS.
- [ ] **Step 5: Commit** — `feat(core): generic provider utilities (html/episodes/media/search/home/challenge) ports`

### Task 2: Storage v2 + freshness/feed/state repositories

**Files:**
- Modify: `packages/storage/src/db.ts` (SCHEMA_VERSION 2, MIGRATION_V2, sequential step runner), `src/titles.ts` (detailsFetchedAt, setDetailsFetchedAt, findByProviderRef, playable fetched_at + latestFetchedAt)
- Create: `packages/storage/src/feeds.ts` (`FeedCacheRepo`, `ProviderStateRepo`)
- Modify: `packages/storage/src/index.ts`
- Test: `packages/storage/test/db-v2.test.ts`, `test/feeds.test.ts`

**Interfaces:**
- Consumes: Task 1 (none directly), Phase 1 storage.
- Produces:
```ts
export const SCHEMA_VERSION = 2;
// V2 (additive): ALTER TABLE title ADD COLUMN details_fetched_at TEXT;
//                ALTER TABLE playable ADD COLUMN fetched_at TEXT;
// runner: existing 0 → V1+V2; existing 1 → V2 only; existing 2 → none; >2/garbage → throw (Phase 1 semantics preserved)
// titles.ts additions:
TitleRow.detailsFetchedAt: string | null
TitleRepo.setDetailsFetchedAt(id: number, iso: string): void
TitleRepo.findByProviderRef(provider: string, externalId: string): TitleRow | null
PlayableRow.fetchedAt: string | null
PlayableRepo.replaceForTitle(titleId, provider, items, fetchedAtIso?: string): void // default now; stamps every inserted row
PlayableRepo.latestFetchedAt(titleId: number): string | null                        // MAX(fetched_at)
// feeds.ts:
export interface FeedCacheEntry { payload: string; fetchedAt: string; ttlSec: number }
export class FeedCacheRepo {
  get(provider: string, feedId: string, page: number): FeedCacheEntry | null
  set(provider: string, feedId: string, page: number, payload: string, ttlSec: number, fetchedAtIso?: string): void
}
export interface ProviderStateRow { provider: string; enabled: boolean; priority: number; failureCount: number; cooldownUntil: string | null }
export class ProviderStateRepo {
  get(provider: string): ProviderStateRow | null
  upsert(provider: string, patch: { enabled?: boolean; priority?: number; failureCount?: number; cooldownUntil?: string | null }): ProviderStateRow
}
```
- [ ] **Step 1: Write failing tests**
```ts
test("v1 DB upgrades to v2 preserving rows; new columns null on old rows")
  // build v1 schema by setting version=1 + only V1 tables? Simpler: migrate fresh (v2), then simulate v1 by recreating: open, runMigrations, downgrade settings to '1' + DROP columns not possible — instead create v1 db via exported MIGRATION_V1? Expose for tests: export const MIGRATION_V1_SQL in db.ts (named export, test-only use documented). Insert title row, set version '1', runMigrations → version 2, row intact, details_fetched_at null.
test("fresh DB lands directly at v2 shape (columns exist)")
test("replaceForTitle stamps fetched_at; latestFetchedAt returns it; refresh replaces stamp")
test("findByProviderRef round-trips; setDetailsFetchedAt persists")
test("FeedCacheRepo set/get round-trip; overwrite replaces payload+timestamp")
test("ProviderStateRepo upsert creates then patches (failureCount/cooldownUntil), get returns typed row")
```
- [ ] **Step 2: Run tests → FAIL.** **Step 3: Implement.** (Export `MIGRATION_V1_SQL` from db.ts for the upgrade test.) **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(storage): schema v2 (freshness timestamps) + feed/provider-state repos`

### Task 3: Resilient fetching (CookieJar, BrowserFetcher, ResilientFetcher)

**Files:**
- Modify: `packages/core/src/net.ts` (CookieJar, FetchFetcher refactor), `packages/core/package.json` (+ playwright deps)
- Create: `packages/core/src/net-browser.ts` (`BrowserFetcher`), `packages/core/src/net-resilient.ts` (`ResilientFetcher`) — keep `net.ts` from ballooning; barrel re-exports all.
- Modify: `packages/core/src/index.ts`, `packages/core/src/provider.ts`? No — `Fetcher`/`PageData` stay in net.ts; add `rendered?: boolean` to PageData.
- Test: `packages/core/test/net.test.ts` (extend Phase 1 tests), `test/cookie-jar.test.ts`, `test/resilient-fetcher.test.ts`

**Interfaces:**
- Consumes: `looksLikeChallenge` (Task 1), `NetworkError`, `ChallengeFailedError`.
- Produces:
```ts
export interface CookieLike { name: string; value: string; domain?: string; path?: string }
export class CookieJar {
  constructor(initialHeader?: string)
  set(cookie: CookieLike): void
  absorb(cookies: CookieLike[]): void
  addCookieHeader(header: string): void
  addSetCookieHeaders(headers: Headers): void
  header(url: string): string  // domain/path filtered, longest-path first; "" when none match
}
export class FetchFetcher implements Fetcher {
  constructor(opts?: { userAgent?: string; timeoutMs?: number; headers?: Record<string,string> })
  absorbCookies(cookies: CookieLike[]): void
  get/post(...) // jar-backed; non-URL input + body-read failures wrapped as NetworkError (Phase 1 minor #9)
}
export interface BrowserSolver {
  solve(url: string): Promise<PageData>;
  cookies(): CookieLike[];
  close?(): Promise<void>;
}
export class BrowserFetcher implements BrowserSolver {
  constructor(opts?: { userAgent?: string; timeoutMs?: number; headless?: boolean; log?: (m:string)=>void })
  solve(url): Promise<PageData>          // lazy playwright-extra+stealth; system Chrome → bundled fallback
  cookies(): CookieLike[]                 // cookies from last context
  close(): Promise<void>
}
export class ResilientFetcher implements Fetcher {
  constructor(inner: FetchFetcher, solver: BrowserSolver | null, opts?: {
    retries?: number;            // default 2 (fetch attempts after the first)
    forceBrowser?: boolean;      // solver-first (smoke/debug; env TUI_STREAM_FETCHER=browser)
    sleep?: (ms: number) => Promise<void>;  // injectable for tests; default real backoff 1s·2^n + jitter cap 15s
  })
  get(url): Promise<PageData>    // challenge → solve → absorb cookies → return solved if clear; else retry; final: ChallengeFailedError
  post(url, body, contentType?): Promise<PageData> // challenge → warm cookies via solver.solve(url) (best-effort) → retry once → return whatever the retry got
  close(): Promise<void>         // delegates solver.close?.()
}
```
Behaviour notes: solver.solve returning a still-challenged page counts as failure for GET (retry/error path), matching reference `solve()` semantics. `forceBrowser` with `solver === null` → throw `ChallengeFailedError` immediately. Backoff uses injected `sleep` in tests (instant).

- [ ] **Step 1: Write failing tests**
```ts
// cookie-jar.test.ts
test("header() filters by domain (exact + parent-domain) and excludes other origins")
test("header() honours path scoping and longest-path-first ordering")
test("addSetCookieHeaders parses name/attrs; absorb() merges browser cookies by name|domain|path")
// resilient-fetcher.test.ts (Bun.serve fixtures + fake solver; sleep injected instant)
//   server: /challenge returns CF challenge HTML first; /page returns ok only when cf_clearance cookie present; /form echoes body
test("GET challenged → solver warms cookie → retry succeeds with real content; solver called once")
test("GET challenged, solver still challenged → ChallengeFailedError after retries")
test("POST challenged → solver warms → retried POST returns body")
test("forceBrowser with null solver → ChallengeFailedError without any fetch")
test("no challenge → solver never called (fast path)")
// net.test.ts additions: invalid URL → NetworkError (not raw TypeError)
```
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement** (port CookieJar/BrowserFetcher bodies from reference http.ts/browser.ts; keep dynamic `await import("playwright-extra")` inside ensureBrowser with the reference's launch fallbacks: `PLAYWRIGHT_CHANNEL` env → channel `chrome` → bundled; stealth plugin optional-with-log). `bun add` the three deps into `packages/core`. **Step 4: PASS + typecheck** (browser code paths typecheck without launching). **Step 5: Commit** — `feat(core): resilient fetching — CookieJar, BrowserFetcher, ResilientFetcher auto-chain`

### Task 4: Live Lucifer provider

**Files:**
- Rewrite: `providers/lucifer/src/lucifer.ts`; **Delete:** `providers/lucifer/src/fixtures.ts`
- Modify: `providers/lucifer/src/index.ts` (export `createLuciferProvider`, `luciferProvider` cannot exist without a fetcher — remove singleton export; main constructs it. Tests construct their own.)
- Test: `providers/lucifer/test/lucifer.test.ts` (rewritten over `FakeFetcher` + committed fixtures)

**Interfaces:**
- Consumes: Task 1 utilities, `Fetcher`, DTOs.
- Produces:
```ts
export function createLuciferProvider(fetcher: Fetcher, opts?: { origin?: string }): Provider;
// id "lucifer-donghua", kinds {anime, movie}, capabilities all five (unchanged).
// Origin default "https://luciferdonghua.in".
```
Method behaviour (ports reference logic, adapted):
- `search(q, page)`: page 1 → `POST {origin}/wp-admin/admin-ajax.php` body `action=ts_ac_do_search&ts_ac_query=<q+>`; status<400 + JSON parses to >0 results → those DTOs. Else WP REST `GET /wp-json/wp/v2/search?search=&per_page=20&page=` → DTOs; then best-effort `GET /?s=` thumbnail enrichment by normalized (lowercase-trim) title. HTTP ≥400 from REST → throw `Error("Search failed: HTTP <status>")` (aggregator converts to error entry; service surfaces it).
- `feeds()`: static spec list in spec §5.1 order: popular-today, latest-release, top-movies, completed, recommendation (titles "Popular Today" etc.). No network.
- `feed(id, page)`: `GET {origin}/` → `parseHomeSections` → find section by mapped title; map items → DTOs: `externalId=url`, `name=title`, `poster=thumbnail`, `latestEpisodeLabel=badge`, `kind`: item.kind upper contains `MOVIE` → movie else anime. Unknown id → [].
- `details(ref)`: `GET ref` (≥400 → throw `Error("details failed: HTTP <status>")`); name = `extractSeriesTitleFromHtml(html) ?? extractTitleFromHtml(html)`; poster = first `img.wp-post-image` src absolutized, else `extractImageUrl`; `externalId = ref`; kind anime; synopsis/banner/genres/year null/undefined.
- `playables(ref)`: port reference `discover()` flow: GET ref → epMap (`window.luciferEpMap`, JSON with trailing-comma recovery, `\/` unescape, URLs verbatim) > ep-cards (`.lucifer-epcard`/`.epcard`/`.lucifer-epnum` classes, `data-label`…) > hub fallback (generic links on page → newest episode → its epMap) > generic links (>1) > `crawlNeighbourhood(fetcher, ref, {maxPages: 100, neighbourUrls: next/prev})`. Finish: dedupe+sort; include ref itself only when it parses as an episode (`episodeNumber("", ref) !== undefined`).
- `resolve(playableRef)`: GET page → `extractMediaLinks` candidates, then `extractMirrorOptions` → `{serverName: name, url}` appended; `mergeStreamCandidates` dedupe by url preserving order (media first, mirrors after).

- [ ] **Step 1: Write failing tests** with `FakeFetcher`:
```ts
class FakeFetcher { routes: Map<string, (req) => PageData>; calls: string[]; get/post by URL+method+body-contains keying }
test("search page1 uses live AJAX: genres/latest/poster(247,350)/externalId from fixture")
test("search page2 uses WP REST (no AJAX call)")
test("search falls back to REST when AJAX fails (500)")
test("feeds() returns the five spec ids in order; feed('latest-release') maps badges/kinds/posters")
test("details() from episode fixture: series title (episode suffix stripped), wp-post-image poster")
test("playables() from episode fixture: ≥50 eps, sorted, deduped, ep52 URL verbatim incl 'subtilte'")
test("playables() hub fallback: hub fixture → newest episode → full epMap list")
test("playables() ep-cards fallback: map-stripped episode fixture still yields the card episodes")
test("resolve(): dailymotion geo-player candidate first, mirror servers after, urls deduped")
```
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement** lucifer.ts per behaviour above (port parse functions from reference `lucifer-donghua.ts` into this file, reusing core utilities; site selectors stay here). **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(lucifer): live provider (search/feeds/details/playables/resolve) over fixtures-verified parsers`

### Task 5: Aggregator circuit breaker + passthroughs

**Files:**
- Modify: `packages/core/src/aggregator.ts`, `packages/core/src/index.ts` (export circuit types)
- Test: `packages/core/test/aggregator-circuit.test.ts`

**Interfaces:**
- Consumes: `Registry`, `CircuitOpenError`, `ProviderTimeoutError`.
- Produces (additions; existing `search/feeds` signatures unchanged):
```ts
export interface CircuitState { failures: number; cooldownUntil: number | null }
export interface CircuitStore { load(id: string): CircuitState | undefined; save(id: string, state: CircuitState): void }
constructor(registry, opts?: { timeoutMs?: number; circuit?: CircuitStore; circuitThreshold?: number /*3*/;
                               circuitCooldownMs?: number /*60_000*/; now?: () => number /*Date.now*/ })
search/feeds: providers with open circuit are skipped and recorded as {providerId, error: CircuitOpenError}
detailsFor(providerId: string, ref: string): Promise<TitleDTO>
playablesFor(providerId: string, ref: string): Promise<PlayableDTO[]>
feedFor(providerId: string, feedId: string, page: number): Promise<TitleDTO[]>
resolveFor(providerId: string, playableRef: string): Promise<StreamDTO[]>
// passthroughs: unknown/disabled provider or missing method → throw Error; open circuit → throw CircuitOpenError;
// timeout applies; success resets failures; failure increments (opening at threshold).
```
State source: in-memory map seeded lazily from `circuit.load(id)` on first use per provider; every change `save()`d (when store present). **Step 1: tests** (fake providers + fake clock + Map-backed store):
```ts
test("opens after 3 consecutive failures; 4th call skipped with CircuitOpenError (provider not invoked)")
test("after cooldown (fake now advances) provider is tried again")
test("success resets the failure count (fail,fail,ok,fail,fail → still closed)")
test("detailsFor passthrough returns DTO and applies timeout (slow provider → ProviderTimeoutError)")
test("detailsFor unknown provider throws; open circuit throws CircuitOpenError")
```
**Step 2 RED → Step 3 implement → Step 4 PASS → Step 5 Commit** — `feat(core): aggregator circuit breaker + single-provider passthroughs`

### Task 6: FeedService + DetailsService (TTL/SWR)

**Files:**
- Create: `apps/tui/src/services/feed.ts`, `apps/tui/src/services/details.ts`
- Test: `apps/tui/test/feed-service.test.ts`, `apps/tui/test/details-service.test.ts` (temp-dir DBs, counting fake providers through real Aggregator+Registry, injected `now`)

**Interfaces:**
- Consumes: Tasks 2/3/5 (`Aggregator`, repos).
- Produces:
```ts
export const FEED_TTL_MS = 30 * 60_000;
export const DETAILS_TTL_MS = 60 * 60_000;
export class FeedService {
  constructor(deps: { aggregator: Aggregator; titles: TitleRepo; feedCache: FeedCacheRepo; providerId: string; now?: () => number })
  listFeeds(): Promise<{ specs: FeedSpec[]; errors: AggregatorError[] }>   // aggregator.feeds(); specs flattened (single provider in v1)
  getItems(feedId: string, page?: number): Promise<{ items: TitleRow[]; stale: boolean }>
    // cache fresh → rows from DB via findByProviderRef over cached DTO externalIds (payload = TitleDTO[] JSON)
    // stale/missing → start deduped background refresh; missing cache → await refresh first, then read
  lastError(): Error | null
}
export interface DetailsView { title: TitleRow; playables: PlayableRow[]; stale: boolean }
export class DetailsService {
  constructor(deps: { aggregator: Aggregator; titles: TitleRepo; refs: ProviderRefRepo; playables: PlayableRepo; now?: () => number })
  getDetails(titleId: number): Promise<DetailsView>
    // DB-first; stale when details_fetched_at missing/older than TTL OR playables empty OR latest playable fetched_at older than TTL;
    // stale → kick deduped background refresh (errors swallowed into lastError, cached data still returned)
  refresh(titleId: number): Promise<void>   // deduped in-flight; picks manual ref first else first ref; detailsFor→upsert+stamp; playablesFor→replace+stamp
  lastError(): Error | null
}
```
ISO stamping: `new Date(now()).toISOString()`; staleness by comparing parsed times.

- [ ] **Step 1: Write failing tests**
```ts
// details-service
test("fresh cache (stamped now) → zero provider calls, stale=false")
test("empty playables → getDetails returns stale=true and refresh populates DB (provider called once, deduped on repeat)")
test("expired stamps (>1h via injected now) → background refresh updates title+playables")
test("refresh failure (provider throws) → cached view still returned, lastError set, no throw")
test("manual provider_ref wins over automatic when both exist")
// feed-service
test("missing cache → awaits refresh, upserts titles, returns rows; second call within TTL → no provider call")
test("stale cache → returns cached rows immediately with stale=true and refreshes in background")
```
- [ ] **Step 2 RED → Step 3 implement → Step 4 PASS → Step 5 Commit** — `feat(tui): FeedService + DetailsService (30m/1h TTL stale-while-revalidate)`

### Task 7: UI wiring — Search→Details, DetailsScreen, main composition

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (SearchScreen cursor/Enter, DetailsScreen replaces placeholder, Home hint reword), `src/ui/App.tsx` (AppServices+details, open dispatch, footer hints), `src/main.tsx` (ResilientFetcher, live provider, circuit store wiring, env force-browser)
- Test: `apps/tui/test/details-render.test.tsx`, extend `app-render.test.tsx` (search→details flow)

**Interfaces:**
- Consumes: Tasks 3–6.
- Produces:
```ts
// AppServices gains: details: DetailsService
export function SearchScreen(props: { service: SearchService; focused: boolean; onOpen: (titleId: number) => void })
// ↑↓ cursor over results; Enter (return) → onOpen(selected.id) when results present; cursor resets on query change.
export function DetailsScreen(props: { service: DetailsService; titleId: number })
// mount: view = await getDetails; if stale → await refresh().catch→{} then re-read; render name + meta
// (kind · N episodes · genres) + episode rows (label, ○) with cursor; Enter → toast line
// "Playback arrives in Phase 3 (mpv)"; d → toast "Downloads arrive in Phase 6"; refresh error → warning line, list intact.
// main.tsx: const fetcher = new ResilientFetcher(new FetchFetcher(), new BrowserFetcher(...), { forceBrowser: process.env.TUI_STREAM_FETCHER === "browser" });
// circuit store callbacks over ProviderStateRepo (cooldownUntil ISO ↔ epoch ms conversion at the wiring layer).
```
- [ ] **Step 1: Write failing tests**
```tsx
test("DetailsScreen lists seeded episodes with title header")       // temp DB seeded via repos; testRender 80x24
test("search flow: typing query then Enter opens details with episode rows")
  // real SearchService + Aggregator + createLuciferProvider(FakeFetcher over fixtures) + temp DB;
  // mockInput.typeText("great ruler"), wait ~450ms (debounce), pressEnter, poll renderOnce ≤2s until frame contains "52" episode label
test("episode Enter shows Phase 3 toast (no crash)")                // in DetailsScreen test after focus
```
- [ ] **Step 2 RED → Step 3 implement → Step 4 PASS + typecheck → Step 5 Commit** — `feat(tui): Search→Details flow, live wiring (resilient fetcher, circuit breaker)`

### Task 8: Phase gate — live smoke + README

**Files:**
- Modify: `README.md` (Phase 2 status, smoke steps, env knobs)

**Interfaces:** Consumes Tasks 1–7. Produces phase-done state.

- [ ] **Step 1: Full gate** — `bun install && bun test && bun run typecheck` → all green (record counts).
- [ ] **Step 2: Live smoke (manual, PTY or Ghostty)**:
  - `bun run dev` (real network): `/` → type `great ruler` → Enter → Details lists the full episode list (50+ eps);
  - quit, relaunch → Details for the same title shows episodes from DB immediately;
  - `TUI_STREAM_FETCHER=browser bun run dev` → search once (first challenged load may take ~30s; fetch path afterwards);
  - DB spot-check: `title`/`playable` rows present, `details_fetched_at` stamped.
- [ ] **Step 3: Commit** — `docs: README Phase 2 status + live smoke checklist`

## Self-review notes (author check, 2026-12-06)

- **Spec coverage:** §3.3 DB-first data flow → Tasks 6–7; §3.4 timeouts/circuit/TTL → Tasks 3/5/6; §4 tables incl. v2 freshness → Task 2 (migration v2 per user decision); §5 contract + §5.1 Lucifer mapping → Task 4; §7.4 challenge chain → Task 3. Phase 2 exit demo (search→52 eps from DB, offline re-entry) → Tasks 7–8. Home shelves (P4), playback (P3), images (P5), downloads (P6) correctly absent.
- **Deferred-minor burn-down from Phase 1 review:** #7 hints (Task 7 reword/wiring), #9 FetchFetcher NetworkError wrap (Task 3), #11 dead fetcher wiring (Task 7 main), #12 feed order (Task 4 spec order). Others (#6 settings cycling, #8 40-col header, #10 plan text, #13 test hygiene) remain deferred, noted in README/ledger.
- **Type consistency:** `createLuciferProvider(fetcher, opts?)` (T4) consumed identically in T7 main + tests; `Aggregator` passthrough names (`detailsFor/playablesFor/feedFor/resolveFor`) used verbatim in T6; repo method names (`findByProviderRef`, `latestFetchedAt`, `setDetailsFetchedAt`) used verbatim in T6; `DetailsView` shape consumed by T7 screen props.
- **Review Focus → tests:** #1 Task 3 POST warm + Task 4 AJAX-fail fallback; #2 Task 4 map-stripped variant; #3 Task 6 refresh-failure test; #4 Task 5 fake-clock circuit test; #5 Task 3 CookieJar domain/path tests.
