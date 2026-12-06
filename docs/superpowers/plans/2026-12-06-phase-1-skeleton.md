# Phase 1 (Skeleton) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A navigable OpenTUI app shell in a fresh Bun/TypeScript monorepo — tabs, help overlay, persisted settings, full SQLite schema, provider/aggregator/fetcher contracts proven against fixture stubs, zero network required.

**Architecture:** Four Bun workspaces (`apps/tui`, `packages/core`, `packages/storage`, `providers/lucifer`) with spec §3.2 dependency rules: UI → services → aggregator/storage; only `apps/tui/src/main.tsx` imports the Lucifer provider. Packages export `./src/index.ts` directly (reference repo's pattern), so nothing needs a build step. Screens are pure-ish React components over services; navigation and key handling are pure functions (`ui/state.ts`, `ui/keys.ts`) unit-tested without a renderer.

**Tech Stack:** Bun 1.4.5, TypeScript (strict), `@opentui/core` + `@opentui/react` + `react` (16/17 in `apps/tui` only), `bun:sqlite`, `bun:test`.

**Spec:** `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (read §3, §4, §5, §8 Phase 1 row before starting)

## Global Constraints

- TypeScript `strict: true` everywhere; every package typechecks independently (`bun run typecheck` at root runs all four).
- No network in any test: fake `Fetcher`s, fake providers, and `Bun.serve` on loopback only.
- DB: `bun:sqlite`, WAL mode, `schema_version` row in `settings`, migrations idempotent and re-runnable on an existing file without data loss. Default path `~/.local/share/tui-stream/app.db`, overridable by env `TUI_STREAM_DB` (tests and dev MUST use it or temp paths, never the default).
- UI reads from services/storage only — no screen imports a provider package or a fetcher directly. The single exception is the composition root `apps/tui/src/main.tsx`.
- Lucifer stub in this phase makes **no network calls**; it returns in-code fixture DTOs.
- Search debounce 300ms; aggregator per-provider timeout default 5000ms (both become Settings/feedback later; constants in code for Phase 1).
- Dependencies: `packages/core` and `packages/storage` have **zero runtime dependencies** in Phase 1. `providers/lucifer` depends only on `@tui-stream/core`. `apps/tui` depends on the three internal packages + `@opentui/core`, `@opentui/react`, `react`.
- Playwright/Chromium (BrowserFetcher) is Phase 2 — not in this plan.

## Review Focus

1. **Re-opening an existing DB** (normal relaunch, or a DB from a newer version): schema must not be wiped or crash; downgrade/unknown-version must fail with a clear message, not silent corruption. → pinned in Task 3 tests.
2. **Garbage settings values** (hand-edited DB, `watchedAtPct` = `"abc"` or `140`): app must clamp/fall back to defaults (90) and still start. → pinned in Task 3.
3. **Empty/whitespace search query**: must not call any provider; results clear. → pinned in Task 7 service test.
4. **A provider that throws or never resolves**: aggregator returns partial results plus a typed error entry; other providers' results still shown. → pinned in Task 4.
5. **Very small terminal** (e.g. 40×10): shell renders header/footer/help without crashing or throwing in layout. → pinned in Task 7 render test.

## File Structure

```
package.json                      root: workspaces ["apps/*","packages/*","providers/*"], scripts test/typecheck, devDeps typescript
tsconfig.base.json                strict base (moduleResolution bundler, jsx react-jsx — mirror reference repo's working settings)
apps/tui/
  package.json                    @tui-stream/tui; deps: internal pkgs + @opentui/core, @opentui/react, react; devDep @types/react
  tsconfig.json                   extends base, includes src+test
  src/main.tsx                    composition root: open DB, build fetcher/registry/aggregator/services, createCliRenderer + createRoot
  src/ui/state.ts                 Screen union, back-stack reducer (pure)
  src/ui/keys.ts                  keyToAction(event) pure mapper
  src/ui/App.tsx                  shell: header tabs, footer hints, screen switch, help overlay, keyboard subscription
  src/ui/screens.tsx              HomeScreen, SearchScreen, QueueScreen, SettingsScreen (Phase 1 versions)
  src/services/search.ts          SearchService: debounce-able search→upsert→DB titles
  test/keys.test.ts, test/state.test.ts, test/app-render.test.tsx, test/search-service.test.ts
packages/core/
  package.json                    @tui-stream/core, exports ./src/index.ts, no deps
  tsconfig.json
  src/domain.ts                   MediaKind, TitleDTO, PlayableDTO, StreamDTO, FeedSpec, ProviderRefDTO, normalizeTitleKey
  src/errors.ts                   ProviderTimeoutError, CircuitOpenError, ChallengeFailedError, NetworkError, MpvMissingError, YtDlpMissingError
  src/net.ts                      Fetcher interface, PageData, FetchFetcher (Bun fetch + cookie jar + timeout)
  src/provider.ts                 Capability, Provider interface
  src/registry.ts                 Registry: register/list (priority order, enabled filter)
  src/aggregator.ts               Aggregator: capability-filtered fan-out, 5s timeout, partial results
  src/index.ts                    barrel
  test/domain.test.ts, test/registry.test.ts, test/aggregator.test.ts, test/fetch-fetcher.test.ts
packages/storage/
  package.json                    @tui-stream/storage, exports ./src/index.ts, no deps
  tsconfig.json
  src/db.ts                       openDb(path): Database (WAL, dirs created), runMigrations, SCHEMA_VERSION=1, all v1 tables
  src/settings.ts                 SettingsRepo: get/set typed keys with clamping/validation
  src/titles.ts                   TitleRepo (upsert/get/list), ProviderRefRepo (upsert/listForTitle), PlayableRepo (replaceForTitle/listForTitle)
  src/index.ts                    barrel: openDb, runMigrations, SCHEMA_VERSION, repos
  test/db.test.ts, test/settings.test.ts, test/titles.test.ts
providers/lucifer/
  package.json                    @tui-stream/provider-lucifer; dep @tui-stream/core workspace:*
  tsconfig.json
  src/index.ts                    exports luciferProvider + fixture constants
  src/fixtures.ts                 fixture DTOs (2 titles, 5 feed specs/items, details, eps 1..3, stream candidates)
  src/lucifer.ts                  LuciferProvider implementing Provider over fixtures (fetcher accepted, unused until Phase 2)
  test/lucifer.test.ts            capability set + shape assertions per method
```

---

### Task 1: Monorepo scaffold

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `apps/tui/package.json`, `apps/tui/tsconfig.json`, `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/storage/package.json`, `packages/storage/tsconfig.json`, `providers/lucifer/package.json`, `providers/lucifer/tsconfig.json`
- Create: `src/index.ts` placeholder (`export {};`) in each package (`apps/tui/src/` gets none yet — created in Task 7; give it `tsconfig` including `src` only when files exist, or an empty `src/.gitkeep`-style placeholder file excluded from typecheck. Prefer: create `apps/tui/src/index.ts` with `export {};` in this task, replaced by `main.tsx` wiring in Task 7.)
- Modify: `.gitignore` (already present from spec commit — verify it covers `node_modules/`)

**Interfaces:**
- Consumes: nothing.
- Produces: root scripts `bun test` and `bun run typecheck` (typechecks the four packages in sequence); workspace names `@tui-stream/tui`, `@tui-stream/core`, `@tui-stream/storage`, `@tui-stream/provider-lucifer` with `exports: { ".": "./src/index.ts" }` (tui has no exports field).

- [ ] **Step 1: Write root + package manifests**

Root `package.json`: `private: true`, `workspaces: ["apps/*", "packages/*", "providers/*"]`, scripts:
```json
"scripts": {
  "test": "bun test",
  "typecheck": "tsc --noEmit -p packages/core/tsconfig.json && tsc --noEmit -p packages/storage/tsconfig.json && tsc --noEmit -p providers/lucifer/tsconfig.json && tsc --noEmit -p apps/tui/tsconfig.json"
}
```
Root devDependencies: `typescript`. Each internal package: `name` as above, `version: "0.1.0"`, `"type": "module"`, core/storage/lucifer get `"exports": { ".": "./src/index.ts" }` and lucifer `"dependencies": { "@tui-stream/core": "workspace:*" }`; tui gets dependencies on all three internal packages (wire now, import later) plus, via `bun add` in Step 3, `@opentui/core @opentui/react react` and devDependency `@types/react`.

`tsconfig.base.json`: `strict: true`, `module: "ESNext"`, `moduleResolution: "bundler"`, `target: "ESNext"`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `jsx: "react-jsx"`. (If `.tsx` compilation objects to JSX intrinsics, adjust to whatever makes the reference repo's `great-ruler-s1/apps/cli/tui/*.tsx` compile — that setup is proven; record any deviation in the commit message.) Per-package `tsconfig.json` extends base, `"include": ["src", "test"]` (omit `test` where no test dir exists yet in apps/tui — add when Task 7 lands; keep `include: ["src", "test"]` only where the dir exists, since tsc errors on missing include paths... actually `tsc` ignores nonexistent include dirs? It does not error. Keep uniform `["src", "test"]`.)

- [ ] **Step 2: Placeholder barrels**

Create `export {};` at `packages/core/src/index.ts`, `packages/storage/src/index.ts`, `providers/lucifer/src/index.ts`, `apps/tui/src/index.ts`.

- [ ] **Step 3: Install and verify**

Run: `bun install && bun run typecheck`
Expected: install succeeds (creates `bun.lock`), typecheck exits 0 for all four packages.

- [ ] **Step 4: Commit**

```bash
git add package.json tsconfig.base.json apps/tui packages/core packages/storage providers/lucifer bun.lock .gitignore
git commit -m "chore: scaffold monorepo (4 Bun workspaces, strict TS)"
```

### Task 2: Core domain, errors, provider contract, registry

**Files:**
- Create: `packages/core/src/domain.ts`, `packages/core/src/errors.ts`, `packages/core/src/provider.ts`, `packages/core/src/registry.ts`
- Modify: `packages/core/src/index.ts` (barrel re-exports)
- Test: `packages/core/test/domain.test.ts`, `packages/core/test/registry.test.ts`

**Interfaces:**
- Consumes: Task 1 scaffold.
- Produces (exact signatures later tasks rely on):
```ts
// domain.ts
export type MediaKind = "anime" | "movie" | "show" | "other";
export interface TitleDTO { kind: MediaKind; name: string; aliases?: string[]; year?: number;
  synopsis?: string | null; poster?: string | null; banner?: string | null; genres?: string[]; status?: string | null;
  latestEpisodeLabel?: string | null; externalId: string; }
export interface PlayableDTO { externalRef: string; label: string; number?: number; name?: string | null; }
export interface StreamDTO { url: string; provider?: string; serverName?: string | null; headers?: Record<string,string>; }
export interface FeedSpec { id: string; title: string; }
export function normalizeTitleKey(name: string): string; // lowercase, strip diacritics-ish/punct, collapse spaces, trim — for §5.2 matching
// provider.ts
export type Capability = "SEARCH" | "FEEDS" | "DETAILS" | "PLAYABLES" | "RESOLVE";
export interface Provider { readonly id: string; readonly name: string; readonly kinds: ReadonlySet<MediaKind>;
  readonly capabilities: ReadonlySet<Capability>;
  search?(q: string, page: number): Promise<TitleDTO[]>;
  feeds?(): Promise<FeedSpec[]>;
  feed?(feedId: string, page: number): Promise<TitleDTO[]>;
  details?(ref: string): Promise<TitleDTO>;
  playables?(ref: string): Promise<PlayableDTO[]>;
  resolve?(playableRef: string): Promise<StreamDTO[]>; }
// errors.ts — each `export class XError extends Error { override readonly name = "XError" }`
export class ProviderTimeoutError extends Error {}
export class CircuitOpenError extends Error {}
export class ChallengeFailedError extends Error {}
export class NetworkError extends Error {}
export class MpvMissingError extends Error {}
export class YtDlpMissingError extends Error {}
// registry.ts
export interface ProviderRegistration { provider: Provider; priority: number; enabled: boolean; }
export class Registry {
  constructor(registrations: ProviderRegistration[]);
  list(capability?: Capability): Provider[]; // enabled only, optional capability filter, priority ascending
  get(id: string): ProviderRegistration | undefined;
}
```

- [ ] **Step 1: Write failing tests**

```ts
// domain.test.ts
import { expect, test } from "bun:test";
import { normalizeTitleKey } from "../src/domain";

test("normalizeTitleKey lowercases, strips punctuation and collapses whitespace", () => {
  expect(normalizeTitleKey("  The Great Ruler [Da Zhuzai] ")).toBe("the great ruler da zhuzai");
  expect(normalizeTitleKey("Martial Universe:  Season 7!")).toBe("martial universe season 7");
  expect(normalizeTitleKey("")).toBe("");
});
```
```ts
// registry.test.ts — fake providers with ids "b"(prio 20), "a"(prio 10, enabled), "c"(prio 5, disabled), "d"(prio 1, no SEARCH)
test("list(SEARCH) returns enabled SEARCH-capable providers in priority order", () => {
  expect(new Registry([...]).list("SEARCH").map(p => p.id)).toEqual(["a", "b"]);
});
test("list() without capability returns all enabled by priority", () => { /* ["d","a","b"] */ });
```

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test packages/core/test`
Expected: FAIL — cannot find module `../src/domain`.

- [ ] **Step 3: Implement domain.ts, errors.ts, provider.ts, registry.ts, barrel**

`normalizeTitleKey`: `name.toLowerCase()`, replace `[^\p{L}\p{N}]+` (unicode flag) with single space, collapse, trim. Error classes: plain subclasses with `name` set (subclass name via `this.constructor.name` is unreliable after minify — set explicitly or accept default; tests don't assert names yet). Registry stores registrations, sorts copy by priority on `list`.

- [ ] **Step 4: Run tests + typecheck**

Run: `bun test packages/core/test && bun run typecheck`
Expected: PASS, exit 0.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): domain DTOs, provider contract, errors, registry"
```

### Task 3: Storage — DB, migrations, settings & title repositories

**Files:**
- Create: `packages/storage/src/db.ts`, `packages/storage/src/settings.ts`, `packages/storage/src/titles.ts`
- Modify: `packages/storage/src/index.ts` (barrel)
- Test: `packages/storage/test/db.test.ts`, `packages/storage/test/settings.test.ts`, `packages/storage/test/titles.test.ts`

**Interfaces:**
- Consumes: core DTO types.
- Produces:
```ts
// db.ts
export const SCHEMA_VERSION = 1;
export function openDb(path: string): Database; // mkdirSync(dirname, recursive), new Database(path), PRAGMA journal_mode=WAL
export function runMigrations(db: Database): void; // idempotent; sets settings.schema_version; throws Error(`unsupported schema version ${v}`) if existing > SCHEMA_VERSION
export const DEFAULT_DB_PATH: string; // ~/.local/share/tui-stream/app.db (homedir-based; env TUI_STREAM_DB override applied by caller in main, not here)
// settings.ts
export interface Settings { autoplayNext: boolean; watchedAtPct: number; posterSize: "small"|"medium"|"large";
  imageMode: "auto"|"kitty"|"sixel"|"iterm2"|"blocks"|"off"; downloadDir: string; cacheLimitMb: number; showBanner: boolean; }
export const DEFAULT_SETTINGS: Settings; // autoplayNext true, watchedAtPct 90, posterSize "medium", imageMode "auto", downloadDir "~/Videos/anime" (homedir-joined), cacheLimitMb 500, showBanner true
export class SettingsRepo {
  constructor(db: Database);
  get(): Settings;          // merge stored JSON over defaults, clamp watchedAtPct to 1..100 (fallback 90), validate enums (fallback default)
  set(patch: Partial<Settings>): Settings; // persist merged, return it
}
// titles.ts — rows use camelCase in TS, snake_case columns
export interface TitleRow { id: number; kind: string; name: string; aliases: string[]; year: number|null;
  synopsis: string|null; poster: string|null; banner: string|null; genres: string[]; status: string|null; createdAt: string; updatedAt: string; }
export class TitleRepo {
  constructor(db: Database);
  upsertByProviderRef(providerId: string, dto: TitleDTO): TitleRow; // find via provider_ref(external_id+provider) else insert; update fields; store ref
  get(id: number): TitleRow | null;
  list(): TitleRow[];
  findByNameKey(key: string): TitleRow | null; // matches normalizeTitleKey(name) — computed in SQL? No: store match_key column? Simpler: SELECT all and filter in JS (v1 scale). Document in code comment.
}
export class ProviderRefRepo {
  constructor(db: Database);
  upsert(titleId: number, provider: string, externalId: string, confidence?: number, manual?: boolean): void;
  listForTitle(titleId: number): { provider: string; externalId: string; confidence: number; manual: boolean }[];
}
export class PlayableRepo {
  constructor(db: Database);
  replaceForTitle(titleId: number, provider: string, items: PlayableDTO[]): void; // DELETE existing (title,provider) then insert in one transaction
  listForTitle(titleId: number): { id: number; externalRef: string; label: string; number: number|null; name: string|null }[]; // ORDER BY number IS NULL, number, id
}
```
Migration v1 creates **all spec §4 tables**: `title` (incl. `match_key TEXT` maintained from `normalizeTitleKey(name)` on upsert — avoids JS scan), `provider_ref` (UNIQUE(provider, external_id)), `playable`, `feed_cache`, `provider_state`, `shelf_layout`, `progress`, `watched`, `watchlist`, `downloads`, `settings(key PK, value)`. Column types per spec §4; timestamps ISO text via `datetime('now')` defaults. Repos for tables beyond settings/titles land in the phase that first consumes them (feed_cache/provider_state P2, progress/watched P3, shelf_layout P4, downloads P6) — tables exist from v1 so migrations never churn.

- [ ] **Step 1: Write failing tests**

```ts
// db.test.ts (temp dir via fs.mkdtempSync(os.tmpdir()))
test("openDb creates nested dirs and WAL mode; runMigrations creates all tables")
  // open at <tmp>/a/b/app.db; expect PRAGMA journal_mode == "wal"; sqlite_master contains all 11 tables; settings.schema_version == "1"
test("runMigrations is idempotent on an existing DB (data preserved)")
  // insert a settings row, close, reopen, runMigrations again, row still there
test("runMigrations throws on a newer schema_version")
  // set schema_version=99 in a fresh migrated DB, expect runMigrations to throw /unsupported schema version/
```
```ts
// settings.test.ts
test("get() returns defaults on empty DB")
test("set() persists across a reopened DB")
test("garbage watchedAtPct clamps to fallback")
  // UPDATE settings SET value='{"watchedAtPct":"abc"}' directly; repo.get().watchedAtPct === 90
  // and '{"watchedAtPct":140}' -> 100
```
```ts
// titles.test.ts
test("upsertByProviderRef inserts then updates same title (stable id, ref reused)")
test("replaceForTitle replaces atomically and listForTitle sorts by number")
```

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test packages/storage/test`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement db.ts, settings.ts, titles.ts, barrel**

`bun:sqlite` specifics: `new Database(path)`; `db.exec("PRAGMA journal_mode = WAL;")`; prepared statements via `db.query(sql)`. Aliases/genres stored as JSON text. `TitleRepo.upsertByProviderRef` runs in a transaction (`db.transaction(fn)()`). `normalizeTitleKey` imported from `@tui-stream/core` — storage depends on core for the type + function only; add `"@tui-stream/core": "workspace:*"` to storage's dependencies (adjust Task 1 manifest accordingly — core has no deps, no cycle: core must NOT import storage).

- [ ] **Step 4: Run tests + typecheck**

Run: `bun test packages/storage/test && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/storage
git commit -m "feat(storage): bun:sqlite DB, v1 migrations (all tables), settings/title repos"
```

### Task 4: Aggregator (timeout + partial results) and FetchFetcher

**Files:**
- Create: `packages/core/src/aggregator.ts`, `packages/core/src/net.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/aggregator.test.ts`, `packages/core/test/fetch-fetcher.test.ts`

**Interfaces:**
- Consumes: `Registry`, `Provider`, errors (Task 2).
- Produces:
```ts
// net.ts
export interface PageData { status: number; finalUrl: string; html: string; headers: Record<string, string>; }
export interface Fetcher { get(url: string): Promise<PageData>; post?(url: string, body: string, contentType?: string): Promise<PageData>; }
export class FetchFetcher implements Fetcher {
  constructor(opts?: { userAgent?: string; timeoutMs?: number; headers?: Record<string,string> });
  get(url: string): Promise<PageData>; post(url: string, body: string, contentType?: string): Promise<PageData>;
}
// behaviour: browser UA default, per-request AbortSignal timeout (default 30000) -> NetworkError on abort/fetch throw;
// cookie jar: parse set-cookie from responses, send Cookie header on later requests to same origin; headers lowercased keys; finalUrl = response.url
// aggregator.ts
export interface AggregatorError { providerId: string; error: Error; }
export interface SearchOutcome { titles: { providerId: string; dto: TitleDTO }[]; errors: AggregatorError[]; }
export class Aggregator {
  constructor(registry: Registry, opts?: { timeoutMs?: number }); // default 5000
  search(query: string, page: number): Promise<SearchOutcome>;    // SEARCH-capable only; Promise.allSettled-ish with per-provider timeout race -> ProviderTimeoutError
  feeds(): Promise<{ specs: { providerId: string; spec: FeedSpec }[]; errors: AggregatorError[] }>;
}
```
Timeout race: `Promise.race` against a timer rejecting `ProviderTimeoutError`; underlying provider promise kept handled (attach catch) to avoid unhandled rejections.

- [ ] **Step 1: Write failing tests**

```ts
// aggregator.test.ts — fake providers:
//   fast: SEARCH-capable, returns [dtoFast]
//   slow: SEARCH-capable, resolves after 60ms (aggregator timeoutMs: 20)
//   broken: SEARCH-capable, throws Error("boom")
//   nosearch: no search method
test("search returns partial results, typed timeout for slow, error for broken, skips incapable")
  // outcome.titles providerIds == ["fast"]; errors has slow->ProviderTimeoutError, broken->Error("boom"); nosearch never called
test("feeds aggregates specs across FEEDS-capable providers")
```
```ts
// fetch-fetcher.test.ts — Bun.serve({port: 0}) fixture server:
test("get returns status/finalUrl/html/headers; follows a redirect for finalUrl")
test("cookies set by one response are sent on the next request")
test("post sends form body and returns body")
test("timeout aborts a hanging server -> NetworkError")
```

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test packages/core/test/aggregator.test.ts packages/core/test/fetch-fetcher.test.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement net.ts and aggregator.ts; update barrel**

Cookie jar: `Map<origin, string>` of `name=value` pairs parsed from `response.headers.getSetCookie()` (fallback single `set-cookie` header split). Store jar on the instance; constructor opts allow seeding (Phase 2 browser fallback will share it — keep jar internal but expose `cookieHeaderFor(origin)` only if trivial; skip if it complicates — YAGNI, internal only).

- [ ] **Step 4: Run tests + typecheck**

Run: `bun test packages/core && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): FetchFetcher (UA, cookie jar, timeout) and aggregator fan-out"
```

### Task 5: Lucifer provider stub (fixtures, no network)

**Files:**
- Create: `providers/lucifer/src/fixtures.ts`, `providers/lucifer/src/lucifer.ts`
- Modify: `providers/lucifer/src/index.ts` (`export { luciferProvider } from "./lucifer"; export * from "./fixtures";` — fixtures exported for tests/services reuse)
- Test: `providers/lucifer/test/lucifer.test.ts`

**Interfaces:**
- Consumes: core `Provider`, DTOs, `Fetcher` type.
- Produces:
```ts
export const luciferProvider: Provider; // id "lucifer-donghua", name "Lucifer Donghua",
                                        // kinds {anime, movie}, capabilities {SEARCH, FEEDS, DETAILS, PLAYABLES, RESOLVE}
export function createLuciferProvider(fetcher?: Fetcher): Provider; // fetcher accepted now, used from Phase 2
// fixtures.ts:
export const FIXTURE_TITLES: TitleDTO[];        // 2: "The Great Ruler [Da Zhuzai]" (externalId = anime slug URL from spec README sample), "Martial Universe Season 7"; poster URLs = null (Phase 5), genres present on one
export const FIXTURE_FEEDS: FeedSpec[];         // popular-today, latest-release, top-movies, completed, recommendation (titles exactly as spec §5.1)
export const FIXTURE_FEED_ITEMS: Record<string, TitleDTO[]>; // latest-release: the 2 titles; others: []
export const FIXTURE_PLAYABLES: Record<string, PlayableDTO[]>; // keyed by title externalId: eps "1".."3" with verbatim fixture URLs (include one *-subtilte URL to pin verbatim handling)
export const FIXTURE_STREAMS: StreamDTO[];      // [{provider:"dailymotion", url:"https://www.dailymotion.com/video/fixture1"}, {serverName:"ADS FREE", url:"https://luciferdonghua.in/v/2/"}]
```
Method behaviour: `search(q, page)` → page 1 returns all `FIXTURE_TITLES` whose name includes q (case-insensitive; empty q → []), page >1 → []. `feeds()` → `FIXTURE_FEEDS`. `feed(id)` → items or []. `details(ref)` → matching title; unknown ref → throw `Error("unknown fixture ref")`. `playables(ref)` → fixture list or []. `resolve()` → `FIXTURE_STREAMS`.

- [ ] **Step 1: Write failing tests**

```ts
import { test, expect } from "bun:test";
import { luciferProvider } from "../src/index";

test("declares all five capabilities and lucifer identity")
  // id "lucifer-donghua", capabilities superset {SEARCH,FEEDS,DETAILS,PLAYABLES,RESOLVE}
test("search matches by substring, empty page 2")
  // search("great ruler",1) -> 1 title named /Great Ruler/; .search("great ruler",2) -> []
test("feeds/feed return the five spec shelves")
test("playables(ref) returns sorted fixture episodes with verbatim URLs")
test("resolve returns ordered candidates: media first, mirror second")
```

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test providers/lucifer/test`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement fixtures.ts and lucifer.ts**

No imports beyond `@tui-stream/core`. `luciferProvider = createLuciferProvider()`.

- [ ] **Step 4: Run tests + typecheck**

Run: `bun test providers/lucifer && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add providers/lucifer
git commit -m "feat(lucifer): fixture stub provider (no network until Phase 2)"
```

### Task 6: App state machine + keymap (pure UI logic)

**Files:**
- Create: `apps/tui/src/ui/state.ts`, `apps/tui/src/ui/keys.ts`
- Test: `apps/tui/test/state.test.ts`, `apps/tui/test/keys.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
```ts
// state.ts
export type Screen = { name: "home" } | { name: "search" } | { name: "queue" } | { name: "settings" }
  | { name: "details"; titleId: number };
export type TabName = "home" | "search" | "queue" | "settings";
export interface UiState { screen: Screen; backStack: Screen[]; helpOpen: boolean; }
export const initialUiState: UiState; // { screen: {name:"home"}, backStack: [], helpOpen: false }
export type UiAction = { type: "tab"; tab: TabName } | { type: "open"; screen: Screen }
  | { type: "back" } | { type: "toggleHelp" } | { type: "closeHelp" };
export function uiReducer(state: UiState, action: UiAction): UiState;
// tab: set screen to tab root, clear backStack, helpOpen false. open: push current, set new. back: pop or no-op at root. toggleHelp/closeHelp flip/set false.
// keys.ts — input is the minimal shape from @opentui/react useKeyboard events; define structurally to stay renderer-agnostic
export interface KeyEventLike { name: string; sequence?: string; ctrl?: boolean; shift?: boolean; }
export type KeyAction = { type: "tab"; tab: TabName } | { type: "back" } | { type: "toggleHelp" }
  | { type: "quit" } | { type: "searchFocus" } | { type: "none" };
export function keyToAction(key: KeyEventLike, opts: { searchFocused: boolean }): KeyAction;
// mapping (when !searchFocused): "1".."4" -> tabs home/search/queue/settings; "/" -> searchFocus; "?" -> toggleHelp; "q" -> quit; "escape" -> back (or closeHelp handled by caller when helpOpen); "h","j","k","l"+arrows -> none here (screens consume raw keys themselves in later phases; Phase 1 shell only needs the above)
// when searchFocused: "escape" -> back; everything else -> none (typing)
```

- [ ] **Step 1: Write failing tests**

```ts
// state.test.ts
test("tab switches root and clears back stack")
test("open pushes, back pops to previous, back at root is a no-op")
test("toggleHelp flips helpOpen without touching navigation")
// keys.test.ts — table-driven:
// keys.test.ts — table-driven loop over cases (name, focused) -> expected:
for (const [key, focused, expected] of [ /* the 8 rows above */ ] as const) {
  test(`${key.name} focused=${focused} -> ${expected.type}`, () => {
    expect(keyToAction(key, { searchFocused: focused })).toEqual(expected);
  });
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test apps/tui/test`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement state.ts and keys.ts**

Pure functions only; no React, no renderer imports.

- [ ] **Step 4: Run tests + typecheck**

Run: `bun test apps/tui/test && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui apps/tui/test
git commit -m "feat(tui): pure navigation state machine and keymap"
```

### Task 7: Services + screens + composition root (the shell)

**Files:**
- Create: `apps/tui/src/services/search.ts`, `apps/tui/src/ui/App.tsx`, `apps/tui/src/ui/screens.tsx`, `apps/tui/src/main.tsx`
- Modify: `apps/tui/src/index.ts` (delete placeholder — replaced by `main.tsx`), root `package.json` (add `"dev": "bun run apps/tui/src/main.tsx"`)
- Test: `apps/tui/test/search-service.test.ts`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: Tasks 2–6.
- Produces:
```ts
// services/search.ts
export class SearchService {
  constructor(deps: { aggregator: Aggregator; titles: TitleRepo; providerId: string });
  /** Empty/whitespace query: returns [] without calling the aggregator. Otherwise
      aggregator.search -> upsert each title -> return TitleRows read back from DB. */
  search(query: string, page?: number): Promise<TitleRow[]>;
  /** aggregator errors from the last call (for a footer warning) */
  lastErrors(): AggregatorError[];
}
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): (...a: A) => void; // trailing-edge, used by Search screen (300ms)
// ui/App.tsx
export interface AppServices { search: SearchService; settings: SettingsRepo; queueCount: number; }
export function App(props: { services: AppServices; onQuit: () => void }): React.ReactNode;
// header: "ANIME-TUI" + tabs Home/Search/Queue(n)/Settings with active highlighted + "● lucifer" marker (static "●" this phase; health wired Phase 2)
// footer: per-screen hint line; help overlay when state.helpOpen listing all keys; useKeyboard -> keyToAction -> dispatch / onQuit; "/" focuses search (sets screen search + focus flag passed to SearchScreen)
// ui/screens.tsx
export function HomeScreen(): /* "Continue Watching — nothing here yet. Press / and search for something." empty states only (shelves arrive Phase 4) */
export function SearchScreen(props: { service: SearchService }): /* input box (text), running query state, debounced 300ms -> service.search; list of TitleRows (name + latestEpisodeLabel? row has no latest — show name + year/genres when present); empty-query shows hint, no call */
export function QueueScreen(): /* "Queue empty" placeholder */
export function SettingsScreen(props: { settings: SettingsRepo }): /* rows: Autoplay next (toggle with enter/space), Mark watched at % (cycles 80/85/90/95/100 with ←/→), Poster size (cycles small/medium/large), each change -> settings.set() persisted immediately; shows current values from repo.get() */
// main.tsx
export async function runTui(): Promise<void>; // openDb(process.env.TUI_STREAM_DB ?? DEFAULT_DB_PATH); runMigrations; FetchFetcher; Registry([{provider: luciferProvider, priority: 10, enabled: true}]); Aggregator; repos; services; createCliRenderer(); createRoot(renderer).render(<App .../>); await renderer.closed
// + if (import.meta.main) runTui()
```

- [ ] **Step 1: Write failing tests**

```ts
// search-service.test.ts — real Aggregator + Registry([lucifer stub]) + temp-DB TitleRepo
test("search('great ruler') returns DB rows and upserts titles (second call reuses ids)")
test("search('   ') returns [] and never calls the aggregator") // spy aggregator via counting wrapper provider
```
```tsx
// app-render.test.tsx — @opentui/react/test-utils testRender (reference repo pattern)
test("shell shows header tabs and home empty state at 80x24")
test("shell renders without crashing at 40x10") // Review Focus #5
test("help overlay appears after '?' key")     // simulate via setup.renderer... if key simulation API is awkward, dispatch through rendered App's useKeyboard by sending input: setup.renderer.writeInput?.("?") — check test-utils API in installed version; fallback: render App with initial state prop? Keep test at the level the installed @opentui/react supports and note the exact call used.
test("settings screen shows persisted watchedAtPct")
```

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test apps/tui/test`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement services/search.ts, ui/App.tsx, ui/screens.tsx, main.tsx**

Follow reference patterns: `useKeyboard` from `@opentui/react`, plain `<box>/<text>` intrinsics, `useTerminalDimensions` if needed for layout (Phase 1: just let flex handle it). SearchScreen input: OpenTUI `<input>` element — check installed version's API (`@opentui/react` exports `Input`? The reference repo used a custom SearchBar pane; simplest robust choice: manage query string in React state from `useKeyboard` when focused — but then our shell keyToAction already routes keys... Decision: SearchScreen owns an OpenTUI `<input>` with `focused` prop driven by App; onSubmit/onInput → debounced service call. Verify the element+props against the installed `@opentui/react` README/types during implementation; if `<input>` differs, use the documented component and keep the same props interface (`{service}`) so tests don't change.)
SettingsScreen key handling: consume raw `useKeyboard` when settings is the active screen (↑↓ select row, ←→/enter cycle). Keep row/cycle logic in a pure helper `cycleSetting` exported from screens.tsx and unit-covered indirectly by render test.

- [ ] **Step 4: Run tests + typecheck**

Run: `bun test && bun run typecheck`
Expected: all suites PASS.

- [ ] **Step 5: Manual smoke (documented, not automated)**

Run: `TUI_STREAM_DB=/tmp/tui-stream-dev.db bun run dev` in Ghostty/iTerm2:
- tabs 1–4 switch screens; `?` overlay toggles; `esc` backs out; `q` quits
- `/` focuses search; typing "great ruler" lists fixture title(s) within ~300ms of stopping
- Settings: change watched-at % → quit → relaunch → value persisted
- DB file exists at the override path with `journal_mode=wal` (check via `sqlite3` CLI if present)

- [ ] **Step 6: Commit**

```bash
git add apps/tui package.json
git commit -m "feat(tui): app shell — tabs, search (fixture-backed), settings, help"
```

### Task 8: Phase gate — docs and full verification

**Files:**
- Create: `README.md` (root): what TUI-Stream is, `bun install`, `bun run dev`, `bun test`, `bun run typecheck`, env `TUI_STREAM_DB`, Phase 1 exit checklist + roadmap link to spec §8.

**Interfaces:**
- Consumes: Tasks 1–7.
- Produces: phase-1-done state.

- [ ] **Step 1: Run the full gate**

Run: `bun install && bun test && bun run typecheck`
Expected: install ok, all tests PASS, typecheck exit 0.

- [ ] **Step 2: Verify spec §8 Phase 1 exit demo**

- [ ] Navigable shell in Ghostty (Task 7 smoke re-run)
- [ ] Settings survive restart
- [ ] DB at default path (no env override) created with all 11 tables — verify with `sqlite3 ~/.local/share/tui-stream/app.db ".tables"` (or `bun -e` query if sqlite3 CLI absent)
- [ ] Search demoable against fixture stub (no network used: disable Wi-Fi or set a bogus proxy — search still lists fixture titles)

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: README with run instructions and Phase 1 exit checklist"
```

---

## Self-review notes (author check, 2026-12-06)

- **Spec coverage:** §3.1 layout → File Structure; §3.2 dependency rules → Global Constraints + Task 7 composition root; §3.3 data flow (thin version) → Task 7 SearchService upsert path; §3.4 timeouts/partials → Task 4 (circuit breaker/SWR explicitly deferred to Phase 2 per spec §8); §4 schema → Task 3 (all tables v1; repos phased — deviation noted in Task 3); §5 contract → Tasks 2/5; §6 shell/nav/keys → Tasks 6/7; §8 Phase 1 row → Tasks 1–8. §7 playback/downloads/images are Phases 3/5/6 — out of scope here by design.
- **Step scan:** every step has one checkable outcome; code blocks appear only where they pin a decision (DTOs, interfaces, expect strings, scripts). Bodies the tests determine are left to the implementer.
- **Type consistency:** `TitleDTO.externalId`, `PlayableDTO.externalRef`, `StreamDTO`, `Aggregator.search` outcome shape, `SettingsRepo.get/set`, `TitleRepo.upsertByProviderRef(providerId, dto)` signatures are used identically in Tasks 3, 4, 5, 7.
- **Review Focus → tests:** #1/#2 Task 3, #3 Task 7, #4 Task 4, #5 Task 7 render test.
