# Home List + Preview — Design

Date: 2026-12-07 · Branch: `home-list-preview` (exploratory — user may revert after seeing it live)
Parent spec: `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§3.1 Home)
Supersedes layout portions of `2026-12-06-homepage-redesign-design.md` (hero panel, shelf cards, dividers, fixed sizes, hero dedupe).

Context: after the 2026-12-06 "faithful streaming" redesign, user feedback (screenshots): hero panel still felt empty/flat at ultrawide, shelf card blocks too tall (only ~2 shelves per screen), and hero title duplicated across shelves. User asked for a different layout *mechanism* and picked **list + preview pane** from mockups, explicitly as a revertible branch experiment.

## Approved design (2026-12-07)

### Structure
Two columns inside the existing App chrome (header/footer rules unchanged):
- **Left: grouped list** (flexible width). Sections in existing shelf order (Continue Watching, New Episodes, My Watchlist, feed shelves — enabled-only, same composition rules). Section header row (dim text), then one 3-row block per title:
  - Left: 4×3-cell thumb (poster scaled down, or placeholder).
  - Right stack: line 1 title (1-line ellipsis; focused = white + bold + `▶` prefix, unfocused dim), line 2 meta (`[EP badge] · kind` or `[EP badge] · 68%`), line 3 progress bar glyphs (Continue Watching only; blank otherwise — uniform 3-row blocks keep alignment).
  - Focused row: full-width background wash (`#1d3350`-class) — in a 1-item-per-row list the wash reads as a selection bar, unlike the old card wash.
- **Right: preview pane** (~34 cells wide, hidden below 90-column terminals → list full width):
  - Poster 24×18 cells (2:3) top.
  - Title bold white (1 line ellipsis), meta (EP · year · kind · genres truncated), synopsis ≤3 lines (wrapLines), progress bar + pct + resume label for CW items, actions hint line (`enter play · i info · a watchlist`).
  - Updates on focus change (Poster/ImageService existing debounce/placeholder behavior).
  - Pane separated from list by spacing (gap 2), no border (flat terminal-native) — or hairline vertical divider? Use gap only (mockup A used gap).

### Navigation model (replaces 2D shelf model)
- Single linear list of items (section headers are non-focusable rows in the flow).
- ↑/k, ↓/j: move item focus by one (clamped at ends).
- ←/h, →/l: jump to previous/next section's first item.
- g/G: first/last item. PgUp/PgDn: ∓10 items.
- Enter: play focused item (same per-shelf rules: playableId if set else next-unwatched). i: Details. a: watchlist toggle (any item; toast feedback existing). d: guidance toast (existing). esc: back (existing App handling).
- Initial focus: hero pick's row — prefer its Continue Watching row if present, else its New Episodes row, else first feed shelf top item, else first item. (Hero pick logic unchanged; mapping pick → row new.)
- Windowing: list rows windowed around focus (existing `windowedSlice` over flattened item rows incl. headers counted as rows). Section headers always render for sections intersecting the window (compute from slice).

### Dedupe revert
Remove the hero-dedupe filter added in `2723433`: shelves render as composed. Same title in CW + NE = two rows with different episode actions (resume vs newest) — informative, not redundant, at 1-row cost. Hero panel gone, so no triple-display.

### Data changes (minimal)
- `ShelfCard.progressLabel: string | null` — e.g. `"12:34 / 24:10"` for CW items (from `positionSec`/`duration` in `#continueCards`), else null. Preview pane shows it when present.
- Everything else in `HomeService` unchanged.

### Small terminals
- Width < 90: preview pane hidden, list full width (rows gain title width).
- Height: rows are 3-high blocks; any height ≥ ~12 works via windowing. No size scaling needed (no hero panel).

### Testing
- Rewrite `home-render` cases for list model: initial focus = hero row (marker line), ↑↓ movement incl. section crossing, ←/→ section jumps, g/G, PgUp/Dn, Enter plays correct episode per section, i/a behaviors, preview pane content (poster request, title/meta/synopsis/progress), <90-col no-preview, dedupe-revert (hero title present in CW).
- `home-service` tests: dedupe test inverted (hero title present in shelves), progressLabel populated for CW.
- App-level: cockpit sanity at 80×24 (first item + header visible, footer intact).
- Live smoke: PTY ground truth (launch → navigate → Enter plays mpv → quit clean).

### Revert plan
Branch is disposable: `git branch -D home-list-preview` restores shelf-card homepage (still on main). No schema changes; settings untouched.
