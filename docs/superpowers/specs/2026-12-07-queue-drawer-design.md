# Queue Drawer Design

**Date:** 2026-12-07
**Branch:** `queue-drawer` (off `main` @ `417bde4`)
**Status:** Approved in brainstorm (overlay drawer; full player retained; Enter = play-and-stay; drawer owns keys)

## Problem

Clicking **☰ Queue** in the mini-player (or pressing `v`) navigates the nav
stack to the full-screen Player, replacing the screen the user is browsing
(Home/Search/Details/Settings). Checking the queue or jumping to another
episode costs a full view switch and back, losing browsing context.

## Decision

Replace that navigation with a **right-side drawer overlay**: the queue panel
appears over the right edge of the current screen, with a close button on top.
The current screen stays mounted underneath (full width, just covered on the
right); closing returns instantly to where the user was.

Alternatives considered:

- **Squeeze layout** (content shrinks beside the panel): rejected — content
  reflows narrower, preview panes/chip grids get cramped or hide.
- **Keep full-screen Player for Queue**: rejected — that is the status quo
  this design replaces for the Queue entry point.

## User flow

- Open: mini-player **☰ Queue** click, or `v`, while browsing
  Home/Search/Details/Downloads Queue/Settings, a queue exists, and the user
  is not typing in search or a settings text editor.
- The drawer is anchored to the right edge of the *content area* (below the
  header, above the mini-bar/footer). Header, mini-bar, and footer stay
  visible and interactive (mini transport buttons remain clickable).
- Header row: `QUEUE — <title or "Mixed"> · <current>/<length>` plus a
  clickable **`✕ Close`** chip at the top-right.
- Close: ✕ click, `Esc`, `v`, or clicking ☰ Queue again. Closing never
  navigates; the underlying screen, focus, and scroll are untouched.
- The full-screen Player is unchanged: playing an episode from
  Details/Home still opens it, and `v` while on the Player still collapses
  back to the previous screen. The drawer never opens over the Player
  (the queue is already visible there).

## Components

### `QueuePanel` (extracted, shared)

The queue list currently rendered inline in `PlayerScreen`
(`apps/tui/src/ui/player.tsx`) becomes a dumb `QueuePanel` component:

- Props: entries, current index, cursor index, `focused` flag, title label,
  visible-row count.
- Renders header text supplied by the parent, windowed entry rows
  (▶ current, ▸ cursor when focused, ✓ watched, mixed-title labels) and an
  optional footer-hint line.
- `PlayerScreen` keeps owning cursor state and its Tab-to-focus keyboard
  behavior, rendering `QueuePanel` with `focused={queueFocus}` — identical
  behavior to today.
- The drawer renders `QueuePanel` always focused, with its own cursor state.

### `QueueDrawer`

New component in `player.tsx`, rendered by App inside the content box:

- Absolute positioning (`top: 0, right: 0, bottom: 0`) so it overlays without
  reflowing the underlying screen; left border and panel background
  (`#0d1420`-family, matching the existing queue panel surface).
- Width: `min(44, max(28, floor(terminalWidth * 0.38)))` — the exact formula
  the Player queue panel uses today.
- Header: queue title + position + `✕ Close` chip (mouse-clickable,
  `onMouseDown` button 0 → `onClose`).
- Owns cursor state, initialized to `snap.queueIndex` on open and following
  the playing index whenever it changes (Enter-jump, auto-advance, mini-bar
  transport clicks while open).
- Keyboard (drawer owns keys while open):
  - `↑`/`k`, `↓`/`j`: move cursor (clamped)
  - `Enter`: `onPlayQueueIndex(cursor)` — plays and **stays** open
  - `x`: `onRemoveQueueEntry(cursor)` (cursor clamps)
  - `K`/`J`: `onMoveQueueEntry(cursor, cursor ± 1)` and cursor follows
  - `n`/`N`: swallowed (`stopPropagation`, no-op) so global next/prev does
    not fight the cursor
  - `Esc` / `v`: close (`stopPropagation` — nav-back must not also fire)
  - `p`: not handled here — falls through to App's global pause toggle
  - `s`: not handled here — still reaches the watched-banner shortcut
- Footer hint line: `enter play · x remove · K/J move · esc back`.

Watched-banner precedence: with the drawer open, `Esc` closes the drawer
only; the banner remains and a later `Esc` closes it as today.

### App integration (`apps/tui/src/ui/App.tsx`)

- New `queueDrawerOpen` state with a synchronous ref mirror (same pattern as
  `playerOpenRef`) so same-tick key bursts toggle deterministically.
- `v` semantics:
  - drawer open → close drawer
  - on Player screen → collapse Player (unchanged)
  - otherwise (queue exists, not typing/locked) → open drawer
- Mini-player `onExpand` becomes toggle-drawer (prop renamed to reflect
  queue semantics; the ☰ Queue label is unchanged).
- While open, content screens receive `inputLocked` (existing prop) so their
  keyboard handlers freeze; Search is blurred on open so typing cannot leak
  into the drawer.
- Opening the editor/quit prompt, tab switches, and any nav dispatch close
  the drawer. The drawer auto-closes when the queue becomes empty.
- Footer hint appendage changes from `v player` to `v queue`.

### Sizing and budgets

- Drawer height = content-box height (absolute top/bottom 0). Visible entry
  count = drawer height minus header/spacer/footer rows, using the same
  `height − chrome − extraChrome` accounting as the Player
  (`useExtraChromeRows`: mini-bar 5 incl. padding, banner 1). No screen
  budget changes: the drawer overlays, it does not consume layout space.
- At narrow widths the minimum 28 cols simply covers more of the screen;
  the minibar and header remain reachable.

## Edge cases

- **Empty queue:** drawer cannot open (mini-bar hidden, `v` gated on
  `queueLength > 0`); emptying the queue while open auto-closes.
- **Remove playing entry:** existing playback semantics apply (auto-advance /
  stop); the drawer's cursor-follow effect re-syncs to the new current.
- **Playback error while open:** unchanged surfacing (mini-bar status,
  toasts); the drawer does not add error UI.
- **Quit prompt:** opening it closes the drawer; drawer cannot open while
  the quit prompt is up (existing lock gate).
- **Settings editor / picker:** locked input gates `v` exactly as it gates
  global transport today; opening a text editor closes the drawer.
- **Mouse:** ✕ chip and ☰ Queue toggle close/open; mini-bar transport
  buttons remain clickable while open (cursor follows the new current).

## Non-goals

- Dimming/backdrop over the underlying screen (v1: content is simply covered
  on the right).
- Click-outside-to-close (mini-bar/header remain visible; ✕/Esc/`v` suffice).
- Retiring or altering the full-screen Player or its standalone queue panel.
- Any `PlaybackService` changes — the drawer reuses
  `playQueueIndex` / `removeFromQueue` / `moveQueueEntry` as-is.

## Testing

- `QueuePanel` render: current/cursor/watched markers, mixed-title labels,
  windowing (extracted behavior, existing Player tests must keep passing).
- `QueueDrawer` render: header with position + ✕ Close chip; entry order;
  cursor starts on the playing entry.
- Drawer keys: arrows/j/k move cursor; Enter plays and stays (spy:
  `playQueueIndex` called, drawer still open, current marker moves);
  `x` removes; `K`/`J` move; `n`/`N` swallowed; `p` still pauses; `Esc`
  closes without navigating back (underlying Details still current after).
- Mouse: ✕ click closes; ☰ Queue click toggles open/closed.
- App-level: open over Details preserves underlying screen after close;
  play-from-Details still opens the full Player; `v` on the Player still
  collapses; tab switch closes the drawer; 80×24 frame shows drawer +
  mini-bar with no row overflow; footer hint reads `v queue`.
- Full gate: `bun test` + `bun run typecheck`.
