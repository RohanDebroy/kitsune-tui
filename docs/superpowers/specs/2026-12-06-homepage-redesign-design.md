# Homepage Redesign — Design

Date: 2026-12-06 · Branch: `homepage-redesign`
Parent spec: `docs/superpowers/specs/2026-12-06-tui-stream-design.md` (§3.1 Home)
User decisions (2026-12-06 brainstorm, with browser mockups):
- Direction: **A — Faithful streaming** (the original §3.1 mockup: big hero, large 2:3 portrait cards).
- Hero: **poster-right panel** (text left, poster right, synopsis line).
- Card scale: **fixed** (not terminal-fitted), with a short-terminal shrink floor (below).
- Focus: **brighten + ▶ marker** (no wash/ring).
- Border treatment: **dividers** — hairline rules between sections/shelves, header/footer rules; cards borderless.
- Layout: **bento-inspired hybrid** — hero is the feature tile; Continue Watching cards run one tier larger than feed shelves. Full bento rejected (2D focus movement + variable-height windowing + poster cropping fight terminal constraints).
- `posterSize` setting: **retired** (one fixed size; Settings row removed).

Context: Phase 4 shipped Home text-first (pre-images) and Phase 5 dropped posters into those proportions without revisiting layout. Result (user screenshot 2026-12-06): stubby non-2:3 posters, titles wrapping to 2–3 ragged lines, cramped hero with misaligned title, `▲ N shelves above` scaffolding lines eating rows, shelf titles misaligned with cards, bottom half of tall terminals empty. Data/behavior (hero pick, shelves, windowing, keys) were sound; proportions/chrome were not. This pass is layout-only: `HomeService` data flow, navigation model, and key handling are unchanged.

## Layout frame

- App chrome gains framing: header row gets a bottom rule, footer row a top rule (border-box sides on the existing header/footer boxes).
- Home content inset: 2 cells left/right padding so hero panel, shelf titles, and cards share one left edge (fixes the title/card misalignment in the screenshot).
- Vertical rhythm: hero panel, then for each shelf: divider row (see below) + header row + card row. One blank row between hero and first shelf.

## Hero panel

- Bordered panel (`border`, single style), poster on the **right**: up to **15×11 cells** (true 2:3 at ~1:2 cell ratio; user feedback 2026-12-07: smaller hero, text vertically centered with spacing and bold title). Text block left:
  - Title, 1 line, ellipsis beyond panel width.
  - Meta line: `EP{label} · {year} · {kind} · {genres…}` truncated to one line. The old `[103]`-style badge suffix goes away; year shown when known.
  - Synopsis: up to 2 lines when the title has one (feed titles may lack it → omitted), dimmed.
  - Actions: `▶ Play EP{label}` as a high-contrast segment (background-filled text), then `+ Watchlist (a)` / `✓ Watchlist (a removes)` and `i info` in muted text.
- Focused state = hero focused (effShelf −1): normal border/text colors. Unfocused (a shelf focused): border dimmed, title/meta/actions dimmed — focus unambiguous at a glance.
- No hero (no candidate): shelves start at the top with the same inset/spacing (existing behavior).

## Shelves

- Header row per shelf: `{Title} · {cardCount}`; focused shelf title bright white, others dimmed (`#8b98a9`-class fg).
  - Inline scroll hints replace the standalone scaffolding lines: `↑ more above` appended on the **first visible** shelf header when scrolled down; `↓ more shelves` on the **last visible** shelf header when more exist below.
- Divider: hairline row (`─` repeated to content width, dim) rendered **between** shelf blocks (not above the first shelf; hero-to-first-shelf separation is the blank row). Windowing indicators disappear as separate lines.
- Horizontal overflow: existing right-edge `›` marker kept when cards remain to the right.
- Windowing (which shelves/cards render) unchanged in spirit: shelves windowed around focus by computed block heights; cards windowed by width. Block heights now derive from the new card geometry (below), so tall terminals show more shelves and short ones degrade via the scale floor.

## Cards

Fixed sizes (poster cells; display ratio 2:3 given ~1:2 terminal cells):

| Shelf kind | Poster | Title | Meta | Progress |
|---|---|---|---|---|
| Feed / local (new-episodes, watchlist, feeds) | 16×12 | 1 line, ellipsis at 16 | `EP badge` + kind | — |
| Continue Watching (hybrid tier) | 18×14 | 1 line, ellipsis at 18 | `EP badge` + pct | full-width bar row (`█`/`░` glyphs, 18 cells) |

- Title is always exactly one line (truncated with `…`) — shelf rows align regardless of title length (fixes the ragged screenshot shelves).
- `posterSize` setting retired: Settings row removed (`SETTINGS_ROWS`, `cycleSetting`, `formatRow` lose the case); `HomeScreen` loses the `posterSize` prop; App stops passing it. Never-read stored JSON key is tolerated by the existing defaults-merge in `SettingsRepo.get` (verify in plan; if the merge is strict, drop the field there too).
- Poster component sizing: `Poster` already takes width/height — feed the new cell sizes; placeholder behavior unchanged.

## Short-terminal adaptation

Fixed sizes assume ≥~36 rows. Below that, poster dimensions scale down proportionally so hero + ≥1 shelf never clip at 80×24:

- Card scale: `s = clamp((height − 10) / 26, 0.6, 1)` (ceil rounding), floors 12×9 for both tiers (Continue Watching tiering kicks in ≥30 rows).
- Hero height is derived from the worst shelf block so `heroPanel + worstShelfBlock + heroGap ≤ height − 4` at every height (hero yields before shelf content clips; clamp [3, 15] poster rows).
- Above the threshold everything is exactly the fixed sizes. (User-approved trade-off: pure-fixed was offered and declined in favor of no-clipping at 24 rows.)

## Focus & dimming

- Focused card: `▶ ` marker prefixing the (bright white) title; meta brightens too.
- Unfocused cards (focused shelf): title/meta in dim fg (`#8b98a9` class).
- Cards in unfocused shelves: further dimmed text (same dim fg; posters unaffected — art is art).
- Focused shelf header bright; unfocused headers dim. Hero dims as described. No background washes, no rings.

Colors use OpenTUI `fg` on `<text>` (verified prop name) and `borderColor` on boxes; exact hexes picked to match the existing header health-dot palette family (`#3fb68b` green etc.) — implementation detail, not spec'd values, but keep the dim/bright pairing consistent.

## Behavior preserved

Keyboard model (↑↓ shelves incl. hero, ←→/hjkl cards, `g`/`G`, Enter play / `i` info / `a` watchlist / `d` toast), hero pick rules, shelf windowing reachability, loading/empty states, feed refresh, image placeholders/debounce — all unchanged. `HomeService` untouched except possibly exposing hero `synopsis`/`year` if not already on `HeroPick` (check in plan; TitleRow has both).

## Testing

- Update `home-render`/`app-render` expectations: hero panel lines (title/meta/actions, synopsis present/absent), shelf header format (`· count`, inline hints, no scaffolding lines), card geometry (poster dims via stub ImageService requests or frame shape), 1-line titles, CW bar row, focus dimming/marker, retired posterSize (Settings rows, stored-JSON tolerance), 80×24 no-clip (hero + first shelf labels visible; last-card reachability via `G` preserved).
- New unit pins where pure: size derivation (fixed + short-terminal scale/floors) as a small pure helper in `screens.tsx` or `home.ts` UI-adjacent module — test the formula directly.
- Live smoke at the end: PTY ground-truth (DB/process) + a Ghostty screenshot if the session permits (screen-capture permission was denied in the Phase 7 batch — if still denied, the user verifies visually; kitty posters demonstrably render per the 2026-12-06 screenshot).

## Deferred (unchanged)

- Full bento grid (rejected above), banner-backdrop hero (poster-right chosen; banner art optional future), posterSize setting (retired), Gallery/Characters/Trailer + MAL/AniList (spec §1).
