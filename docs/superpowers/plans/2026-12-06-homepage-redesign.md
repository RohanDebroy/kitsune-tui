# Homepage Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild Home layout to the approved streaming design — bordered hero panel (poster right), fixed true-2:3 portrait cards (feed 16×12, Continue Watching 18×14 hero-tier), inline shelf headers replacing scaffolding lines, dividers + header/footer rules, brighten-focus — and retire the `posterSize` setting.

**Architecture:** Layout-only change in `apps/tui/src/ui/screens.tsx` (`HomeScreen`) + header/footer framing in `App.tsx`. `HomeService` gains only `synopsis`/`year` on `HeroPick`. A pure `homePosterSizes(height)` helper derives card/hero cell sizes (fixed at ≥36 rows, proportional shrink with floors below). Navigation model, hero pick, windowing flow, and keys are unchanged.

**Tech Stack:** Bun 1.4.5, TypeScript strict, OpenTUI React (box borders, `fg` text colors), `bun:sqlite` settings JSON (field removal tolerated by per-field sanitize).

**Spec:** `docs/superpowers/specs/2026-12-06-homepage-redesign-design.md`. User decisions 2026-12-06 (browser mockups): direction A faithful streaming; hero poster-right panel; fixed card sizes; brighten+▶ focus; dividers border treatment; bento-inspired hybrid tiers; `posterSize` retired; short-terminal shrink approved.

## Global Constraints

- Layout-only: no changes to hero-pick rules, shelf composition, feed SWR, key handling, or navigation state model. `HomeService` changes limited to adding `synopsis`/`year` to `HeroPick`.
- Poster geometry is cell-based: terminal cells ≈1:2 (w:h), so true 2:3 posters are `height = 0.75 × width` cells (16×12, 18×14≈, 20×15). Never regress to the old squat 12×6.
- No clipping at 80×24: hero + first shelf header + first card must be visible; last card reachable via `G` (the Phase 2 clipping bug class must not return).
- `posterSize` removal must tolerate existing stored settings JSON (per-field sanitize in `SettingsRepo` — unknown keys ignored).
- No new dependencies. Colors via existing `fg`/`backgroundColor`/`borderColor` props only.
- Every task ends with full `bun test` + `bun run typecheck` green.

## Review Focus

1. **80×24 clipping**: at minimum terminal height the hero panel + first shelf + first card must render without the bottom of the screen being eaten; focus cursor must remain findable after `G`/windowing jumps. → pinned in Task 3 at 80×24.
2. **Sparse hero data**: hero from a feed title with no synopsis/year/poster must degrade cleanly (no blank reserved lines, no crash, meta line still sane). → pinned in Task 2.
3. **Old settings blob**: a stored settings JSON containing `"posterSize":"large"` must load and sanitize without error after the field is retired. → pinned in Task 4.
4. **Scroll-hint correctness**: `↑ more above` only when `shelfStart > 0` (on first visible header), `↓ more shelves` only when shelves remain below (on last visible header); neither at the extremes. → pinned in Task 3.
5. **Tall-terminal windowing**: at 50+ rows all shelves may fit; hints absent, dividers between every shelf, no scaffolding lines anywhere. → pinned in Task 3.

## File Structure

```
apps/tui/src/ui/screens.tsx        homePosterSizes() helper; HomeScreen hero/shelves/cards rework; Settings posterSize removal
apps/tui/src/ui/App.tsx            header/footer rules; stop passing posterSize
apps/tui/src/services/home.ts      HeroPick += synopsis, year
packages/storage/src/settings.ts   Settings -= posterSize (type, defaults, sanitize)
apps/tui/test/home-render.test.tsx hero/shelf/card assertions
apps/tui/test/home-sizes.test.ts   homePosterSizes pure-function pins (new)
apps/tui/test/app-render.test.tsx  header/footer rule frames; settings rows
packages/storage/test/settings.test.ts  stored posterSize tolerated
README.md                          homepage layout note
```

---

### Task 1: Poster-size derivation + HeroPick synopsis/year

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (add exported `homePosterSizes`)
- Modify: `apps/tui/src/services/home.ts` (`HeroPick.synopsis/year`; `Candidate` carries them from `TitleRow`; feed fallback reads `titles.get`)
- Test: `apps/tui/test/home-sizes.test.ts` (new), `apps/tui/test/home-render.test.tsx` (stub `HeroPick`-shaped fixtures updated for new fields)

**Interfaces:**
- Consumes: `TitleRow.synopsis/year` (existing storage columns), `windowedSlice` (existing).
- Produces:
```ts
// screens.tsx
export interface PosterSizeCells { w: number; h: number }
export interface HomePosterSizes {
  feed: PosterSizeCells;            // base 16×12, floor 12×9
  continueWatching: PosterSizeCells; // base 18×14, floor 14×11
  hero: PosterSizeCells;             // base 20×15, floor 14×11
}
export function homePosterSizes(height: number): HomePosterSizes
// scale = clamp((height - 10) / 26, 0.66, 1); each dim = max(floor, round(base × scale))

// home.ts HeroPick += synopsis: string | null; year: number | null
```

- [ ] **Step 1: Write failing tests**
  - `home-sizes.test.ts`: `homePosterSizes(50)` → feed 16×12, CW 18×14, hero 20×15. `homePosterSizes(24)` → floors (feed 12×9, CW 14×11, hero 14×11). `homePosterSizes(36)` → base sizes (threshold). Monotonic: 30 rows between floor and base.
  - `home-render.test.tsx`: update stub hero fixtures with `synopsis`/`year` fields (required after type change); assert hero meta still renders (existing assertions keep passing with new fields present).
- [ ] **Step 2: Run tests verify fail** — `bun test apps/tui/test/home-sizes.test.ts apps/tui/test/home-render.test.tsx` → FAIL.
- [ ] **Step 3: Implement**
  - `screens.tsx`: add `homePosterSizes` + types near `windowedSlice`.
  - `home.ts`: add fields to `HeroPick` and internal `Candidate` (from `title.synopsis/year` where candidates are built); feed-fallback hero reads `this.#titles.get(card.titleId)?.synopsis/year ?? null`.
- [ ] **Step 4: Run tests verify pass** — full `bun test` + typecheck (stub fixtures updated).
- [ ] **Step 5: Commit** — `feat(tui): poster size derivation + HeroPick synopsis/year`

### Task 2: Hero panel + header/footer rules

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (hero block: bordered panel, poster right 20×15 base, meta format, synopsis ≤2 lines when present, play segment, dimmed unfocused state)
- Modify: `apps/tui/src/ui/App.tsx` (bottom rule on header box, top rule on footer box — side-specific borders; fallback: full-width `─` text row if the border-side prop shape differs)
- Test: `apps/tui/test/home-render.test.tsx`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: `homePosterSizes` (Task 1), `HeroPick.synopsis/year` (Task 1), `Poster` component (existing width/height props).
- Produces: hero panel markup (consumed by Task 3 shelf spacing math via `heroH` derived from `sizes.hero.h + padding`).

- [ ] **Step 1: Write failing tests**
  - Hero with synopsis+year: frame contains title, `EP51 · 2026` meta start, first synopsis words; poster requested at hero size (stub `ImageService` fetch URL recorded — mirror existing poster-fetch assertions in home-render tests if present, else assert frame layout lines).
  - Hero without synopsis/year (feed fallback shape): frame has no blank-line gap where synopsis would be; meta line still containing `EP… · anime`.
  - Long title/genres: frame lines within terminal width (no overflow text beyond width — assert every frame line length ≤ width).
  - App frame: header rule present (a line of `─` or border row directly under the tab row) and footer rule present above hints.
- [ ] **Step 2: Run tests verify fail** — FAIL.
- [ ] **Step 3: Implement**
  - Hero: `<box border borderStyle="single" flexDirection="row" padding={1} gap={2}>` with text column `flexGrow: 1` and `Poster` at `sizes.hero` (label = episode label). Title 1 line truncated to available width (measure via terminal width minus poster/gaps — or rely on OpenTUI text truncation with `truncate` helper at computed width). Meta: `EP{label}{year ? ` · ${year}` : ""} · {kind}{genres}` truncated 1 line. Synopsis: `truncate(synopsis, …)` across ≤2 lines-worth via simple slice + `…` when present and non-empty. Actions: play segment as `<box backgroundColor="#d6deeb"><text fg="#0b0e13">▶ Play EP{label}</text></box>` inline in a row with muted `+ Watchlist (a) · i info` text (watchlist state text preserved from current copy). Unfocused (effShelf ≥ 0): `borderColor` dim + all text `fg` dim (`#8b98a9`); focused: default colors (border `#2a3648`-class via borderColor too).
  - `heroH` for shelf math (Task 3): `sizes.hero.h + 2` (panel padding) instead of hardcoded 8.
  - App: header box `border` bottom side only, footer box top side only (check `@opentui/core` BoxOptions `border` sides prop shape in node_modules types; fallback dash rows).
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck.
- [ ] **Step 5: Commit** — `feat(tui): homepage hero panel (poster right, synopsis, dim-when-unfocused) + chrome rules`

### Task 3: Shelf chrome + cards rework

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (`HomeScreen` shelf render: headers, dividers, card anatomy, focus brighten, block-height math)
- Test: `apps/tui/test/home-render.test.tsx`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: `homePosterSizes` (Task 1), hero height from Task 2.
- Produces: final shelf/card markup (Task 4 only removes setting plumbing around it).

- [ ] **Step 1: Write failing tests**
  - Shelf header format: frame contains `Continue Watching · {n}`; scroll hints: at top position no `↑ more above`; after scrolling shelves down (`↓` past first shelf… use existing shelf-focus navigation) first visible header carries `↑ more above` and last carries `↓ more shelves`; **no** frame line matches /shelves above|shelves below/ as standalone scaffolding.
  - Card anatomy at tall height (e.g. 100×50): feed shelf card poster requested at 16×12 (stub fetch dims if recorded, else frame-line structure: title exactly 1 line — long title truncated with `…`, next line is meta), CW card poster 18×14 + progress bar row of `█`/`░` present, meta contains pct.
  - Focus: focused card title line starts with `▶`; after `G` jump the marker is on the last card (windowing keeps marker correct).
  - 80×24 no-clip: first shelf header + focused card poster area + title visible; `G` reaches last card of shelf (existing reachability pattern).
- [ ] **Step 2: Run tests verify fail** — FAIL.
- [ ] **Step 3: Implement**
  - Sizes: `const sizes = homePosterSizes(height)` once per render. Root box: `paddingLeft={2} paddingRight={2}` (hero panel, headers, cards share the 2-cell inset; `visibleCards` budgets `width − 4`). Per-shelf poster dims: `shelf.id === "continue-watching" ? sizes.continueWatching : sizes.feed`.
  - Block heights: `blockH(shelf) = 1 (header) + poster.h + 1 (title) + 1 (meta) + (shelfHasProgress ? 1 : 0)` where `shelfHasProgress = shelf.cards.some(c => c.progressPct !== null)`; divider row between shelves counted as +1 except before first visible. `visibleShelves`: accumulate from focused index outward using block heights + dividers against budget `height − heroH − chrome(≈6)` instead of count division (keep `windowedSlice` by precomputing the count that fits — simplest: binary/linear count fit from effShelf, then slice).
  - `visibleCards` per shelf: `floor((width − 4) / (posterW + 1))` (1-col gap via paddingRight=1 → effectively +1).
  - Header row: `▸ {title} · {count}` + hint suffixes per Review Focus #4; title `fg`: focused shelf `#ffffff`, else `#8b98a9`. No separate `▲/▼` lines (delete lines 209/255-257 equivalents).
  - Divider: between visible shelves render dim `─`×width row (skip before first). Also the blank row after hero is the divider's predecessor spacing: hero panel then shelf header directly (panel bottom border separates).
  - Card: `<box width={posterW} paddingRight={1}>` containing Poster (posterW×posterH; placeholder box same dims), title `<text fg={focused ? "#ffffff" : "#8b98a9"}>{focused ? "▶ " : ""}{truncate(titleName, posterW - (focused?2:0))}</text>`, meta `<text fg=…>{badge ? `[${badge}] ` : ""}{progressPct !== null ? `${progressPct}%` : kind}</text>`, progress row when `progressPct !== null`: `"█".repeat(filled) + "░".repeat(posterW − filled)` with `filled = round(posterW × pct/100)` clamped 0..posterW, fg `#3fb68b` for filled part — single `<text>` with full string is fine (two-tone needs nested spans; keep single fg `#7d8ca3` bar glyphs with filled portion same color — acceptable) — prefer: bar text fg `#3fb68b` whole row.
  - Remove `backgroundColor` focus wash; remove `progressBar()` usage here (helper may become unused — delete if no other callers, check with grep).
  - Overflow `›` marker: keep at row end when cards remain right.
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck (update home-render assertions to new geometry/text).
- [ ] **Step 5: Commit** — `feat(tui): homepage shelves/cards — fixed 2:3 posters, inline hints, dividers, brighten focus`

### Task 4: Retire posterSize setting

**Files:**
- Modify: `packages/storage/src/settings.ts` (remove `posterSize` field, `PosterSize` type, `POSTER_SIZES`, sanitize line)
- Modify: `apps/tui/src/ui/screens.tsx` (remove Settings row/cases/`POSTER_SIZES`; `HomeScreen` drops `posterSize` prop + `posterH` derivation)
- Modify: `apps/tui/src/ui/App.tsx` (stop passing `posterSize`)
- Test: `packages/storage/test/settings.test.ts`, `apps/tui/test/app-render.test.tsx`, `apps/tui/test/home-render.test.tsx`

**Interfaces:**
- Consumes: sanitized-settings tolerance (unknown stored keys ignored — verified Step 1 test).
- Produces: final Settings shape (consumed by Task 5 docs).

- [ ] **Step 1: Write failing tests**
  - Storage: seed settings JSON with `"posterSize":"large"` (+ other valid fields) → `get()` returns clean settings without throwing; `set()` round-trip drops the key from stored JSON.
  - Settings render: frame does **not** contain `Poster size`; row count/navigation wrap still consistent (existing settings tests updated).
  - Grep-driven: no remaining `posterSize` references in `apps/tui/src` (assert by test? No — verify via typecheck + grep in Step 3).
- [ ] **Step 2: Run tests verify fail** — storage test fails first (key retained), render finds the row.
- [ ] **Step 3: Implement** removals per Files list; `grep -rn posterSize apps/tui/src packages/storage/src` → only intentional leftovers (none expected). Update any test fixtures constructing `Settings` literals.
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck.
- [ ] **Step 5: Commit** — `feat(tui): retire posterSize setting (fixed homepage card sizes)`

### Task 5: Docs + gate + live smoke

**Files:**
- Modify: `README.md`
- Test: full gate (no new tests)

- [ ] **Step 1: Update README** — add a short “Homepage layout” note (2026-12-06 redesign: hero panel, fixed 2:3 cards, shelf headers/dividers, short-terminal scaling) under Development or after Keys; amend Phase 4 checklist line only if it contradicts (it doesn't — sizing was never specified there).
- [ ] **Step 2: Gate + smoke**
  - `bun test && bun run typecheck` green.
  - Live PTY smoke (isolated HOME/DB, Phase 7 script pattern): launch → assert via ground truth (DB populated, processes) that Home renders hero + shelves at 100×30 and navigates (`↓` shelf, `→` card, `i` details) without hanging; quit clean. Screenshot via Ghostty only if screen-capture permission allows — otherwise note manual verification pending (posters demonstrably render per the 2026-12-06 user screenshot).
- [ ] **Step 3: Commit** — `docs: README homepage layout note`

---

## Review Focus closure

After Task 5: whole-branch review of `homepage-redesign` vs `main`, fix Critical/Important with RED→GREEN tests, merge, re-verify gate.
