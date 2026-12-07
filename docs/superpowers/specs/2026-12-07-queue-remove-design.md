# Download Queue single-line layout + remove/trash downloaded videos — design

Date: 2026-12-07
Status: design approved in chat 2026-12-07; written-spec review pending.
Related: settings redesign spec `2026-12-07-settings-ui-design.md` (Task 5 wiring deferred while this work proceeds).

## 1. Context (current state)

- `QueueScreen` (`apps/tui/src/ui/screens.tsx`) renders Downloading / Waiting
  (queued+paused) / Completed (done+failed+cancelled) sections as two-line
  text rows (title line + detail line), windowing by row pairs. Focus is a
  `▶` marker only; no spacing between rows or above section headers.
- Keys today: `↑↓` move, `space` pause/resume, `x` cancel (no-op on
  done/failed; entry kept as cancelled), `r` retry, `K/J` reorder,
  `c` clearDone, `p`/enter play when done.
- `DownloadService.clearDone()` deletes done+cancelled **DB rows only**;
  video files stay on disk orphaned. There is no single-row delete in
  `DownloadRepo` and no way to delete/trash a downloaded file from the app.
- `localFileFor(playableId)` already tolerates a missing file (falls back to
  streaming), so removing the file + entry is playback-safe.
- `cancel()` terminates the job (process group), marks the row cancelled,
  and never clobbers a row that completed during the awaits.

## 2. Goals / non-goals

Goals:

1. Queue rows become single-line (layout "B" chosen from visual mocks):
   title left, status right-aligned, focused-row wash.
2. Uniform per-row removal via `D` with a confirmation prompt **always**:
   done files go to Trash, in-progress jobs are cancelled first, entries are
   deleted from the DB.

Non-goals:

- Mouse support on Queue (remains keyboard-only, as today).
- Changing `c` (clearDone) semantics — it stays the bulk entry-only clear
  (done+cancelled DB rows, files untouched). `D` is the per-row file-aware
  removal.
- Restoring/undo inside the app (Finder Trash provides undo on macOS).
- Schema changes (no migration; `path`/`status` columns suffice).

## 3. Queue layout (single-line)

One line per download; section headers are dim non-selectable lines with a
blank spacer line above each header except the first rendered section. Rows
within a group are consecutive (no blanks between individual rows).

Row structure: focus marker (`▶`/spaces), `<Title> EP<label>` left
(right-truncated with `…` when the row overflows), status value
right-aligned. Focused row gets the `#1d3350` wash. Status text per state:

| Status | Right-aligned text |
|---|---|
| downloading | `⇣<pct>% · <done>/<total>` (human bytes, live progress; `downloading…` when no live sample yet) |
| queued | `queued` |
| paused | `⏸ paused <pct>%` (live sample when present, else DB bytes ratio; just `⏸ paused` when unknown) |
| done | `✓ done · p play` |
| failed | `✗ <error first line> · r retry` (truncated to the value budget) |
| cancelled | `✗ cancelled · r retry` |

Windowing counts visual lines (headers/spacers/rows/indicators) so a long
queue never clips at 80×24; `▲/▼` indicators as today. Empty state unchanged.

Footer hint gains the removal key: `… · D remove… · c clear · p play`
(full string set at implementation; keep the existing keys).

## 4. Remove action (`D`)

`D` (shift+d) on the focused row opens a confirmation overlay (bordered,
quit-prompt/editor pattern). While open, screen keys are gated. `enter`
confirms, `esc` backs out with no changes. Prompt title by status:

- done: `Move <Title> EP<label> to Trash?` plus the full file path line
  (truncated to the overlay width when needed)
- queued: `Remove <Title> EP<label> from the queue?`
- paused/downloading: `Cancel and remove <Title> EP<label> from the queue?`
- failed/cancelled: `Remove <Title> EP<label> from the queue?`

Afterward a status line under the list reports the outcome, e.g.
`Moved <Title> EP<label> to Trash`, `Removed <Title> EP<label> from queue`,
or the failure (`Could not move file to Trash: <message>`). Moving the
cursor clears the status line.

## 5. Service semantics (`DownloadService.removeDownload(id)`)

Returns a result the screen maps to the status line; exact result type is
the plan's choice, behavior is pinned here:

1. Row not found → no-op success.
2. queued → delete DB entry.
3. paused/downloading → cancel the job via the existing terminate path
   first, then re-read the row (it may have completed meanwhile):
   - now done → treat as done (below)
   - otherwise → best-effort unlink of partial artifacts for the job
     template (files sharing the template base name in the download dir),
     then delete DB entry.
4. failed/cancelled → delete DB entry (partial artifacts unlinked
   best-effort when a tracked template is known in this session).
5. done →
   - `path` null or file missing → delete DB entry (nothing to trash).
   - file exists → move to Trash (§6); on success delete DB entry; on
     failure keep the entry and report the error.
6. Emit list update after any change (existing subscription).

New storage method: `DownloadRepo.deleteById(id)` (`DELETE FROM downloads
WHERE id = ?`). `clearDone` is unchanged.

## 6. Trash implementation

New `apps/tui/src/services/trash.ts`:

- `moveToTrash(filePath, opts?) → Promise<string>` resolving the destination
  trash path, where opts allow injecting `{ platform, home, uid }` for tests
  (defaults: `process.platform`, `homedir()`, `process.getuid?.() ?? 501`).
- darwin: volume trash dir — `/` volume →`<home>/.Trash`; other volumes
  (`/Volumes/<name>/…`) → `/Volumes/<name>/.Trashes/<uid>/`. Create with
  `mkdirSync(..., { recursive: true })`; on name collision append ` 2`,
  ` 3`, …; `renameSync` into place. Finder surfaces both locations in Trash
  and supports Undo.
- non-darwin: unlink the file (permanent) and resolve `""`. Documented
  fallback; the app's primary platform is macOS.

## 7. Wiring / docs

- `App.tsx`: queue footer hint updated (§3). No service wiring changes —
  `QueueScreen` already receives `DownloadService`.
- README: queue keys section gains `D` remove (with prompt + Trash note)
  and the single-line layout description if the section describes rows.

## 8. Testing

- Trash unit tests (temp dirs, injected home/uid): same-volume move lands in
  `<home>/.Trash` with content intact; collision gets ` 2` suffix; missing
  source rejects; non-darwin unlinks; `/Volumes/x/…` path targets
  `.Trashes/<uid>` (path computation only, via injected volume root or a
  factored helper — implementer's choice, behavior pinned).
- Service tests (fake spawner, temp download dir, existing patterns):
  remove queued deletes entry; remove paused cancels job + deletes entry +
  partial gone; remove done trashes file + deletes entry, `localFileFor`
  then returns null; remove done with missing file deletes entry; trash
  failure keeps entry; remove failed/cancelled deletes entry; removing a
  downloading job that completes during cancel trashes the finished file.
- Queue render tests: single-line rows with right-aligned statuses per
  state; spacer above non-first section headers; `D` opens the prompt with
  per-status wording; `esc` cancels (entry/file untouched); `enter`
  confirms per status (entry gone, status line text); windowed long queue
  at 80×24 still reaches the last row.
- Full gate: `bun test && bun run typecheck`.

## 9. Manual verification (Ghostty, macOS)

- Trash a completed download: confirm prompt shows the path, file appears
  in Finder Trash, Finder Undo restores it, queue entry is gone.
- Remove a paused download: job stops, partial file gone, entry gone.
- Episode whose file was trashed plays via stream fallback if opened from
  Details (no stale local playback).
