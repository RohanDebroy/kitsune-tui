# Home List + Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the shelf-card homepage with a grouped list + preview pane (branch experiment, revertible): 3-row title blocks with thumbs, linear ↑↓ focus with section jumps, big poster preview following focus.

**Architecture:** `HomeService` composition unchanged except: hero-dedupe filter removed, `ShelfCard.progressLabel` added for Continue Watching. `HomeScreen` is rewritten around a flattened item list: sections → header rows + item blocks (thumb 4×3, title/meta/bar lines), single linear focus cursor seeded from the hero pick, windowed by rows via existing `windowedSlice`; preview pane (34 cells, hidden <90 cols) renders the focused item. All other screens/services untouched.

**Tech Stack:** Bun 1.4.5, TypeScript strict, OpenTUI React (existing `Poster`, `wrapLines`, `windowedSlice`, `createTextAttributes`).

**Spec:** `docs/superpowers/specs/2026-12-07-home-list-preview-design.md` (parent: `2026-12-06-tui-stream-design.md` §3.1). User decisions 2026-12-07: list+preview mechanism (mockup A) on a new branch, may revert after seeing it live; dedupe reverted in this model (CW/NE rows for one title are different episodes).

## Global Constraints

- Revertible experiment: branch `home-list-preview` only; no schema/settings changes; deletion of the branch fully restores the shelf-card homepage from main.
- Composition rules unchanged: shelf order/enabled filtering, hero-pick logic, feed SWR. Only additions: `progressLabel` on CW cards; dedupe filter removed.
- Keys preserved semantically: Enter plays (per-shelf playable rules), `i` details, `a` watchlist, `d` guidance toast, esc back. New: ←/→ section jumps, PgUp/PgDn ±10, g/G first/last.
- No poster requests for off-screen items beyond the focused preview + visible thumbs (existing debounce/placeholder behavior); thumbs use the same `Poster` component at 4×3.
- Every task: full `bun test` + `bun run typecheck` green before commit.

## Review Focus

1. **Focus findability after jumps**: after g/G/PgDn/section jumps, the focused row (wash + ▶) is inside the rendered window at 80×24 and 200×60. → pinned in Task 2 tests.
2. **Hero-seeded initial focus**: initial focus lands on the hero pick's row (CW preferred) in all three composition cases (candidate hero, feed-fallback hero, no hero → first item). → pinned in Task 2.
3. **Preview correctness per section**: CW preview shows progress bar + resume label; feed preview shows badge/kind and no bar; sparse title (no synopsis/year/poster) degrades without blank gaps. → pinned in Task 2.
4. **Dedupe revert doesn't resurrect triple-display confusion**: same title may appear in CW + NE with different episode badges — assert both rows exist with distinct playableIds via Enter. → pinned in Task 1/2.
5. **Narrow terminal**: <90 cols hides preview pane, list uses full width, navigation still reaches last item (G). → pinned in Task 2 at 80×24.

## File Structure

```
apps/tui/src/services/home.ts        progressLabel on ShelfCard/CW builder; remove hero-dedupe filter
apps/tui/src/ui/screens.tsx          HomeScreen rewrite: flattened list + preview pane + linear focus
apps/tui/test/home-service.test.ts   dedupe-revert + progressLabel pins
apps/tui/test/home-render.test.tsx   list/preview navigation + layout assertions (rewritten cases)
apps/tui/test/app-render.test.tsx    cockpit sanity (first item + footer at 24/30/36)
README.md                            homepage layout note update
```

---

### Task 1: progressLabel + dedupe revert (service)

**Files:**
- Modify: `apps/tui/src/services/home.ts`
- Test: `apps/tui/test/home-service.test.ts`

**Interfaces:**
- Consumes: `ProgressRepo` rows (`positionSec`, `duration`) already read in `#continueCards`.
- Produces: `ShelfCard.progressLabel: string | null` (`"12:34 / 24:10"` when duration > 0 else null); shelves no longer hero-filtered.

- [ ] **Step 1: Write failing tests**
  - Update dedupe test: hero title IS present in shelves (CW row for hero B when B has progress — in makeWorld B is watchlist-only hero; assert B present in New Episodes and Watchlist shelves).
  - CW card: `progressLabel` equals `"10:00 / 20:00"` for positionSec 600/duration 1200; non-CW cards null.
- [ ] **Step 2: Run tests verify fail** — `bun test apps/tui/test/home-service.test.ts` → FAIL.
- [ ] **Step 3: Implement**
  - Remove the dedupe filter block in `load()` (restore plain return; keep empty-shelf filtering that already existed at build time — the `.filter(cards.length>0)` on return was added with dedupe; shelves are already only pushed non-empty, so plain return is fine).
  - `#continueCards`: set `progressLabel: r.duration && r.duration > 0 ? `${fmt(r.positionSec)} / ${fmt(r.duration)}` : null` (mm:ss formatter, local helper); all other card builders `progressLabel: null`.
  - `ShelfCard` += `synopsis: string | null; year: number | null; genres: string[]` (preview pane fields): populate from the `TitleRow` at every card-build site (local shelves have the row; feed shelf builder uses `titles.get(t.id)` like the hero fallback does, `?? null`/`?? []`).
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck (home-render hero/shelf assertions may need the dedupe-revert expectations updated where they asserted absence — fix in Task 2).
- [ ] **Step 5: Commit** — `feat(home): progressLabel on CW cards; revert hero dedupe for list model`

### Task 2: HomeScreen list + preview rewrite

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (replace shelf/card render + focus state with flattened list model; delete now-unused hero panel/shelf-fit code and `homePosterSizes`/`heroPosterSize` if unreferenced)
- Test: `apps/tui/test/home-render.test.tsx` (rewrite nav/layout cases), `apps/tui/test/app-render.test.tsx` (cockpit)

**Interfaces:**
- Consumes: `HomeLoad { hero, shelves }`, `ShelfCard.progressLabel` (Task 1), `Poster`, `wrapLines`, `windowedSlice`, `createTextAttributes`.
- Produces: final HomeScreen (Task 3 docs only).

- [ ] **Step 1: Write failing tests** (rewrite affected home-render cases)
  - Initial focus: frame contains `▶` on hero title row (B in watchlist/NE per seed); Enter plays hero playable.
  - ↓ moves to next item (marker moves); crossing into next section renders its header; ←/→ jump sections; g/G first/last; PgDn moves 10 (seed ≥12 items — extend makeWorld or use feed shelf with many items).
  - Preview pane: at 120×40, focused CW item preview contains title, pct, progressLabel text, poster requested (stub images fetch recorded); at 80×24 preview absent (no poster request for preview size — assert frame lacks preview title duplicate… assert list title present and no second title occurrence count >1… simpler: at 80 cols frame does not contain synopsis text).
  - Sparse preview: title without synopsis/year → preview meta has no `undefined`/blank-gap artifacts (synopsis absent lines = 0).
- [ ] **Step 2: Run tests verify fail** — FAIL.
- [ ] **Step 3: Implement** (single-file rework of `HomeScreen`)
  - Flatten: `rows = shelves.flatMap(shelf => [{type:"header", shelf}, ...shelf.cards.map(card => ({type:"item", shelf, card}))])`. Items indexed separately for focus (`itemIdx` over item rows only).
  - Focus state: `focusItem: number` (index into items) + `focusShelfId` derived from focused item's shelf. Seed after load: hero title → first item with that titleId preferring shelf `continue-watching`, else `new-episodes`, else any (feed fallback: first shelf's first card), else 0. Re-seed on reload only if focused title vanished (clamp).
  - Keys: up/k, down/j ±1 clamp; left/h, right/l: prev/next section first item; g/G first/last item; pageup/pagedown ∓10; enter/i/a/d as before (a toggles watchlist of focused item + reload as today; d toast text updated: "Open a title with i to download episodes." — keep existing d behavior/message).
  - Render: root row flex: list column (flexGrow) + preview (width 34, hidden when `width < 90`). List: window rows (headers 1 row + items 3 rows) by fitting `innerH = height − 4` via accumulation (reuse pattern: start from focused item's row index, expand down/up; always include focused). Item row: wash bg when focused (`backgroundColor="#1d3350"` on row box), thumb `Poster` 4×3 (or placeholder box), title (white+bold+▶ focused / dim+bold? unfocused dim regular), meta line (`[badge] · pct-or-kind`), bar line (CW only, glyphs width = available title width capped 24).
  - Preview: poster 24×18 (placeholder box same dims), title bold white 1-line, meta `EP{label} · {year?} · {kind} · {genres}` truncated (reuse hero meta construction from focused card's title via `titles`? Preview needs genres/year/synopsis — ShelfCard lacks them. Extend `ShelfCard` with `synopsis/year/genres` populated like HeroPick (from TitleRow at build; feed cards via titles.get by titleId — feed shelf builder already maps DTOs; title rows for feed items exist in DB after merge ✓). Set from same sources as HeroPick fields. Bar + progressLabel when present. Actions hint line.
    - Add to Task 1 scope if needed during implementation (small, same file) — ledger ruling if so.
  - Delete: hero panel block, shelf-fit accumulation, `homePosterSizes`/`heroPosterSize` exports if unused after rework (check other importers: home-sizes.test — delete/replace that test file if helper gone; keep `wrapLines`).
  - Loading/empty states: keep existing texts; empty state shows single column message (preview hidden).
- [ ] **Step 4: Run tests verify pass** — full suite + typecheck (update app-render cockpit heights if needed).
- [ ] **Step 5: Commit** — `feat(tui): homepage list + preview layout (replaces shelf cards)`

### Task 3: Docs + gate + live smoke

**Files:**
- Modify: `README.md`
- Test: full gate (no new tests)

- [ ] **Step 1: Update README** — replace the 2026-12-06 homepage note with list+preview description (grouped list, preview pane, linear navigation ←/→ section jumps); note reversible experiment branch in the note? No — README describes shipped main; keep factual.
- [ ] **Step 2: Gate + smoke**
  - `bun test && bun run typecheck` green.
  - PTY smoke (isolated DB copy): launch → navigate ↓→→ Enter plays mpv (process ground truth) → quit clean, mpv gone. Screenshot impossible headlessly (permission) — frame text assertions in tests cover layout; note visual check is user's.
- [ ] **Step 3: Commit** — `docs: README homepage list+preview note`

---

## Review Focus closure

After Task 3: whole-branch review vs `main`, fix Critical/Important RED→GREEN, then merge ONLY on explicit user word (experiment may be reverted wholesale per user instruction).
