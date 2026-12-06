# Settings UI Redesign + Download Directory Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reorganize Settings into grouped sections, add a Cache limit row, and make the download directory editable via a native macOS Finder picker with a portable text-overlay fallback.

**Architecture:** Pure helpers first (`expandHome`/`validateDownloadDir`, picker factory with injected process runner), then the grouped `SettingsScreen` layout + cache-limit cycling, then the overlay editor + picker integration in the screen, then App/main wiring. No storage schema changes.

**Tech Stack:** TypeScript, Bun test + `@opentui/react` test renderer, `node:child_process` (`osascript` on darwin), SQLite settings repo (existing).

**Spec:** `docs/superpowers/specs/2026-12-07-settings-ui-design.md`

## Global Constraints

- Work on branch `settings-ui` cut from `main`; one commit per task; whole-branch review before merge (session pattern).
- Section order is fixed: PLAYBACK, IMAGES, DOWNLOADS, HOME SHELVES, MAINTENANCE (spec §3).
- Cache-limit presets are exactly `[100, 250, 500, 1000, 2000]` MB; off-preset values snap to nearest preset (ties to the lower), then step (spec §5).
- Picker outcomes are three distinct cases: path → validate+save; `null` (user cancel) → nothing happens, no overlay; throw (unavailable/error) → text overlay opens (spec §4.1).
- `e` on the Download directory row always opens the text overlay; `←`/`→` on that row are no-ops.
- Exact user-facing strings: errors `Path is empty.`, `Use an absolute path or ~/…`, ``Could not create folder: <message>``; success status `Download directory: <path>`; overlay hint `~ expands to your home directory · folder is created if missing`.
- Changing the directory never moves existing downloaded files; no schema/migration changes.
- Gate for every task: focused tests pass; final gate `bun test && bun run typecheck` (see repo `package.json` scripts).

## Review Focus

1. **Picker cancel misclassified as error** — expected: deliberately cancelling the Finder panel returns silently to the list; an unexpected overlay popping up is the bug. (Task 2 cancel mapping + Task 4 null test.)
2. **Keys leaking into the TUI while the native panel is focused** — expected: typing/clicking in the dialog never cycles a setting behind it; after the panel closes the TUI redraws cleanly. (Task 4 input gate; Task 5 manual Ghostty check — not headless-verifiable.)
3. **Empty/relative typed path saved anyway** — expected: error in the overlay, previous directory still in effect for downloads. (Task 1 validation tests + Task 4 overlay tests.)
4. **Off-preset `cacheLimitMb` (e.g. 750 hand-edited in DB) cycling confusingly** — expected: right → 1000, left → 250 (snap-to-nearest-then-step). (Task 3 test.)
5. **Shelf `K/J` reorder targeting the wrong row after regrouping** — expected: navigation counts in App tests updated to the new actionable order and reorder still follows the moved shelf. (Task 3 app-render updates.)

---

### Task 1: Shared `expandHome` + `validateDownloadDir`

**Files:**
- Create: `apps/tui/src/services/downloadDir.ts`
- Modify: `apps/tui/src/services/downloads.ts` (delete local `expandHome` at lines 70–72; import from `./downloadDir`)
- Test: `apps/tui/test/download-dir.test.ts` (new)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `expandHome(p: string): string` — `"~"` → `homedir()`, `"~/x"` → `join(homedir(), "x")`, otherwise unchanged (moved verbatim from `downloads.ts:70-72`).
  - `type DownloadDirValidation = { ok: true; path: string } | { ok: false; error: string }`
  - `validateDownloadDir(candidate: string): DownloadDirValidation` — spec §4.3 steps 1–5 without persistence: trim → empty error `Path is empty.` → `expandHome` → strip trailing slashes (except root `/`) → non-absolute error `Use an absolute path or ~/…` → `mkdirSync(path, { recursive: true })` + `statSync(...).isDirectory()` check → `Could not create folder: <message>` on any failure → `{ ok: true, path }`.

- [ ] **Step 1: Write the failing tests**

In `apps/tui/test/download-dir.test.ts` (temp dirs via `mkdtempSync(join(tmpdir(), ...))` as in other tests):
- `expandHome expands ~ and ~/x, leaves other paths untouched`
- `validateDownloadDir rejects empty and whitespace-only input` (error contains `Path is empty.`)
- `validateDownloadDir rejects relative paths` (error contains `absolute`)
- `validateDownloadDir creates a nested absolute directory and normalizes the trailing slash` (input `${tmp}/a/b/` → `{ ok: true, path: ${tmp}/a/b }`, dir exists)
- `validateDownloadDir rejects a path that is an existing file` (error contains `Could not create folder:`)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/download-dir.test.ts`
Expected: FAIL (module `./downloadDir` not found / exports missing).

- [ ] **Step 3: Implement `downloadDir.ts` and rewire `downloads.ts`**

Create the module with the two exports above (`node:os` `homedir`, `node:path` `join`, `node:fs` `mkdirSync`/`statSync`). In `downloads.ts`, delete the local `expandHome` (lines 70–72) and add the import; its two call sites (~lines 395, 523) stay unchanged.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/download-dir.test.ts apps/tui/test/downloads-service.test.ts`
Expected: PASS (helper tests + download service regression).

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/services/downloadDir.ts apps/tui/src/services/downloads.ts apps/tui/test/download-dir.test.ts
git commit -m "refactor(tui): shared expandHome + download-dir validation helper"
```

### Task 2: macOS directory picker service

**Files:**
- Create: `apps/tui/src/services/picker.ts`
- Test: `apps/tui/test/picker.test.ts` (new)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type DirectoryPicker = (initialDir: string) => Promise<string | null>` — resolves the picked absolute path, `null` on user cancel, rejects on unavailable/error.
  - `type PickerRunner = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>` — injectable process runner for tests; default implementation wraps `execFile` from `node:child_process` and rejects with an `Error` carrying `.stderr` when available.
  - `createDirectoryPicker(platform: string, run?: PickerRunner): DirectoryPicker | undefined` — returns `undefined` unless `platform === "darwin"`.
  - Picker command (exact): `osascript -e 'POSIX path of (choose folder with prompt "Choose download directory" default location (POSIX file "<initialDir>" as alias))'`; when `initialDir` is empty, omit the ` default location …` clause. Escape `\` and `"` in `initialDir` before interpolating.
  - Cancel mapping: runner rejection whose stderr/message matches `/-128|User canceled/i` → resolve `null`; empty/whitespace stdout → `null`; other rejections propagate.

- [ ] **Step 1: Write the failing tests**

In `apps/tui/test/picker.test.ts` with fake runners (no real `osascript`):
- `createDirectoryPicker returns undefined off darwin` (`"linux"`, `"win32"`)
- `picker resolves the trimmed stdout path and targets osascript choose folder` (fake runner captures args: `args[0] === "-e"`, script contains `choose folder`; returns `{ stdout: "/tmp/picked\n" }` → `"/tmp/picked"`)
- `picker resolves null on whitespace stdout` (user closed without a path)
- `picker resolves null when the user cancels (-128)` (fake runner rejects with `Object.assign(new Error("exit 1"), { stderr: "User canceled. (-128)" })`)
- `picker rejects on generic runner failure` (fake runner rejects `Error("spawn osascript ENOENT")` → `await expect(...).rejects.toThrow("ENOENT")`)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/picker.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `picker.ts`**

Per the interface contract above. The default runner: promisified `execFile(file, args)` resolving `{ stdout, stderr }` (coerce to strings) and rejecting with the original error augmented with `stderr` when present.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/picker.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/services/picker.ts apps/tui/test/picker.test.ts
git commit -m "feat(tui): macOS folder picker service with injected runner"
```

### Task 3: Grouped Settings layout + cache-limit row

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (`SettingsScreen`, `SETTINGS_ROWS`, `cycleSetting`, `formatRow` — currently ~lines 829–975)
- Create: `apps/tui/test/settings-render.test.tsx` (direct `SettingsScreen` render tests on a temp DB, pattern from `details-render.test.tsx` seeded helper)
- Modify: `apps/tui/test/app-render.test.tsx` (Settings navigation counts in the `K/J reorder` test ~line 658; section presence assertions near line 137)

**Interfaces:**
- Consumes: `SettingsRepo`, `ShelfLayoutRepo`, `ImageService`, `FeedCacheRepo` (existing `SettingsScreen` props).
- Produces:
  - `export const CACHE_LIMIT_PRESETS_MB = [100, 250, 500, 1000, 2000]`
  - `export function cycleCacheLimitMb(current: number, dir: 1 | -1): number` — nearest-preset snap (ties to lower), then step with wrap.
  - `SettingsRowKey` gains `"cacheLimitMb"`; `SETTINGS_ROWS` gains `{ key: "cacheLimitMb", label: "Cache limit" }`; `cycleSetting` case returns `{ cacheLimitMb: cycleCacheLimitMb(...) }`; `formatRow` case returns `` `${settings.cacheLimitMb} MB` ``.
  - Rendered sections in order PLAYBACK / IMAGES / DOWNLOADS / HOME SHELVES / MAINTENANCE with rows per spec §3 table. Actionable-row model unchanged (headers not selectable); the Download directory row (key `"__downloadDir"`, value = current `downloadDir`, left-truncated with `…` to one line via `useTerminalDimensions`) renders in DOWNLOADS but is inert in this task (enter/`e` handled in Task 4). Focused row gets `backgroundColor="#1d3350"` wash; rows laid out label-left/value-right via flex (`marginLeft: "auto"` equivalent) — mirror existing row-box patterns in `screens.tsx`.

- [ ] **Step 1: Write the failing tests**

In `apps/tui/test/settings-render.test.tsx` (render `SettingsScreen` directly with temp-DB repos; seeded `downloadDir` = a long temp path):
- `settings sections render in order with cache limit and download directory`
  (assert `PLAYBACK` < `IMAGES` < `DOWNLOADS` < `HOME SHELVES` < `MAINTENANCE` by `indexOf` in the frame; contains `Cache limit`, `500 MB`, `Download directory`)
- `cache limit cycles presets and persists` (focus Cache limit row, `pressArrow("right")` → repo `cacheLimitMb === 1000`, frame contains `1000 MB`)
- `cache limit snaps off-preset values to nearest then steps` (seed repo `cacheLimitMb = 750`; right → `1000`; re-seed 750, left → `250`) — via exported `cycleCacheLimitMb(750, 1) === 1000` / `(750, -1) === 250` unit assertions plus one render check.
- `long download directory truncates to one line` (frame has exactly one line containing `…` for the path and the following `Cache limit` row still renders on its own line)

Also update `app-render.test.tsx` expectations for the new row order (down-counts in the `K/J reorder` test: pre-shelf actionable rows become 6 — autoplay, watched, image mode, clear image cache, download directory, cache limit — so first-shelf downs = 6 and the final-row downs recompute from the followed selection; verify by running).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/settings-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: FAIL (no sections/cache-limit row; old navigation counts fail).

- [ ] **Step 3: Implement grouped layout + cache-limit cycling**

Restructure `SettingsScreen` render around a sections array
(`{ title, rows: { key, label, value }[] }` built from existing `formatAny`
logic plus the new rows), keeping `rows` flattened for selection/`apply` and
`K/J` behavior byte-identical. Add the `cacheLimitMb` cycle/format plumbing
per Interfaces. The download-dir row's `apply` returns early (no-op) this
task (Task 4 wires its real behavior); likewise `e` does nothing yet.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/settings-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/screens.tsx apps/tui/test/settings-render.test.tsx apps/tui/test/app-render.test.tsx
git commit -m "feat(tui): grouped settings sections + cache limit row"
```

### Task 4: Download-directory editor (overlay + picker integration)

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (`SettingsScreen` only)
- Test: `apps/tui/test/settings-render.test.tsx` (add cases)

**Interfaces:**
- Consumes: `validateDownloadDir` (Task 1), `type DirectoryPicker` (Task 2).
- Produces: `SettingsScreen` prop `pickDirectory?: DirectoryPicker` (optional; absent = text-overlay only). No other exported surface changes.

Behavior (spec §4): keyboard gate order inside `SettingsScreen`'s `useKeyboard` — `props.inputLocked` → picker-open (ignore all keys) → overlay-editing (editor keys) → existing logic. Editor state: `{ draft: string; cursor: number; error: string | null } | null`; picker state: boolean. `apply(1)` on `__downloadDir` (enter/space/right) runs the hybrid open; `apply(-1)` on it is a no-op; key `e` on it opens the overlay directly. Hybrid open: if `props.pickDirectory`, set picker-open, `await pickDirectory(expandHome(values.downloadDir))` → path ? `saveCandidate(path, "picker")` : (null ? nothing : —) ; on throw → open overlay prefilled with the raw current `values.downloadDir`. `saveCandidate`: `validateDownloadDir`; ok → `settings.set({ downloadDir })`, `setValues`, `props.onChanged`, status line `` `Download directory: ${path}` ``, close editor; fail → overlay: set editor error, stay open; picker: status line shows the error. Overlay keys: printable insert (`key.sequence` single char, no ctrl/meta), `backspace`, `delete`, `left`/`right`, `home`/`end`, `enter`/`return` save, `esc`/`escape` cancel. Overlay JSX: absolute-positioned bordered box (`position="absolute"`, `borderColor="#4f8ff7"`, `backgroundColor="#0d1420"`, width from `useTerminalDimensions`) mirroring the toast/quit-prompt patterns in `App.tsx`; title `Download directory`, input line with visible cursor (segment the draft around `cursor`), exact hint string from Global Constraints, error line in `#d9534f` when present.

- [ ] **Step 1: Write the failing tests**

Append to `apps/tui/test/settings-render.test.tsx` (seed `downloadDir` to a temp dir path `tmp`):
- `e opens the overlay prefilled; typing and enter saves the new directory` (press `e` on the row → frame contains `folder is created if missing`; `typeText("/picked")`; `pressEnter()` → repo `downloadDir === tmp + "/picked"`, `existsSync` true, overlay gone)
- `esc cancels overlay editing without saving` (type junk, `pressEscape`/`pressKey("escape")` → repo unchanged, hint text gone)
- `empty path shows an error and saves nothing` (open, backspace out the draft via repeated `pressKey("backspace")`, enter → frame contains `Path is empty.`, repo unchanged)
- `relative path is rejected with an absolute-path error` (clear draft, type `relative/path`, enter → frame contains `absolute`, repo unchanged)
- `picker success saves without opening the overlay` (prop `pickDirectory = async () => tmp + "/from-picker"`; enter on row → repo saved, frame lacks `folder is created if missing`)
- `picker cancel (null) saves nothing and opens no overlay` (stub returns `null`; enter → repo unchanged, no hint text)
- `picker failure falls back to the text overlay` (stub throws; enter → hint text visible)
- `left/right on the download directory row do nothing` (repo unchanged, no overlay)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/settings-render.test.tsx`
Expected: FAIL (no editor/picker behavior).

- [ ] **Step 3: Implement editor + picker integration in `SettingsScreen`**

Per Interfaces above. Reuse the existing status-line state for save success/failure messages (rename local state only if needed for clarity; keep the rendered line position).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/settings-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/screens.tsx apps/tui/test/settings-render.test.tsx
git commit -m "feat(tui): download directory editor with native picker + text overlay"
```

### Task 5: App/main wiring, hint text, docs, final gate

**Files:**
- Modify: `apps/tui/src/ui/App.tsx` (`AppServices` gains `pickDirectory?: DirectoryPicker` imported from `../services/picker`; pass `pickDirectory={props.services.pickDirectory}` to `SettingsScreen` ~line 357; `FOOTER_HINTS.settings` becomes `↑↓ choose · ←→/enter change · enter on directory: browse · e: edit path · K/J reorder shelves`)
- Modify: `apps/tui/src/main.tsx` (`buildServices` return gains `pickDirectory: createDirectoryPicker(process.platform)`; `runTui` destructures and passes it into the `services` object ~line 144)
- Modify: `README.md` (keys table near the `K`/`J` Settings row ~line 36: add download-directory enter/`e` behavior; feature list near shelf-reorder/cache-clear lines ~53–54: add grouped settings + editable download directory)
- Test: `apps/tui/test/app-render.test.tsx` (footer hint + pass-through; extend `makeServices` to accept/override `pickDirectory`)

**Interfaces:**
- Consumes: `createDirectoryPicker` (Task 2), `SettingsScreen` prop (Task 4).
- Produces: `AppServices.pickDirectory?: DirectoryPicker` (optional so existing test factories keep compiling).

- [ ] **Step 1: Write the failing tests**

In `app-render.test.tsx`:
- Settings footer contains `edit path` (open Settings via `4`, assert frame contains `e: edit path`).
- Pass-through: `makeServices` with `pickDirectory` stub resolving a temp path; open Settings, navigate to Download directory row, press enter → `services.settings.get().downloadDir` equals the stub path.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/app-render.test.tsx`
Expected: FAIL (no footer text / no wiring).

- [ ] **Step 3: Implement wiring + hints + README**

Per Files above. Check `HelpOverlay` in `App.tsx` for Settings key lines and update only if it enumerates them.

- [ ] **Step 4: Run the full gate**

Run: `bun test && bun run typecheck`
Expected: PASS (all suites green, no type errors).

- [ ] **Step 5: Manual verification checklist (human, Ghostty — headless cannot verify)**

- [ ] On Settings, enter on Download directory opens the macOS folder panel at the current directory.
- [ ] Cancel returns quietly (no overlay, no change); choosing saves and the row shows the new path.
- [ ] Keys typed while the panel is open do not change any setting; TUI redraws cleanly after.
- [ ] `e` text overlay works when the picker is unavailable.

- [ ] **Step 6: Commit**

```bash
git add apps/tui/src/ui/App.tsx apps/tui/src/main.tsx apps/tui/test/app-render.test.tsx README.md
git commit -m "feat(tui): wire native directory picker through App; settings hints + docs"
```

Then: whole-branch review vs `main`, fix Critical/Important, present for merge (session pattern).

---

## Self-review notes

- Spec coverage: §3 layout → Task 3; §4 editor/validation → Tasks 1+4; §5 cache limit → Task 3; §6 picker/wiring → Tasks 2+5; §7 tests → in-task tests + Task 5 gate/manual; §8 docs → Task 5.
- The one behavior the spec leaves open (overlay dimming of the list beneath) is intentionally cosmetic: the plan specifies an opaque overlay box (quit-prompt pattern) without dimming.
