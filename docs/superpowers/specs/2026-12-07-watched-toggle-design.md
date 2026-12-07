# Manual watched/unwatched toggle (Details) — design

Date: 2026-12-07
Status: design approved in chat 2026-12-07; written-spec review pending.

## 1. Context (current state)

- Watched state is a row in the `watched` table (`WatchedRepo` in
  `packages/storage/src/progress.ts`): `mark(titleId, playableId)`,
  `has(playableId)`, `watchedIdsForTitle(titleId)`. There is no unmark.
- Playback auto-marks at the `watchedAtPct` threshold and deletes the
  episode's progress row (`PlaybackService.#saveProgress`).
- Readers of the same table: Details episode chips (`watched`/`not watched`
  status text + stats count), Home New-Episodes qualification
  (watched-max number), Autoplay-next selection.
- Details keys today: arrows/`g`/`G`/PgUp/PgDn move, space multi-select,
  enter play, `d`/`D` download, `r` refresh. `w` is free.

## 2. Goals / non-goals

Goals:

1. Pressing `w` in Details toggles watched state for the focused episode,
   or for the whole space-selected set when a selection exists.
2. Manual mark mirrors auto-mark semantics (progress row cleared).

Non-goals:

- Toggle surfaces outside Details (Home is title-level focus; Queue
  unchanged in this feature).
- Mouse toggle gestures (click-click still plays).
- Restoring resume progress on unmark (episode restarts from the beginning
  when played; rewatching past the threshold re-marks automatically).

## 3. Behavior

- Key `w` in Details. Target set: space-selected episodes if any
  (the existing `activeSelectedIds` filter), otherwise the focused episode;
  empty list / no target → no-op.
- Bulk rule: if **any** target is currently unwatched → mark **all** targets
  watched; otherwise (all watched) → unmark all targets.
- Feedback via the existing Details toast:
  - single target: `Marked EP<label> watched` / `Unmarked EP<label>`
  - multiple: `Marked <count> episodes watched` / `Unmarked <count> episodes`
- Chips and the stats watched-count repaint from a refreshed view.
- Footer hint (Details) gains the key:
  `↑↓ episode · g/G first/last · enter play · space select · d/D download · w mark watched · r refresh · esc back`

## 4. Service / storage changes

- `WatchedRepo.unmark(playableId: number): void` —
  `DELETE FROM watched WHERE playable_id = ?` (mark already exists).
- `DetailsService` gains an optional `progress?: ProgressRepo` dep
  (wired in `main.tsx` from the existing instance) and:

  ```ts
  toggleWatched(titleId: number, playableIds: number[]): { watched: boolean; count: number }
  ```

  Semantics: intersect targets with the title's playables; empty → return
  `{ watched: false, count: 0 }` and change nothing. Desired state = any
  target not in `watchedIdsForTitle` → mark all (and, when a progress repo
  is present, `deleteForPlayable` for each — mirroring auto-mark);
  otherwise unmark all. Returns the applied state and target count. If no
  watched repo is configured, return `{ watched: false, count: 0 }`.

No schema changes. Home/Autoplay-next/Details readers pick up changes
automatically from the same table.

## 5. Testing

- Service (temp DB): mark-all clears progress rows; unmark-all leaves
  progress rows; any-unwatched → mark-all rule (mixed set); all-watched →
  unmark-all; unknown/other-title ids ignored; empty target no-op.
- Render (Details): `w` toggles focused chip `not watched` → `watched` and
  stats count; selection bulk toggle marks all selected; toast text for
  single + bulk; footer hint contains `w mark watched`.
- Full gate: `bun test && bun run typecheck`.
