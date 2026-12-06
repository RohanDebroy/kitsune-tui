# Phase 5 (Images) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Posters everywhere (Home cards, Details poster+banner, Search preview, Player thumb) rendered through OpenTUI's native image support, backed by a fetch-once disk cache owned by the app.

**Architecture:** OpenTUI handles everything terminal-side (verified in its types: `ImageFormat` includes `webp`, `ImageRenderProtocol = auto|kitty|sixel|blocks` resolved from terminal capabilities, `ImageSource` accepts URL/bytes/file, per-renderable abortable loads, fit/crop scaling). The app layer is therefore thin: `ImageService` downloads each poster once (in-flight deduped), stores bytes under `~/.cache/tui-stream/images/<sha256>.<ext>` with atomic writes + LRU eviction by the existing `cacheLimitMb` setting, and hands `Uint8Array` bytes to a `Poster` component (`<image fit="cover" protocol=…>`), which renders a labelled placeholder while loading / on failure / when images are off. No transcoding, no manual resizing, no protocol probing in app code.

**Tech Stack:** Bun 1.4.5 (`node:fs`, `node:crypto`), TypeScript strict, OpenTUI React (`<image>`).

**Spec:** `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§3.1–3.5 screens, §6 media rendering, §9 settings, §8 Phase 5 row) — narrowed per verified OpenTUI capabilities (2026-12-06): detection/decoding/scaling/cancellation are OpenTUI's; the app owns cache, placeholders, and settings mapping.

## Global Constraints

- No transcoding/resizing in app code: original bytes are cached verbatim (OpenTUI decodes png/jpeg/webp/gif and scales at render).
- Cache dir default `~/.cache/tui-stream/images/` (injectable in tests). File key = sha256(url) + sniffed extension (magic bytes win over URL suffix). Writes atomic (tmp + rename). In-flight fetches deduped per URL. Failures are not cached (retry next mount).
- Eviction: after each write, if total cache bytes exceed `settings.cacheLimitMb` (read live via injected getter), delete oldest-mtime files until under the cap (the just-written file may remain even if alone over cap).
- Protocol mapping from `settings.imageMode`: `auto→auto`, `kitty→kitty`, `sixel→sixel`, `iterm2→auto` (OpenTUI has no separate iTerm2 value), `blocks→blocks`, `off→null` (Poster renders placeholder, no `<image>` mounted).
- Poster cell sizes by `posterSize`: small 4 / medium 6 / large 8 rows for Home cards; Details poster 18×12 cells, banner full-width × 6 rows. `fit="cover"` everywhere.
- No live network in unit tests (injected `fetchFn` + temp cache dirs). Real rendering verification is the Task 4 smoke (cache population) + a manual Ghostty visual check (noted in README).

## Review Focus

1. **Cache stampede on scroll**: rapid shelf navigation triggers at most one fetch per URL (in-flight dedupe + disk hit thereafter); a rejected fetch doesn't poison the cache. → pinned in Task 1.
2. **Stale image after navigation**: Poster effects cancel on url change/unmount; a slow load for title A must never paint over title B's card. → per-component cancelled flag (existing screens pattern), pinned in Task 2.
3. **Cache growth unbounded**: eviction honors the live `cacheLimitMb` setting and clear-cache empties the dir (Settings action). → pinned in Tasks 1+3.
4. **Terminal without image support**: `blocks` protocol (OpenTUI half-block) or placeholder when `off` — never a crash, never escape-sequence garbage. → protocol mapping tests Task 1, Poster off-state test Task 2.
5. **Details layout regression**: poster/banner rows shrink the episode window correctly (no clipped first/last episode — the Phase 2 bug class). → Task 3 render assertions reuse the 52-episode window expectations.

## File Structure

```
apps/tui/src/services/images.ts       ImageService (fetch-once disk cache, dedupe, eviction, clear) + protocolForMode
apps/tui/src/ui/poster.tsx            Poster component (bytes→<image>, placeholder states)
apps/tui/src/services/home.ts         ShelfCard gains `poster: string | null` (from TitleRow)
apps/tui/src/ui/screens.tsx           Home cards use Poster (posterH by posterSize, windowing constants updated);
                                      Details poster+banner ('b' toggle, showBanner); Search preview pane; Settings clear-cache row
apps/tui/src/ui/player.tsx            Poster thumb in PlayerScreen
apps/tui/src/ui/App.tsx               AppServices + images; appSettings state (imageMode/posterSize/showBanner live propagation)
apps/tui/src/main.tsx                 construct ImageService (cacheLimitMb getter from SettingsRepo)
apps/tui/test/images.test.ts          ImageService unit tests (temp dir, fake fetch)
apps/tui/test/poster-render.test.tsx  Poster placeholder/failed/off states
apps/tui/test/home-service.test.ts    poster field assertions
README.md                             Phase 5 status
```

---

### Task 1: ImageService (fetch-once disk cache)

**Files:**
- Create: `apps/tui/src/services/images.ts`
- Test: `apps/tui/test/images.test.ts`

**Interfaces:**
- Consumes: nothing internal (global fetch default; injectable).
- Produces:
```ts
export type ImageProtocolMode = "auto" | "kitty" | "sixel" | "blocks" | null;
export function protocolForMode(mode: Settings["imageMode"]): ImageProtocolMode;
export class ImageService {
  constructor(deps?: {
    cacheDir?: string;                                   // default ~/.cache/tui-stream/images
    fetchFn?: (url: string) => Promise<Response>;       // default: fetch w/ browser UA + 15s timeout
    maxBytes?: () => number;                             // default: () => 500 * 1_000_000 (wired to settings in main)
    userAgent?: string;
  })
  ensure(url: string): Promise<Uint8Array | null>        // hit → bytes; miss → deduped fetch+store+bytes; failure → null
  cacheSizeBytes(): number
  clearCache(): void
}
```
Cache file naming: `<sha256hex(url)>.<ext>` where ext from magic sniff (`image/webp` RIFF→`webp`, JPEG→`jpg`, PNG→`png`, GIF→`gif`, else URL suffix if known else `img`). Writes: `<file>.tmp-<pid>` then rename. Eviction after write: list dir entries with mtime+size, total > maxBytes() → unlink oldest first (skip the just-written file unless it's the only one left).
- [ ] **Step 1: Write failing tests** (temp cacheDir, counting fake fetchFn):
```ts
test("ensure fetches once; second call is a disk hit (fetch count stays 1)")
test("concurrent ensure() calls for same URL share one fetch")
test("failed fetch (non-ok / throw) → null, no file written, next ensure retries")
test("extension sniffed from magic bytes (webp bytes + extensionless URL → .webp file)")
test("eviction: over-cap writes evict oldest files until under cap")
test("clearCache empties the directory; cacheSizeBytes sums files")
test("protocolForMode table: auto/kitty/sixel/iterm2→auto/blocks/off→null")
```
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement.** **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): ImageService — fetch-once disk cache with LRU-by-mtime eviction`

### Task 2: Poster component

**Files:**
- Create: `apps/tui/src/ui/poster.tsx`
- Test: `apps/tui/test/poster-render.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`ImageService`, `ImageProtocolMode`).
- Produces:
```tsx
export function Poster(props: {
  service: ImageService;
  url: string | null;
  width: number; height: number;
  protocol: ImageProtocolMode;
  fit?: "cover" | "fit" | "fill";
  label?: string; // placeholder text (default "No poster")
}): ReactNode
```
Behaviour: effect on [url, service, protocol]: if !url or protocol null → placeholder. Else `service.ensure(url)`; cancelled flag per effect (url change/unmount never paints stale bytes). Bytes → `<image source={bytes} fit={fit ?? "cover"} protocol={protocol} style={{width, height}} onError={→failed} />`. Loading → placeholder `▒▒▒`; failed → placeholder `label`. Placeholder box: `width`/`height` props, centered text, `backgroundColor:"#1a1a1a"`? Keep plain (reference idiom: box + centered text).
- [ ] **Step 1: Write failing tests** (stub ImageService cast):
```tsx
test("null url renders placeholder label, no image")
test("protocol null (images off) renders placeholder even with url")
test("pending ensure renders loading placeholder; rejection renders failure label")
test("ready bytes swap placeholder for image (label disappears, no crash)")
```
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement.** **Step 4: PASS + typecheck.** **Step 5: Commit** — `feat(tui): Poster component (OpenTUI <image> + placeholder states)`

### Task 3: Wire posters into Home/Details/Search/Player + live settings

**Files:**
- Modify: `apps/tui/src/services/home.ts` (ShelfCard.poster), `src/ui/screens.tsx`, `src/ui/player.tsx`, `src/ui/App.tsx`, `src/main.tsx`
- Test: extend `home-service.test.ts` (poster field), `app-render.test.tsx` (settings clear-cache row visible)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: posters on all four screens; `AppServices.images: ImageService`; App-level `appSettings` state (imageMode/posterSize/showBanner) initialized from `SettingsRepo` and updated via `SettingsScreen` `onChanged` callback; Settings "Clear image cache" action row → `images.clearCache()` + status line.
Details plan: poster row (Poster 18×12 + meta column) under optional banner (Poster width−4 × 6, `fit="cover"`, visible when `showBanner` && poster url; `b` toggles local state seeded from showBanner per title); episode window height budget subtracts poster/banner rows. Search: two-column body — results list (`flexGrow:1`) + preview pane (width 22: Poster 18×12 + name/kind/genres/year lines) when a result is selected. Player: Poster 14×8 left of the info column. Home cards: poster area height by posterSize (4/6/8), shelf block height recomputed from it for windowing.
- [ ] **Step 1: Write/extend failing tests** — home-service poster assertions (continue/new/watchlist/feed cards carry TitleRow.poster); app-render settings frame contains "Clear image cache".
- [ ] **Step 2: Run → FAIL.** **Step 3: Implement wiring.** **Step 4: PASS + full suite + typecheck.** **Step 5: Commit** — `feat(tui): posters on Home/Details/Search/Player + live image settings`

### Task 4: Phase gate — smoke + README

**Files:** Modify `README.md` (Phase 5 status; note manual Ghostty visual check).

- [ ] **Step 1: Full gate** — `bun install && bun test && bun run typecheck` green.
- [ ] **Step 2: Live smoke (PTY, fresh DB)**: launch → Home loads feeds → navigate cards → quit. Verify: `~/.cache/tui-stream/images/` contains poster files (>0, sizes >0); no crash on resize (change winsize mid-session) or rapid tab switches. (Pixel fidelity/Ghostty protocol appearance is a manual check — called out in README.)
- [ ] **Step 3: Commit** — `docs: README Phase 5 status`

## Self-review notes (author check, 2026-12-06)

- **Spec coverage:** §6 pipeline narrowed to what OpenTUI doesn't do (cache/placeholders/settings/eviction) — detection, decode (incl. webp), scaling, cancellation are OpenTUI's (verified in installed types). §3.1/3.2/3.3/3.5 poster/banner/preview/player-thumb → Task 3. §9 settings rows (imageMode/posterSize/showBanner/cache limit+clear) all become live → Tasks 1+3. §8 Phase 5 exit (posters everywhere, no stale artifacts) → Task 4 smoke + unmount-cancels-loads design (Task 2 cancelled flag).
- **Type consistency:** `protocolForMode`/`ImageProtocolMode` (Task 1) consumed by Poster (Task 2) and App (Task 3) verbatim; `ShelfCard.poster` (Task 3 home.ts) consumed by HomeScreen same task; `AppServices.images` + `appSettings` plumbing consistent across App/screens/main edits in Task 3.
- **Review Focus → tests:** #1 Task 1 dedupe; #2 Task 2 cancelled-flag + url-change (placeholder never shows wrong title's bytes — Poster has no title text, the assertion is label swap); #3 Task 1 eviction + Task 3 clear action; #4 Task 1 mapping table + Task 2 off-state; #5 Task 3 (existing 52-episode window tests must stay green with poster/banner rows added).
- **Proportion:** 4 tasks; deliberately no transcode/resize/probe machinery (OpenTUI-verified unnecessary).
