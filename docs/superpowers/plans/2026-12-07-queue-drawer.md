# Queue Drawer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Queue-button/`v` navigation to the full-screen Player with a right-side queue drawer overlaying the current screen, closable in place.

**Architecture:** Extract the Player's inline queue list into a shared `QueuePanel`; add a `QueueDrawer` (absolute right overlay in the content box, always-focused cursor, ✕ Close header chip) rendered by App from new `queueDrawerOpen` state. The full Player is unchanged and still opens on play actions; only the Queue entry point changes. No `PlaybackService` changes.

**Tech Stack:** TypeScript, React/OpenTUI (`@opentui/react`), bun test + test renderer.

**Spec:** `docs/superpowers/specs/2026-12-07-queue-drawer-design.md`

## Global Constraints

- Drawer width: `Math.min(44, Math.max(28, Math.floor(width * 0.38)))` (same formula as today's Player queue panel).
- Enter in drawer: plays the entry and **stays open** (play-and-stay).
- Drawer owns keys while open: `↑↓`/`j`/`k` cursor, `Enter` play-stay, `x` remove, `K`/`J` reorder, `n`/`N` swallowed, `p` falls through to App pause, `s` falls through to watched-banner skip, `Esc`/`v`/✕ close.
- Full Player unchanged: play actions still open it; `v` on the Player still collapses; Player's Tab-to-focus queue behavior unchanged.
- Footer hint appendage becomes `v queue` (was `v player`).
- No `PlaybackService` changes; reuse `playQueueIndex` / `removeFromQueue` / `moveQueueEntry`.
- Budgets: App chrome is 7 rows; `useExtraChromeRows()` = mini-bar 5 (incl. padding) + watched banner 1. Drawer overlays (absolute), consumes no layout rows.

## Review Focus

- Watched banner visible + drawer open: `Esc` closes the **drawer only** (banner remains for a second `Esc`); `s` still skips the watched entry. (Task 2 test.)
- Search focused/typing: `v` types into the search input, drawer does not open; opening the drawer via mouse blurs search focus. (Task 2 test.)
- Queue emptied while drawer open (remove last entry / playback clears queue): drawer auto-closes; no empty panel or cursor-clamp crash. (Task 2 test.)
- Same-tick key bursts (`v` twice with no render between): ref-mirrored state toggles exactly once per press, no stuck-open drawer. (Task 2 test.)
- Narrow terminals (80×24): drawer (min 28 cols) + mini-bar both visible, entry window ≥ 1, no row overflow. (Task 2 test.)

---

## File Structure

- Modify: `apps/tui/src/ui/player.tsx` — `QueuePanel` + `queueWindow` extraction (Task 1); `QueueDrawer` (Task 2); `MiniPlayerProps.onExpand` → `onQueueToggle` (Task 2).
- Modify: `apps/tui/src/ui/App.tsx` — drawer state/ref/helpers, keyboard gate, `v` semantics, `inputLocked` widening, tab-click close, auto-close, drawer render, footer hint (Task 2).
- Test: `apps/tui/test/player-render.test.tsx` — panel/drawer/mini tests.
- Test: `apps/tui/test/app-render.test.tsx` — footer text, `v`-toggle rewrite, drawer-over-Details, banner/search/empty/burst pins.

No changes: `chrome.ts` (budgets unchanged), storage, services.

### Task 1: Extract `QueuePanel` from `PlayerScreen` (behavior-preserving)

**Files:**
- Modify: `apps/tui/src/ui/player.tsx` (panel JSX at lines 197–220, windowing at 157–167)
- Test: `apps/tui/test/player-render.test.tsx`

**Interfaces:**
- Produces:
  - `export interface QueuePanelEntry { playableId: number; titleName: string; label: string; watched: boolean }`
  - `export interface QueuePanelProps { entries: QueuePanelEntry[]; startIndex: number; currentIndex: number; cursor: number; focused: boolean; mixed: boolean; title: string; position: string; width: number; borderColor?: string; showHint: boolean; headerRight?: ReactNode }`
  - `export function QueuePanel(props: QueuePanelProps): ReactNode`
  - `export function queueWindow<T>(entries: T[], cursor: number, visibleCount: number): { start: number; visible: T[] }` — same math as today's lines 163–167 (`start = min(max(0, cursor − floor(visibleCount/2)), max(0, entries.length − visibleCount))`).

- [ ] **Step 1: Write the failing test** (append to `player-render.test.tsx`; import `QueuePanel, queueWindow`):

```tsx
test("QueuePanel renders windowed rows with current/cursor/watched markers", async () => {
  const entries = [1, 2, 3, 4, 5].map((n) => ({
    playableId: n, titleId: 1, titleName: "Queue Show", label: String(n), watched: n === 5,
  }));
  const { start, visible } = queueWindow(entries, 4, 3);
  expect(start).toBe(2);
  expect(visible.map((e) => e.label)).toEqual(["3", "4", "5"]);
  const setup = await testRender(
    <QueuePanel entries={visible} startIndex={start} currentIndex={2} cursor={3} focused
      mixed={false} title="Queue Show" position="3/5" width={30} showHint />,
    { width: 40, height: 10 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("QUEUE — Queue Show · 3/5");
    expect(frame).toContain("▶ EP3"); // current
    expect(frame).toContain("▸ EP4"); // cursor
    expect(frame).toContain("EP5");
    expect(frame).toContain("✓"); // watched
    expect(frame).toContain("enter play · x remove · K/J move · esc back");
  } finally {
    setup.renderer.destroy();
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `bun test apps/tui/test/player-render.test.tsx -t QueuePanel`
Expected: FAIL (QueuePanel/queueWindow not exported).

- [ ] **Step 3: Implement the extraction**

In `player.tsx`: add `queueWindow` and `QueuePanel` (move the JSX from lines
198–220 verbatim into the component: root box `width={props.width}`,
`border={["left"]}`, `borderColor={props.borderColor ?? "#1c2735"}`,
`paddingLeft={2}`; header becomes a row
`<text>QUEUE — {title} · {position}</text><box flexGrow={1} />{headerRight}`;
rows use `startIndex + vi` for idx, `props.width - 3` row width and
`truncate(label, props.width - 8)`; hint line rendered when `showHint`).
Rewire `PlayerScreen`: keep `queueW`, `leftW`, `titles/mixed/queueTitle`,
`visibleQ = Math.max(1, height - 12 - extraChrome)`; replace lines 163–167
with `const { start: qStart, visible: visibleEntries } = queueWindow(entries, queueCursor, visibleQ);`
and lines 197–221 with:

```tsx
{showQueue ? (
  <QueuePanel
    entries={visibleEntries} startIndex={qStart} currentIndex={snap.queueIndex}
    cursor={queueCursor} focused={queueFocus} mixed={mixed} title={queueTitle}
    position={`${snap.queueIndex + 1}/${snap.queueLength}`} width={queueW} showHint={queueFocus}
  />
) : null}
```

- [ ] **Step 4: Run to verify it passes** (new test + all existing Player queue-focus tests unchanged)

Run: `bun test apps/tui/test/player-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: PASS (0 fail).

- [ ] **Step 5: Commit**

```bash
git add apps/tui/src/ui/player.tsx apps/tui/test/player-render.test.tsx
git -c user.name="TUI-Stream" -c user.email="dev@tui-stream.local" commit -m "refactor(tui): extract QueuePanel from PlayerScreen"
```

### Task 2: `QueueDrawer` component + App integration

**Files:**
- Modify: `apps/tui/src/ui/player.tsx` (`QueueDrawer`; `MiniPlayerProps.onExpand` → `onQueueToggle`)
- Modify: `apps/tui/src/ui/App.tsx` (state, key gate, `v` semantics, `inputLocked`, tab-mouse close, auto-close, render, footer hint)
- Test: `apps/tui/test/player-render.test.tsx`, `apps/tui/test/app-render.test.tsx`

**Interfaces:**
- Consumes: `QueuePanel`, `queueWindow`, `QueuePanelEntry` (Task 1); `useExtraChromeRows` (existing, `apps/tui/src/ui/chrome.ts`).
- Produces:
  - `export interface QueueDrawerProps { snap: PlaybackSnapshot; onClose(): void; onPlayQueueIndex(index: number): void; onRemoveQueueEntry(index: number): void; onMoveQueueEntry(from: number, to: number): void }`
  - `export function QueueDrawer(props: QueueDrawerProps): ReactNode`
  - `MiniPlayerProps.onQueueToggle(): void` (replaces `onExpand`)

- [ ] **Step 1: Write the failing drawer tests** (append to `player-render.test.tsx`):

```tsx
const FIVE_EPS = [1, 2, 3, 4, 5].map((n) => ({
  playableId: n, titleId: 1, titleName: "Queue Show", label: String(n), watched: n === 1,
}));
const drawerSnap = () => snap({ queueLength: 5, queueIndex: 1, queueEntries: FIVE_EPS });

test("QueueDrawer renders header/close chip and cursor starts on current entry", async () => {
  const { calls, props } = spies();
  const setup = await testRender(
    <QueueDrawer snap={drawerSnap()} onClose={() => calls.push("close")} {...props} />,
    { width: 100, height: 20 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("QUEUE — Queue Show · 2/5");
    expect(frame).toContain("✕ Close");
    expect(frame).toContain("▶ EP2");
  } finally {
    setup.renderer.destroy();
  }
});

test("QueueDrawer keys: arrows move cursor, Enter plays and stays, x removes, K/J move, Esc closes", async () => {
  const { calls, props } = spies();
  const setup = await testRender(
    <QueueDrawer snap={drawerSnap()} onClose={() => calls.push("close")} {...props} />,
    { width: 100, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▸ EP3"); // cursor follows keys
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toContain("playq:2");
    expect(setup.captureCharFrame()).toContain("✕ Close"); // stayed open
    setup.mockInput.pressKey("x");
    await setup.renderOnce();
    expect(calls).toContain("removeq:2");
    setup.mockInput.pressKey("J");
    await setup.renderOnce();
    expect(calls.some((c) => c.startsWith("moveq:"))).toBe(true);
    setup.mockInput.pressKey("escape");
    await setup.renderOnce();
    expect(calls).toContain("close");
  } finally {
    setup.renderer.destroy();
  }
});

test("QueueDrawer ✕ chip click closes", async () => {
  const { calls, props } = spies();
  const setup = await testRender(
    <QueueDrawer snap={drawerSnap()} onClose={() => calls.push("close")} {...props} />,
    { width: 100, height: 20 },
  );
  try {
    await setup.renderOnce();
    const header = setup.captureCharFrame().split("\n").find((l) => l.includes("✕ Close")) ?? "";
    const x = header.indexOf("✕ Close");
    expect(x).toBeGreaterThan(0);
    setup.mockMouse.click(x + 1, setup.captureCharFrame().split("\n").indexOf(header));
    await setup.renderOnce();
    expect(calls).toContain("close");
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer Queue chip click fires onQueueToggle", async () => {
  let toggled = 0;
  const setup = await testRender(
    <MiniPlayer snap={drawerSnap()} onTogglePause={() => {}} onNext={() => {}} onPrev={() => {}} onQueueToggle={() => { toggled++; }} />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("Queue"));
    setup.mockMouse.click((lines[row] ?? "").indexOf("Queue") + 1, row);
    await setup.renderOnce();
    expect(toggled).toBe(1);
  } finally {
    setup.renderer.destroy();
  }
});
```

(For `K`/`J` key spelling, mirror the existing queue-focus tests in this file.)

Also update the three existing `MiniPlayer` constructions in this file
(lines ~124, 149, 265): `onExpand={() => {}}` → `onQueueToggle={() => {}}`.

- [ ] **Step 2: Run to verify they fail**

Run: `bun test apps/tui/test/player-render.test.tsx`
Expected: FAIL (QueueDrawer not exported; MiniPlayer prop mismatch is TS-only, runtime tests still run).

- [ ] **Step 3: Implement `QueueDrawer` in `player.tsx`**

```tsx
export interface QueueDrawerProps {
  snap: PlaybackSnapshot;
  onClose(): void;
  onPlayQueueIndex(index: number): void;
  onRemoveQueueEntry(index: number): void;
  onMoveQueueEntry(from: number, to: number): void;
}

export function QueueDrawer(props: QueueDrawerProps): ReactNode {
  const { snap } = props;
  const { width, height } = useTerminalDimensions();
  const extraChrome = useExtraChromeRows();
  const entries = snap.queueEntries ?? [];
  const [cursor, setCursor] = useState(Math.max(0, snap.queueIndex));
  useEffect(() => {
    setCursor(Math.max(0, Math.min(snap.queueIndex, Math.max(0, entries.length - 1))));
  }, [snap.queueIndex, entries.length]);
  const drawerW = Math.min(44, Math.max(28, Math.floor(width * 0.38)));
  const titles = new Set(entries.map((e) => e.titleName));
  const mixed = titles.size > 1;
  const queueTitle = mixed ? "Mixed" : (entries[0]?.titleName ?? "");
  const visibleCount = Math.max(1, height - 10 - extraChrome);
  const { start, visible } = queueWindow(entries, cursor, visibleCount);
  useKeyboard((key) => { /* keys per Global Constraints: arrows/j/k, Enter play-stay, x, K/J (copy the shift-uppercase normalization from PlayerScreen lines 85–88), n/N stopPropagation only, escape/v stopPropagation + onClose */ });
  return (
    <box position="absolute" top={0} right={0} bottom={0} width={drawerW} backgroundColor="#0d1420">
      <QueuePanel
        entries={visible} startIndex={start} currentIndex={snap.queueIndex}
        cursor={cursor} focused mixed={mixed} title={queueTitle}
        position={`${snap.queueIndex + 1}/${snap.queueLength}`} width={drawerW}
        borderColor="#264f78" showHint
        headerRight={
          <box backgroundColor="#264f78" paddingLeft={1} paddingRight={1}
            onMouseDown={(e) => { if (e.button === 0) props.onClose(); }}>
            <text fg="#ffffff">✕ Close</text>
          </box>
        }
      />
    </box>
  );
}
```

Rename `MiniPlayerProps.onExpand` → `onQueueToggle` (interface + the
`onMouseDown` call site in `MiniPlayer`).

- [ ] **Step 4: Integrate in `App.tsx`**

1. State near `playerOpenRef` (~line 85):
   `const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);`
   `const queueDrawerOpenRef = useRef(false);` plus sync helpers
   `openQueueDrawer` (ref+state true, `setSearchFocused(false)`) and
   `closeQueueDrawer` (ref+state false).
2. Auto-close effect:
   `useEffect(() => { if ((queueDrawerOpen && snap.queueLength === 0) || quitPrompt) closeQueueDrawer(); }, [queueDrawerOpen, snap.queueLength, quitPrompt]);`
   (define helpers with `useCallback` or inline ref+setter to avoid dep loops).
3. Keyboard gate — insert in the App `useKeyboard` handler after the
   `helpOpen` block (~line 210), before the `watchedNotice` block:

```tsx
if (queueDrawerOpenRef.current) {
  if (key.name === "escape" || key.name === "v") { closeQueueDrawer(); return; }
  if (key.name === "s" && snap.watchedNotice) { void playback.skipWatched(); return; }
  if (key.name === "p" && screenName !== "queue") { void playback.pauseToggle(); return; }
  return; // freeze App nav; the drawer handles its own keys
}
```

4. `v` handler (~line 236): when drawer closed, `playerOpenRef.current` →
   collapse player (unchanged); else `snap.queueLength > 0` →
   `openQueueDrawer()` (replaces dispatch-open-player).
5. Widen every content screen's `inputLocked={quitPrompt}` →
   `inputLocked={quitPrompt || queueDrawerOpen}` (Home, Search, Queue,
   Settings, Details, Player render sites).
6. Tab mouse handler (~line 306): call `closeQueueDrawer()` before dispatch.
7. Render inside the content box after the Player screen block, before the
   quit prompt:

```tsx
{queueDrawerOpen && snap.queueLength > 0 ? (
  <QueueDrawer
    snap={snap} onClose={closeQueueDrawer}
    onPlayQueueIndex={(i) => void playback.playQueueIndex(i)}
    onRemoveQueueEntry={(i) => playback.removeFromQueue(i)}
    onMoveQueueEntry={(f, t) => playback.moveQueueEntry(f, t)}
  />
) : null}
```

8. MiniPlayer wiring: `onQueueToggle={() => { if (queueDrawerOpenRef.current) closeQueueDrawer(); else openQueueDrawer(); }}`
   (replacing the `onExpand` dispatch-open-player handler).
9. Footer hint (~line 453): `v player` → `v queue`.

- [ ] **Step 5: Update + add App tests** (`app-render.test.tsx`)

- Footer assertions (~lines 1020, 1032): `"v player"` → `"v queue"` (both
  positive and negative).
- Rewrite `global v expands and collapses the player from Home` (~line 1038)
  as `global v toggles the queue drawer from Home`: `v` → frame contains
  `✕ Close` **and** still contains the underlying Home content
  (`Nothing here yet`); `v` again → no `✕ Close`. Add same-tick burst:
  `pressKey("v"); pressKey("v");` with no `renderOnce` between → drawer
  closed (ref mirror), then `v` once more reopens.
- Rewrite `player queue panel at 80x24 in-App shows the last entry when browsed to it`
  (~line 1131) as the **drawer** case: `v` opens drawer (no Tab needed —
  drawer owns arrows), `pressArrow("down")` ×25 → frame contains `EP20`
  **and** the mini-bar (`☰ Queue`) — pins narrow-width behavior. (Player
  panel coverage remains via Task 1 panel tests + existing queue-focus
  flow tests.)
- Search-typing pin (mirror `global p does not pause while search is focused`):
  focus Search, type `v` → search line contains `v`, frame has no `✕ Close`.
- Stub-snapshot pin (mirror the stub-playback pattern in
  `EOF does not open an Up Next overlay`, ~line 302): stub snap with
  `queueLength: 2`, two `queueEntries`, `watchedNotice: { label: "2" }`,
  recording `pauseToggle`/`nextEpisode`/`previousEpisode`/`skipWatched`/
  `dismissWatchedNotice` calls. Sequence: `v` opens (frame: `✕ Close` +
  `already watched`) → `n` (nextEpisode **not** called) → `p`
  (pauseToggle called) → `s` (skipWatched called) → `Escape` (drawer
  closed, dismissWatchedNotice **not** called, banner still in frame) →
  `Escape` (dismissWatchedNotice called). Then emit a snap with
  `queueLength: 0` after reopening → drawer auto-closed (no `✕ Close`).
- Play-from-Details still opens the full Player: already covered by the
  search-flow test (~line 162, Enter in Details → `Playing` frame); just
  confirm it stays green.

- [ ] **Step 6: Run focused suites**

Run: `bun test apps/tui/test/player-render.test.tsx apps/tui/test/app-render.test.tsx`
Expected: PASS (0 fail). Then `bun run typecheck` clean.

- [ ] **Step 7: Commit**

```bash
git add apps/tui/src/ui/player.tsx apps/tui/src/ui/App.tsx apps/tui/test/player-render.test.tsx apps/tui/test/app-render.test.tsx
git -c user.name="TUI-Stream" -c user.email="dev@tui-stream.local" commit -m "feat(tui): queue drawer overlay — Queue button/v open side panel"
```

### Task 3: Verification gate + stale-copy sweep

**Files:**
- Modify (only if found): user-facing copy mentioning `v` expand/`v player`
- Test: full suite

- [ ] **Step 1: Sweep for stale copy**

Run: `grep -rn "v player" apps/tui/src` and check `HelpOverlay` /
`FOOTER_HINTS[player]` wording in `App.tsx`/`screens.tsx` for expand-place
references to `v`. Expected: no user-facing `v player` remains in `src`
(historical docs/specs exempt). Fix any hits to drawer wording.

- [ ] **Step 2: Full gate**

Run: `bun test && bun run typecheck`
Expected: PASS (0 fail; ~394+ tests), typecheck clean.

- [ ] **Step 3: Manual Ghostty checklist** (report in final message, no code)

Open drawer over Home and Details via ☰ Queue and `v`; close via ✕, Esc,
`v`, ☰ Queue; Enter-jump stays in drawer; mini transport buttons clickable
while open; resize narrower/wider with drawer open; play from Details still
opens full Player.

- [ ] **Step 4: Commit (only if Step 1 changed copy)**

```bash
git add apps/tui/src
git -c user.name="TUI-Stream" -c user.email="dev@tui-stream.local" commit -m "docs(tui): drawer wording for v key hints"
```
