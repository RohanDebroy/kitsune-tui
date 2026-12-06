# Settings UI redesign + download directory editor — design

Date: 2026-12-07
Status: design approved in chat 2026-12-07; written-spec review pending.
Supersedes: flat Settings list layout (rows added incrementally since Phase 2/5/7).

## 1. Context (current state)

- `SettingsScreen` (`apps/tui/src/ui/screens.tsx`) renders one flat actionable
  list: the `SETTINGS_ROWS` settings (Autoplay next, Mark watched at, Image
  mode — "Show banner" was retired in the details-review fix batch), one
  toggle row per Home shelf, and two cache-clear actions. `↑↓` moves (wrapping),
  `←→`/enter/space cycle or toggle, `K/J` reorders shelf rows. Every change
  persists immediately via `SettingsRepo.set`.
- `downloadDir` already exists end-to-end in storage (default
  `~/Videos/anime`, sanitized non-empty string) and `DownloadService` reads it
  live (`settings.get().downloadDir`) at enqueue/path-computation time, with
  `~/` expansion (`expandHome`, private to `downloads.ts`) and recursive
  `mkdir` at enqueue. The UI only shows it as a static text line.
- `cacheLimitMb` exists in storage (default 500) with no UI row.
- The quit prompt in `App.tsx` establishes the overlay + `inputLocked` pattern
  this design reuses for the path editor and picker lockout.

## 2. Goals / non-goals

Goals:

1. Settings organized into labeled sections (user picked grouped-list layout
   "A" over a categories+detail-pane layout in the visual companion).
2. Download directory editable in the UI: native macOS Finder folder picker
   when available, portable text-overlay editor otherwise/always on demand.
3. Cache limit editable in the UI.

Non-goals:

- Two-pane category layout (rejected option B).
- Moving or renaming already-downloaded files when the directory changes.
  Download rows store absolute paths, so existing downloads keep playing from
  the old location; only new downloads use the new directory.
- Native pickers on Linux/Windows (text overlay is the fallback there).
- Storage schema changes — `downloadDir`/`cacheLimitMb` already exist.

## 3. Layout

One column, section headers (dim, letter-spaced, non-selectable) interleaved
with actionable rows. Each row: focus marker (`▶` when focused), label left,
value right-aligned; the focused row gets the standard `#1d3350` wash used by
other screens. Selection state indexes actionable rows only (headers never
selected), preserving today's wrap-around `↑↓` model.

| Section | Row | Value | Interaction (unchanged rows behave as today) |
|---|---|---|---|
| PLAYBACK | Autoplay next | `on`/`off` | `←→`/enter/space toggle |
| | Mark watched at | `80%..100%` | cycle `[80,85,90,95,100]` |
| IMAGES | Image mode | mode string | cycle `IMAGE_MODES` |
| | Clear image cache | current size `N.N MB` | enter/right/space/left clears (existing apply behavior) |
| DOWNLOADS | Download directory | current path | enter/space → picker-or-overlay; `e` → text overlay (see §4). `←→` are no-ops on this row |
| | Cache limit | `N MB` | `←→`/enter cycle presets (see §5) |
| HOME SHELVES | one row per shelf | `on`/`off` | toggle; `K/J` reorder (existing) |
| MAINTENANCE | Clear feed cache | _(empty)_ | enter/right/space/left clears (existing) |

Footer hint for the Settings tab updates to mention directory editing, e.g.
`↑↓ choose · ←→/enter change · enter on directory: browse · e: edit path · K/J reorder shelves`.
The `?` help overlay text is checked and updated if it lists Settings keys.

Long paths: the Download directory value truncates from the left with `…` to
fit the row width (full path is visible in the editor/picker).

## 4. Download directory editing

### 4.1 Entry points (row focused)

- **enter/space** → hybrid open:
  1. If a `pickDirectory` function was injected (macOS wiring, §6), open the
     native picker starting at the tilde-expanded current directory.
     - User picks a folder → validate + save (§4.3); validation failure shows
       an error on the Settings status line and saves nothing.
     - User cancels the panel → return to the list, nothing changes, and the
       text overlay does **not** open.
     - Picker unavailable/errors (spawn failure, non-macOS) → fall through to
       the text overlay prefilled with the current raw setting value.
  2. No picker injected → text overlay directly.
- **`e`** → text overlay directly (picker skipped).

While the picker is open or the overlay is editing, the screen's normal
keyboard handling is gated off (local equivalent of `inputLocked`: keyboard
input goes only to the editor; stray keys cannot cycle settings behind it).

### 4.2 Text overlay editor

Centered bordered panel over the dimmed Settings list (same pattern as the
quit prompt):

- Title: `Download directory`
- One-line input showing the value with a visible text cursor.
- Hint line: `~ expands to your home directory · folder is created if missing`
- Error line (red) when validation fails; editing continues.

Keys while editing: printable characters insert at the cursor; `backspace`
deletes left; `←`/`→` move the cursor; `home`/`end` jump to the ends
(`delete` forward-delete supported where the key event provides it);
`enter` validates + saves (§4.3) and closes on success; `esc` closes without
saving. On validation failure the overlay stays open with the error shown.

### 4.3 Validation + save (shared by picker and text paths)

Given a candidate path string:

1. Trim whitespace. Empty → error `Path is empty.`
2. Expand a leading `~` or `~/` (existing `expandHome` semantics; extract/share it
   instead of duplicating — it currently lives privately in
   `services/downloads.ts`).
3. Reject non-absolute results with error `Use an absolute path or ~/…`.
4. `mkdirSync(expanded, { recursive: true })`; also fail if the existing path
   is a file. Any failure → error `Could not create folder: <message>`,
   nothing persisted.
5. Persist expanded absolute path via `settings.set({ downloadDir })`, notify
   `onChanged`, show status line `Download directory: <path>`, close editor.

Picker results arrive absolute; they go through the same steps (a trailing
slash from the panel is normalized away except for the filesystem root).

## 5. Cache limit row

`←→`/enter/space cycles presets `[100, 250, 500, 1000, 2000]` MB with wrap,
displayed as `N MB`. If the stored value is not a preset, cycling first snaps
to the nearest preset (ties to the lower preset) and then applies the step.
Persistence is immediate, like every other row; `ImageService` enforcement
behavior is unchanged.

## 6. Native picker wiring

New `services/picker.ts`:

```ts
export type DirectoryPicker = (initialDir: string) => Promise<string | null>;
export function createMacDirectoryPicker(): DirectoryPicker | undefined;
```

- Returns a picker only on `darwin`; `main.tsx` constructs it there and passes
  it through `AppServices` as optional `pickDirectory`. `SettingsScreen`
  receives it as a prop from `App`. Tests inject stubs; absence means
  text-overlay-only.
- Implementation launches `osascript -l JavaScript` with a JXA snippet using
  `NSOpenPanel` (`canChooseDirectories=true`, `canChooseFiles=false`,
  `allowsMultipleSelection=false`, `canCreateDirectories=true`,
  `directoryURL` = initial dir, prompt `Choose download directory`). The
  script prints the chosen POSIX path, or nothing on cancel.
- Result mapping: non-empty stdout → path; empty stdout (cancel) → `null`;
  spawn/non-zero exit → throw (caller falls back to the overlay).
- Known manual-verification item: in Ghostty, confirm the panel appears,
  starts at the current directory, focus returns to the TUI afterwards, and
  a redraw happens cleanly (headless capture cannot verify GUI behavior).

## 7. Testing

Render/integration tests (temp DBs, `testRender`, existing patterns):

- Settings sections render in order with current values (incl. Cache limit
  `500 MB` and the download path); no "Show banner" (already pinned).
- Cache limit cycles presets with `←→` and persists; off-preset stored value
  snaps per §5.
- `e` opens the overlay prefilled; typing + enter saves (fake picker absent),
  value row updates, settings repo contains the expanded absolute path and
  the folder exists on disk.
- `esc` in the overlay cancels without persisting.
- Validation: empty and relative paths show errors and persist nothing.
- Picker stub success → saved without overlay; stub cancel (`null`) → no
  overlay, nothing saved; stub throw → overlay opens.
- Existing behaviors keep passing: shelf toggles + `K/J` reorder at the new
  row indices, both cache-clear actions, status-line messages.

Full gate per repo convention: `bun test && bun run typecheck`.

## 8. Docs

- README: Settings/keyboard notes updated for the grouped layout, directory
  picker/editor keys, and cache-limit row (implementation PR).
