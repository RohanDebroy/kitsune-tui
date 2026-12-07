# Download Queue Single-Line Layout + Remove/Trash Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the Queue screen as single-line rows with right-aligned statuses, and add uniform per-row removal (`D` + confirmation prompt): done files move to Trash, in-progress jobs are cancelled, entries are deleted.

**Architecture:** Pure-fs volume-Trash helper first, then `DownloadRepo.deleteById` + `DownloadService.removeDownload` semantics per status, then the `QueueScreen` rewrite (single-line rows, prompt overlay, status line), then footer/docs/gate. No schema changes.

**Tech Stack:** TypeScript, Bun test + `@opentui/react` test renderer, `node:fs` rename/unlink, existing fake-downloader test harness.

**Spec:** `docs/superpowers/specs/2026-12-07-queue-remove-design.md`

## Global Constraints

- Work on branch `queue-remove` cut from current `settings-ui` HEAD (settings Task 5 still pending there; queue work stacks on it and merges after/with it per user direction at merge time).
- Confirmation prompt is **always** shown before removal, for every status (§4 templates):
  - done: `Move <Title> EP<label> to Trash?` + full file path line
  - queued/failed/cancelled: `Remove <Title> EP<label> from the queue?`
  - paused/downloading: `Cancel and remove <Title> EP<label> from the queue?`
  - confirm with `enter`, back out with `esc`; nothing happens on `esc`.
- Status texts (right-aligned, §3): downloading `⇣<pct>% · <done>/<total>` (or `downloading…` before the first live sample); queued `queued`; paused `⏸ paused <pct>%` (or `⏸ paused`); done `✓ done · p play`; failed `✗ <error first line> · r retry`; cancelled `✗ cancelled · r retry`.
- Success status lines: `Moved <Title> EP<label> to Trash`, `Removed <Title> EP<label> from queue`; trash failure keeps the entry and shows `Could not move file to Trash: <message>`.
- `c` (clearDone) semantics unchanged: bulk DB-entry deletion only, files untouched. `x` cancel unchanged (keeps entry as cancelled).
- Footer hint becomes: `↑↓ move · space pause/resume · x cancel · r retry · K/J reorder · D remove… · c clear · p play · esc back`.
- Gate per task: focused tests pass; final gate `bun test && bun run typecheck`.

## Review Focus

1. **Trash destination correctness** — a file on an external volume must land in that volume's `.Trashes/<uid>` (Finder-visible), and a name collision must never overwrite an existing Trash item (suffix ` 2`, ` 3`, …).
2. **Cancel race in remove** — a download that completes while being cancelled/removed must end trashed-and-entryless (or fully intact done), never a done row pointing at a missing file with no record.
3. **Accidental `D`+enter on a healthy download** — prompt wording must make the consequence obvious per status; `esc` must leave job, entry, and files untouched.
4. **80-column truncation** — long titles and long failed-error text stay on one line; the right-aligned status is never pushed off-screen.
5. **Trash failure keeps the row playable** — rename permission/volume errors surface as a status message with the entry (and local file) intact.

---

### Task 1: Volume-Trash helper

**Files:**
- Create: `apps/tui/src/services/trash.ts`
- Test: `apps/tui/test/trash.test.ts` (new)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `trashDirFor(filePath: string, home: string, uid: number): string` — pure: volume root is `/` unless `filePath` starts with `/Volumes/<name>/` (root `/Volumes/<name>`); returns `join(home, ".Trash")` for root `/`, else `join(root, ".Trashes", String(uid))`.
  - `moveToTrash(filePath: string, opts?: { platform?: string; home?: string; uid?: number }): Promise<string>` — darwin (default platform): `mkdirSync(trashDir, { recursive: true })`, pick a collision-free destination (`name`, `name 2.ext`, `name 3.ext`, … inserted before the final extension), `renameSync`, resolve destination. Missing source rejects (fs error propagates). Non-darwin: `unlinkSync` and resolve `""` (permanent-delete fallback, spec §6).

- [ ] **Step 1: Write the failing tests**

In `apps/tui/test/trash.test.ts` (temp dirs; injected `home` inside the temp tree so nothing touches the real `~/.Trash`):
- `trashDirFor maps home-volume and external-volume paths`
  (`trashDirFor("/Users/x/Videos/a.mkv", "/Users/x", 501) === "/Users/x/.Trash"`;
  `trashDirFor("/Volumes/EXT/v/a.mkv", "/Users/x", 501) === "/Volumes/EXT/.Trashes/501"`)
- `moveToTrash moves the file into ~/.Trash on darwin` (write file under temp home's `Videos/`, call with `{ platform: "darwin", home, uid: 501 }` → resolves `join(home, ".Trash", basename)`, source gone, content intact)
- `moveToTrash suffixes collisions instead of overwriting` (pre-create `.Trash/a.mkv` with sentinel content → resolves `a 2.mkv`, sentinel untouched)
- `moveToTrash rejects for a missing source file`
- `moveToTrash unlinks permanently off darwin` (`platform: "linux"` → resolves `""`, file gone)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/trash.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `trash.ts`**

Per Interfaces above (`node:fs` `mkdirSync`/`renameSync`/`unlinkSync`/`existsSync`, `node:path` `basename`/`dirname`/`extname`/`join`, `node:os` `homedir`). Extension split: `extname(name)` suffix stays after the collision counter (`a 2.mkv`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/trash.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/services/trash.ts apps/tui/test/trash.test.ts
git commit -m "feat(tui): volume-aware trash helper for downloaded files"
```

### Task 2: `deleteById` + `DownloadService.removeDownload`

**Files:**
- Modify: `packages/storage/src/downloads.ts` (add `deleteById` near `clearDone`, ~line 143)
- Modify: `apps/tui/src/services/downloads.ts` (dep `trashFile?`, field, `removeDownload`, partial-cleanup helper)
- Test: `apps/tui/test/downloads-service.test.ts` (extend `setup()` with injectable trash; add cases)

**Interfaces:**
- Consumes: `moveToTrash` (Task 1).
- Produces:
  - `DownloadRepo.deleteById(id: number): void` — `DELETE FROM downloads WHERE id = ?`.
  - Service dep `trashFile?: (path: string) => Promise<string>` (default: `(p) => moveToTrash(p)`), stored as `#trashFile`.
  - `type RemoveDownloadOutcome = { kind: "trashed"; path: string } | { kind: "removed" } | { kind: "not-found" }`
  - `removeDownload(id: number): Promise<RemoveDownloadOutcome>` — spec §5 exactly:
    - missing row → `{ kind: "not-found" }`
    - done: `path` null/missing file → delete entry → `{ kind: "removed" }`; file exists → `await #trashFile(path)` (throw propagates, entry kept) → delete entry → `{ kind: "trashed", path: <returned destination> }`
    - failed/cancelled: best-effort partial cleanup (below), delete entry → `removed`
    - queued: if a job is tracked, await `cancel(id)` first; best-effort partial cleanup; delete entry → `removed`
    - paused/downloading: capture tracked job's `templateBase` if present, `await cancel(id)`, re-read row: gone → `not-found`; now done → done branch above; otherwise best-effort partial cleanup (unlink every file in `dirname(templateBase)` whose name starts with `basename(templateBase)`, ignoring errors), delete entry → `removed`
    - `#emit()` after any deletion (and after cancel via existing paths).

- [ ] **Step 1: Write the failing tests**

Extend `setup()` in `downloads-service.test.ts` with `trashFile?: (path: string) => Promise<string>` passed into the `DownloadService` deps (fake: record calls, move into `join(dir, "trash", basename)`, return destination). Add cases (mirror existing enqueue/cancel test patterns in the same file for job setup):
- `removeDownload trashes a done file and deletes its entry` (seed done row + real file in the settings downloadDir; outcome `trashed`; file exists under fake trash dest; `downloads.get(id)` null … via `service.list()` empty; `service.localFileFor(playableId)` null)
- `removeDownload deletes the entry when the done file is already missing` (outcome `removed`, entry gone, trash fake not called)
- `removeDownload keeps the entry when trashing fails` (fake trash throws `Error("EXDEV")` → `rejects.toThrow("EXDEV")`, row still listed, file intact)
- `removeDownload deletes a queued entry` (repo-enqueued row, no job → `removed`, gone)
- `removeDownload deletes a failed entry` (repo row updated to failed → `removed`, gone)
- `removeDownload cancels a downloading job and deletes its entry` (mirror the existing cancel test's fake behavior: long-running download, remove mid-flight → entry gone, job signalled by fake, partial file(s) for the template removed from the download dir)
- `removeDownload trashes the file when the job completes during cancel` (extend `setup()` with an `onSignal` hook if needed: fake signal handler flips the row to done+path like a last-moment completion → outcome `trashed`, finished file in fake trash, entry gone)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/downloads-service.test.ts`
Expected: FAIL (`removeDownload is not a function` / outcome assertions).

- [ ] **Step 3: Implement `deleteById` + `removeDownload`**

Per Interfaces above. Reuse existing `cancel(id)` for job termination (do not duplicate terminate logic); `templateBase` is on the existing `Job` record.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/downloads-service.test.ts apps/tui/test/trash.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/storage/src/downloads.ts apps/tui/src/services/downloads.ts apps/tui/test/downloads-service.test.ts
git commit -m "feat(tui): removeDownload (trash done files, cancel + forget in-progress)"
```

### Task 3: Queue single-line layout + `D` prompt

**Files:**
- Modify: `apps/tui/src/ui/screens.tsx` (`QueueScreen` only)
- Modify: `apps/tui/src/ui/App.tsx` (`FOOTER_HINTS.queue`, ~line 54)
- Test: `apps/tui/test/queue-render.test.tsx` (extend stub with `removeDownload`; update row assertions; add prompt cases)

**Interfaces:**
- Consumes: `removeDownload(id): Promise<RemoveDownloadOutcome>` (Task 2), `update`/`list`/`subscribe` (existing).
- Produces: no new exported surface; `QueueScreen` renders per spec §3–4.

Layout implementation notes (decisions the tests pin):
- Visual lines: for each non-empty section in order Downloading / Waiting (n) / Completed (n): blank spacer line (except before the first rendered section), header line, then that section's visible rows as single-line boxes. Windowing over the flat row list as today, with the visible-row budget recomputed for 1-line rows plus ≤5 header/spacer/indicator lines (e.g. `height - 14`, minimum 1 — exact formula is the implementer's, behavior pinned by tests).
- Row: marker text, title text `wrapMode="none"` truncated (existing `truncate`) to `width - 2 (padding) - 2 (marker) - status.length - 1 (gap)`, spacer `flexGrow`, status text. Focused row `backgroundColor="#1d3350"`.
- Status text builder per Global Constraints table (paused pct: live sample first, else row bytes ratio when `bytesTotal > 0`).
- Prompt state `confirmId: number | null`; while set, keyboard handles only `enter` (confirm) / `esc` (close) and returns early (before the existing chain, after the `inputLocked` gate). `D` = `key.name === "d" && key.shift` on the focused row sets it. Overlay: absolute bordered box (`borderColor="#4f8ff7"`, `backgroundColor="#0d1420"`, width from `useTerminalDimensions`, quit-prompt/editor pattern) with the §4 title line, done-file path line (done only), and `enter confirm · esc back`.
- Confirm: capture the row, `await service.removeDownload(id)`; on resolve set status line by outcome (`trashed` → `` `Moved ${title} EP${label} to Trash` ``, `removed` → `` `Removed ${title} EP${label} from queue` ``, `not-found` → clear status); on throw set `` `Could not move file to Trash: ${message}` ``. Status cleared when the cursor moves. Rendered as a text line under the list when non-null.

- [ ] **Step 1: Write/update the failing tests**

In `queue-render.test.tsx`: extend `stubService()` with `removeDownload: async (id) => { calls.push(\`remove:${id}\`); return { kind: "removed" }; }`. Update the sections test assertions: done row now shows `✓ done · p play` (drop the `Download Show EP3.mp4` filename expectation), downloading row still contains `45%`, failed still contains `HTTP 403`. Add:
- `rows are single-line with TERM right-aligned status and wash focus` — at 100×40: the EP1 line contains both `Download Show EP1` and `45%`; the line above `Waiting` header is blank; focused row is EP1 (marker `▶ Download Show EP1`)
- `D opens the prompt for a done row; esc cancels without calling remove` (navigate to EP3, press shift+d via `pressKey("D")` → frame contains `Move Download Show EP3 to Trash?` and `/dl/Download Show EP3.mp4`; `pressEscape()` → `calls` has no `remove:3`)
- `enter confirms removal and shows the status line` (D on EP3, `pressEnter()` → calls contain `remove:3`, frame contains `Removed Download Show EP3 from queue`)
- `D on a downloading row prompts cancel-and-remove` (focus EP1, D → frame contains `Cancel and remove Download Show EP1 from the queue?`)
- Long-title truncation: a row with a very long `titleName` at 80 cols renders on one line and its right status (`queued`) is still in the frame.

Also update any App-level assertion of the old queue footer string if present (`grep "space pause/resume" apps/tui/test`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test apps/tui/test/queue-render.test.tsx`
Expected: FAIL (two-line rows, no prompt/`D`).

- [ ] **Step 3: Implement layout + prompt in `QueueScreen`, footer hint in `App.tsx`**

Per Interfaces above. Remove now-unused helpers if the compiler flags them (e.g. `pctBar` if Queue was its only caller — check before deleting).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test apps/tui/test/queue-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/screens.tsx apps/tui/src/ui/App.tsx apps/tui/test/queue-render.test.tsx apps/tui/test/app-render.test.tsx
git commit -m "feat(tui): single-line queue rows + D remove with confirmation prompt"
```

### Task 4: Docs + final gate + manual verification

**Files:**
- Modify: `README.md` (keys table: add `D` remove row near the other Queue keys; queue description if it mentions two-line rows)
- Test: none new (gate only)

- [ ] **Step 1: Update README**

Add the `D` key (remove with prompt; done → Trash, in-progress → cancel+forget) beside the existing Queue keys (`x`/`r`/`c`/`p`).

- [ ] **Step 2: Run the full gate**

Run: `bun test && bun run typecheck`
Expected: PASS (reduced-risk note: `queue-render` + `downloads-service` + `trash` + `app-render` all green).

- [ ] **Step 3: Manual verification checklist (human, Ghostty/macOS — headless cannot verify)**

- [ ] Trash a completed download via `D`: prompt shows the path, file appears in Finder Trash, Finder Undo restores it, queue entry gone.
- [ ] Remove a paused download: job stops, partial file gone, entry gone.
- [ ] Open a trashed episode from Details: plays via stream fallback (no stale local playback).

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: queue D-remove key + Trash behavior in README"
```

Then: whole-branch review vs base, fix Critical/Important, present for merge (session pattern). Note the settings branch still carries deferred Task 5 (picker wiring) — merge sequencing decided with the user at that point.

---

## Self-review notes

- Spec coverage: §3 layout → Task 3; §4 prompt → Task 3; §5 service semantics → Task 2; §6 trash → Task 1; §7 wiring/docs → Tasks 3–4; §8 tests → in-task tests; §9 manual → Task 4 checklist.
- `pctBar` retirement is left to Task 3's compiler check rather than pre-decided, since other screens may share it.
