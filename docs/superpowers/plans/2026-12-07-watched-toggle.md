# Manual Watched Toggle (Details) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pressing `w` in Details toggles watched state for the focused episode (or the space-selected set), with playback-consistent progress clearing.

**Architecture:** `WatchedRepo.unmark` + `DetailsService.toggleWatched` (bulk rule + progress clearing, mirroring playback auto-mark) behind the existing Details keyboard handler; toast feedback + view refresh. No schema changes; Home/Autoplay-next read the same table.

**Tech Stack:** TypeScript, Bun test + `@opentui/react` test renderer, SQLite repos (existing).

**Spec:** `docs/superpowers/specs/2026-12-07-watched-toggle-design.md`

## Global Constraints

- Details screen only; key `w` (name-normalized, so shift+W also toggles — accepted, harmless).
- Bulk rule (spec §3): target set = `activeSelectedIds` if non-empty else focused episode; if any target is unwatched → mark all watched, else unmark all.
- Toast strings (exact): single `Marked EP<label> watched` / `Unmarked EP<label>`; multiple `` `Marked ${count} episodes watched` `` / `` `Unmarked ${count} episodes` ``.
- Footer hint (Details) becomes: `↑↓ episode · g/G first/last · enter play · space select · d/D download · w mark watched · r refresh · esc back`.
- Manual mark deletes each target's progress row (mirrors playback auto-mark); unmark does not restore progress.
- Gate per task: focused tests pass; final gate `bun test && bun run typecheck`.
- Work on branch `watched-toggle` cut from current HEAD (`queue-remove` tip); whole-branch review before merge (session pattern).

## Review Focus

1. **// Mixed-selection bulk semantics** — a selection with some watched + some unwatched marks ALL watched (not per-episode invert); the toast + chip repaint must make the outcome obvious. (Task 1 mixed-set test pins it.)
2. **// Unmark side effects** — unmarking the latest episode revives it for Home NEW-episodes and Autoplay-next (watched-max drops). Consistent by design (same table); Task 1 tests assert `watchedIdsForTitle` after each toggle so regressions surface.
3. **// Progress loss surprise** — manual mark deletes the resume point; a later unmark cannot restore it. Accepted in brainstorming Q3 (option A); Task 1 pins progress cleared on mark + preserved on unmark.
4. **// Stale selection targets** — toggle uses the already-filtered `activeSelectedIds` (pruned against current playables in Task 4 of the details-chips work), and the service intersects with the title's playables; unknown ids are ignored, never error.
5. **// Key conflicts** — `w` is unused in Details today (verified against the handler chain); shift+W toggling via name normalization is acceptable and not pinned either way.

---

### Task 1: `WatchedRepo.unmark` + `DetailsService.toggleWatched`

**Files:**
- Modify: `packages/storage/src/progress.ts` (add `unmark` after `mark`, ~line 95)
- Modify: `apps/tui/src/services/details.ts` (import `ProgressRepo` type; add `#progress` field + `progress?` dep; add `toggleWatched`)
- Modify: `apps/tui/src/main.tsx` (pass existing `progress` instance into `DetailsService` deps, ~line 99)
- Test: `apps/tui/test/details-service.test.ts` (extend `setup()`; add cases)

**Interfaces:**
- Consumes: `WatchedRepo.mark(titleId, playableId)`, `WatchedRepo.watchedIdsForTitle(titleId)`, `ProgressRepo.deleteForPlayable(playableId)` (all existing).
- Produces:
  - `WatchedRepo.unmark(playableId: number): void` — `DELETE FROM watched WHERE playable_id = ?`.
  - `DetailsService.toggleWatched(titleId: number, playableIds: number[]): { watched: boolean; count: number }` — spec §4: no watched repo configured or no target intersects the title's playables → `{ watched: false, count: 0 }`, no changes. Desired state: any target unwatched → mark all targets (`mark` + `progress?.deleteForPlayable` each); else unmark all. Returns applied state + applied target count.

- [ ] **Step 1: Write the failing tests**

Extend `setup()` in `details-service.test.ts` to construct `WatchedRepo` + `ProgressRepo`, pass both into `DetailsService`, and return them (existing tests unaffected: watched ids start empty). Seed playables via the existing `replaceForTitle` + `setDetailsFetchedAt` fresh-cache pattern (mirror `fakeProvider` playables or direct repo seeding as in the file). Add:
- `toggleWatched marks unwatched targets and clears their progress` (seed progress rows for both eps via `progress.upsert(...)`; toggle `[ep1, ep2]` → `{ watched: true, count: 2 }`; `watched.watchedIdsForTitle` contains both; `progress.getByTitle(titleId)` is null)
- `toggleWatched with a mixed set marks all watched` (pre-mark ep1; toggle both → both watched, `{ watched: true, count: 2 }`)
- `toggleWatched with all watched unmarks all and leaves progress` (pre-mark both, seed progress for ep1; toggle → `{ watched: false, count: 2 }`; watched set empty; `progress.getByTitle(titleId)` still returns ep1's row)
- `toggleWatched ignores unknown ids` (toggle `[999_999]` → `{ watched: false, count: 0 }`, nothing marked)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/details-service.test.ts`
Expected: FAIL (`toggleWatched is not a function` / `unmark` missing).

- [ ] **Step 3: Implement `unmark` + `toggleWatched` + wiring**

Per Interfaces. In `details.ts`: import `ProgressRepo` type alongside `WatchedRepo` from `@tui-stream/storage`; add `readonly #progress: ProgressRepo | undefined` + dep `progress?: ProgressRepo` (exact-optional style of neighboring deps). `main.tsx`: add `progress,` to the `DetailsService` deps object (the `progress` variable already exists there).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/details-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/storage/src/progress.ts apps/tui/src/services/details.ts apps/tui/src/main.tsx apps/tui/test/details-service.test.ts
git commit -m "feat(tui): WatchedRepo.unmark + DetailsService.toggleWatched"
```

### Task 2: Details `w` key + toast + footer hint

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (`DetailsScreen` keyboard handler; insert `w` branch after the `D` branch, before `r`)
- Modify: `apps/tui/src/ui/App.tsx` (`FOOTER_HINTS.details`, ~line 56)
- Test: `apps/tui/test/details-render.test.tsx` (extend `seededService` with progress repo; add cases)

**Interfaces:**
- Consumes: `toggleWatched(titleId, playableIds): { watched, count }` (Task 1), existing `activeSelectedIds` + `effCursor` + `setToast` in `DetailsScreen`.
- Produces: no new exported surface.

Handler behavior: `else if (name === "w")` — targets = `activeSelectedIds.length > 0 ? activeSelectedIds : (focused ep ? [ep.id] : [])`; empty → no-op. Call `props.service.toggleWatched(props.titleId, targets)`; if `count === 0` → no toast/no refresh. Else toast per Global Constraints (single-target label from `playables.find(...)?.label`), then refresh view via `props.service.getDetails(props.titleId).then(setView).catch(() => {})`. Wrap the toggle call in try/catch → toast `Failed to update watched state` on throw (defensive; DB ops are sync).

- [ ] **Step 1: Write the failing tests**

Extend `seededService()` to pass `progress: new ProgressRepo(db)` (import it) so toggles have a progress repo. Add:
- `w toggles the focused episode watched state` (seeded 51/52: frame starts with `0 watched` in stats; press `w` → toast `Marked EP51 watched`, stats `1 watched`, EP51 chip status `watched`; press `w` again → `Unmarked EP51`, stats `0 watched`)
- `w toggles the whole selected set` (space-select both chips, `w` → toast `Marked 2 episodes watched`, stats `2 watched`)
- Footer pin: grep tests for the old details hint (`r refresh`); if asserted anywhere, update/add contains `w mark watched`. If not asserted anywhere, note it in the task report (manual check in Task 3 covers it).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/details-render.test.tsx`
Expected: FAIL (`w` does nothing today).

- [ ] **Step 3: Implement `w` branch + footer hint**

Per Interfaces. Footer string exactly per Global Constraints.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/details-render.test.tsx apps/tui/test/details-service.test.ts apps/tui/test/app-render.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/screens.tsx apps/tui/src/ui/App.tsx apps/tui/test/details-render.test.tsx
git commit -m "feat(tui): w toggles watched in Details (selection-aware)"
```

### Task 3: Final gate + manual verification

**Files:** none (verification only)

- [ ] **Step 1: Run the full gate**

Run: `bun test && bun run typecheck`
Expected: PASS.

- [ ] **Step 2: Manual verification checklist (human, Ghostty)**

- [ ] Details: `w` on an unwatched chip → chip flips to `watched`, stats count up; again → back.
- [ ] Select several episodes with space, `w` → all marked; toast count matches.
- [ ] Details footer shows `w mark watched`.
- [ ] A manually marked latest episode drops off Home NEW-episodes; unmarking brings it back.

- [ ] **Step 3: Commit (only if gate/manual fixes were needed)**

```bash
git add -A
git commit -m "fix(tui): post-gate watched-toggle fixes"
```

Then: whole-branch review vs base, fix Critical/Important, present for merge (session pattern).

---

## Self-review notes

- Spec coverage: §3 behavior → Task 2; §4 service/storage → Task 1 (+ main wiring); §5 tests → in-task; footer string pinned in Global Constraints + Task 2.
- No deps between Task 1 and Task 2 beyond the `toggleWatched` signature, which is spelled identically in both.
