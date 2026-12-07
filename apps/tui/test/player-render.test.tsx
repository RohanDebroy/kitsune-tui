import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { PlaybackSnapshot } from "../src/services/playback";
import { MiniPlayer, PlayerScreen, QueueDrawer, QueuePanel, queueWindow, WatchedBanner } from "../src/ui/player";

const snap = (over: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot => ({
  status: "playing",
  titleId: 1,
  playableId: 10,
  titleName: "The Great Ruler [Da Zhuzai]",
  episodeLabel: "35",
  timePos: 600,
  duration: 1200,
  paused: false,
  volume: 80,
  subTrack: "English",
  audioTrack: "Japanese",
  error: null,
  nextPlayable: null,
  queueLength: 0,
  queueIndex: -1,
  queueEntries: [],
  watchedNotice: null,
  introEndAt: null,
  ...over,
});

function spies() {
  const calls: string[] = [];
  const rec = (name: string) => () => {
    calls.push(name);
  };
  return {
    calls,
    props: {
      onPause: rec("pause"),
      onSeek: (sec: number) => calls.push(`seek:${sec}`),
      onVolume: (d: number) => calls.push(`vol:${d}`),
      onNext: rec("next"),
      onPrev: rec("prev"),
      onCycleSub: rec("sub"),
      onCycleAudio: rec("audio"),
      onSkipIntro: rec("skipIntro"),
      onPlayQueueIndex: (i: number) => calls.push(`playq:${i}`),
      onRemoveQueueEntry: (i: number) => calls.push(`removeq:${i}`),
      onMoveQueueEntry: (f: number, t: number) => calls.push(`moveq:${f}:${t}`),
      onClearQueue: () => calls.push("clearq"),
      onOpenPlayer: () => calls.push("openplayer"),
    },
  };
}

test("PlayerScreen renders title, progress bar, times, volume, tracks", async () => {
  const { props } = spies();
  const setup = await testRender(<PlayerScreen snap={snap()} {...props} />, { width: 80, height: 16 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The Great Ruler");
    expect(frame).toContain("EP35");
    expect(frame).toContain("Playing");
    expect(frame).toContain("10:00 / 20:00");
    expect(frame).toContain("English");
    expect(frame).toContain("Japanese");
  } finally {
    setup.renderer.destroy();
  }
});

test("PlayerScreen keys dispatch callbacks (space/←/→/↑/n/N/s/a)", async () => {
  const { calls, props } = spies();
  const setup = await testRender(<PlayerScreen snap={snap()} {...props} />, { width: 80, height: 16 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    setup.mockInput.pressArrow("right");
    setup.mockInput.pressArrow("left");
    setup.mockInput.pressArrow("up");
    setup.mockInput.pressKey("n");
    setup.mockInput.pressKey("N");
    setup.mockInput.pressKey("s");
    setup.mockInput.pressKey("a");
    await setup.renderOnce();
    expect(calls).toContain("pause");
    expect(calls).toContain("seek:5");
    expect(calls).toContain("seek:-5");
    expect(calls).toContain("vol:5");
    expect(calls).toContain("next");
    expect(calls).toContain("prev");
    expect(calls).toContain("sub");
    expect(calls).toContain("audio");
  } finally {
    setup.renderer.destroy();
  }
});


test("Skip Intro hint shows only when introEndAt active; i key dispatches", async () => {
  const { calls, props } = spies();
  const setup = await testRender(<PlayerScreen snap={snap({ introEndAt: 90, timePos: 10 })} {...props} />, {
    width: 80,
    height: 16,
  });
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("[i] Skip intro");
    setup.mockInput.pressKey("i");
    await setup.renderOnce();
    expect(calls).toContain("skipIntro");
  } finally {
    setup.renderer.destroy();
  }

  const quiet = await testRender(<PlayerScreen snap={snap()} {...props} />, { width: 80, height: 16 });
  try {
    await quiet.renderOnce();
    expect(quiet.captureCharFrame()).not.toContain("Skip intro");
  } finally {
    quiet.renderer.destroy();
  }
});


test("MiniPlayer renders title, position, progress and transport glyphs", async () => {
  const setup = await testRender(
    <MiniPlayer
      snap={snap({ queueLength: 52, queueIndex: 4, status: "paused", paused: true })}
      onTogglePause={() => {}}
      onNext={() => {}}
      onPrev={() => {}}
      onQueueToggle={() => {}} onSeekTo={() => {}} onOpenPlayer={() => {}}
    />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The Great Ruler [Da Zhuzai] EP35");
    expect(frame).toContain("5/52");
    expect(frame).toContain("10:00 / 20:00");
    expect(frame).toContain("▶"); // paused state glyph
    expect(frame).toContain("●"); // seek knob
    expect(frame).toContain("Queue"); // visible queue button (opens full player)
    const rows = frame.split("\n").filter((l) => l.trim().length > 0);
    expect(rows).toHaveLength(3); // title / transport / seek — poster spans all three
    const seekRow = rows.find((l) => l.includes("●")) ?? "";
    expect(seekRow.indexOf("●")).toBeGreaterThan(6); // seek contained right of the poster, not full-width
    expect(rows[0]!.indexOf("The Great Ruler")).toBe(10); // left padding 2 + poster 6 + gap 2
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer renders nothing when the queue is empty", async () => {
  const setup = await testRender(
    <MiniPlayer snap={snap({ queueLength: 0, queueIndex: -1 })} onTogglePause={() => {}} onNext={() => {}} onPrev={() => {}} onQueueToggle={() => {}} onSeekTo={() => {}} onOpenPlayer={() => {}} />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("The Great Ruler");
  } finally {
    setup.renderer.destroy();
  }
});

test("WatchedBanner renders label with skip/close actions", async () => {
  const setup = await testRender(<WatchedBanner label="6" />, { width: 100, height: 6 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("EP6 already watched");
    expect(frame).toContain("[s]");
    expect(frame).toContain("Skip to next unwatched");
    expect(frame).toContain("[esc]");
    expect(frame).toContain("Close");
  } finally {
    setup.renderer.destroy();
  }
});

const queueSnap = (over: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot => snap({
  queueLength: 3,
  queueIndex: 1,
  queueEntries: [
    { titleId: 1, playableId: 9, titleName: "The Great Ruler [Da Zhuzai]", label: "34", watched: true },
    { titleId: 1, playableId: 10, titleName: "The Great Ruler [Da Zhuzai]", label: "35", watched: false },
    { titleId: 1, playableId: 11, titleName: "The Great Ruler [Da Zhuzai]", label: "36", watched: false },
  ],
  ...over,
});

test("PlayerScreen queue panel renders current highlighted and watched dimmed", async () => {
  const { props } = spies();
  const setup = await testRender(<PlayerScreen snap={queueSnap()} {...props} />, { width: 110, height: 30 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("QUEUE");
    expect(frame).toContain("2/3");
    expect(frame).toContain("EP35");
    expect(frame).toContain("EP36");
    expect(frame).toContain("✓");
  } finally {
    setup.renderer.destroy();
  }
});

test("queue focus: arrows move cursor, enter plays, x removes, K/J reorder", async () => {
  const { calls, props } = spies();
  const setup = await testRender(<PlayerScreen snap={queueSnap()} {...props} />, { width: 110, height: 30 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressTab(); // focus queue panel
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // cursor 1 -> 2
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toContain("playq:2");
    setup.mockInput.pressKey("x");
    await setup.renderOnce();
    expect(calls).toContain("removeq:2");
    setup.mockInput.pressKey("J"); // move entry at cursor (clamped 1) down -> moveq:1:2? bounds: len3 cursor after remove clamps 1; J -> move to 2
    await setup.renderOnce();
    expect(calls.some((c) => c.startsWith("moveq:"))).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

test("s yields to the watched banner while present (no sub cycle)", async () => {
  const { calls, props } = spies();
  const setup = await testRender(
    <PlayerScreen snap={queueSnap({ watchedNotice: { playableId: 11, label: "36" } })} {...props} />,
    { width: 110, height: 30 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("s");
    await setup.renderOnce();
    expect(calls).not.toContain("sub");
  } finally {
    setup.renderer.destroy();
  }
});

test("mixed queue shows per-title groups in first-added order", async () => {
  const { props } = spies();
  const setup = await testRender(
    <PlayerScreen
      snap={queueSnap({
        queueEntries: [
          { titleId: 1, playableId: 10, titleName: "The Great Ruler [Da Zhuzai]", label: "35", watched: false },
          { titleId: 2, playableId: 20, titleName: "Renegade Immortal", label: "5", watched: false },
        ],
        queueLength: 2,
        queueIndex: 0,
      })}
      {...props}
    />,
    { width: 110, height: 30 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("QUEUE");
    expect(frame).toContain("The Great Ruler [Da Zhuzai]"); // first-added group…
    expect(frame).toContain("Renegade Immortal"); // …then the next group
    expect(frame.indexOf("Renegade Immortal")).toBeGreaterThan(frame.indexOf("The Great Ruler [Da Zhuzai]"));
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer ended state shows the play glyph", async () => {
  const setup = await testRender(
    <MiniPlayer
      snap={snap({ queueLength: 3, queueIndex: 2, status: "ended", paused: false })}
      onTogglePause={() => {}}
      onNext={() => {}}
      onPrev={() => {}}
      onQueueToggle={() => {}} onSeekTo={() => {}} onOpenPlayer={() => {}}
    />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("▶");
    expect(frame).not.toContain("⏸");
  } finally {
    setup.renderer.destroy();
  }
});

test("QueuePanel renders windowed rows with current/cursor/watched markers", async () => {
  const entries = [1, 2, 3, 4, 5].map((n) => ({
    playableId: n, titleId: 1, titleName: "Queue Show", label: String(n), watched: n === 5,
  }));
  const win = queueWindow([0, 1, 2, 3, 4, 5], 4, 3);
  expect(win.start).toBe(3);
  expect(win.visible).toEqual([3, 4, 5]);
  const setup = await testRender(
    <QueuePanel entries={entries} currentIndex={2} cursor={3} focused
      visibleRows={6} width={48} showHint />,
    { width: 60, height: 10 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const header = frame.split("\n").find((l) => l.includes("QUEUE")) ?? "";
    expect(header).toContain("QUEUE");
    expect(header).toContain("3/5");
    expect(frame).toContain("Queue Show"); // group title row
    expect(frame).toContain("▶ EP3"); // current
    expect(frame).toContain("▸ EP4"); // cursor
    expect(frame).toContain("EP5");
    expect(frame).toContain("✓"); // watched
    expect(frame).toContain("enter play · x remove · K/J move · esc back");
  } finally {
    setup.renderer.destroy();
  }
});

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
    expect(frame).toContain("QUEUE");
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
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80)); // lone-ESC parse delay in test renderer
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
    const lines = setup.captureCharFrame().split("\n");
    const rowIdx = lines.findIndex((l) => l.includes("✕ Close"));
    const x = (lines[rowIdx] ?? "").indexOf("✕ Close");
    expect(x).toBeGreaterThan(0);
    setup.mockMouse.click(x + 1, rowIdx);
    await setup.renderOnce();
    expect(calls).toContain("close");
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer Queue chip click fires onQueueToggle", async () => {
  let toggled = 0;
  const setup = await testRender(
    <MiniPlayer snap={drawerSnap()} onTogglePause={() => {}} onNext={() => {}} onPrev={() => {}} onQueueToggle={() => { toggled++; }} onSeekTo={() => {}} onOpenPlayer={() => {}} />,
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

test("MiniPlayer transport glyphs are clickable (prev/pause/next)", async () => {
  const calls: string[] = [];
  const setup = await testRender(
    <MiniPlayer
      snap={snap({ status: "paused", paused: true, queueLength: 5, queueIndex: 1, queueEntries: FIVE_EPS })}
      onTogglePause={() => calls.push("pause")}
      onNext={() => calls.push("next")}
      onPrev={() => calls.push("prev")}
      onQueueToggle={() => calls.push("queue")} onSeekTo={() => calls.push("seekto")} onOpenPlayer={() => calls.push("openplayer")}
    />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("⏮"));
    expect(row).toBeGreaterThanOrEqual(0);
    const line = lines[row] ?? "";
    const cellX = (idx: number) => line.slice(0, idx).replace(/⏮|⏭|▶|⏸/g, "xx").length;
    setup.mockMouse.click(cellX(line.indexOf("⏮")), row);
    setup.mockMouse.click(cellX(line.indexOf("▶")), row);
    setup.mockMouse.click(cellX(line.indexOf("⏭")), row);
    await setup.renderOnce();
    expect(calls).toEqual(["prev", "pause", "next"]);
  } finally {
    setup.renderer.destroy();
  }
});

test("QueueDrawer header keeps the position suffix for long titles", async () => {
  const longEntries = [1, 2, 3, 4, 5].map((n) => ({
    playableId: n, titleId: 1, titleName: "The Great Ruler [Da Zhuzai]", label: String(n), watched: false,
  }));
  const { props } = spies();
  const setup = await testRender(
    <QueueDrawer snap={snap({ queueLength: 5, queueIndex: 4, queueEntries: longEntries })} onClose={() => {}} {...props} />,
    { width: 100, height: 20 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const header = frame.split("\n").find((l) => l.includes("QUEUE")) ?? "";
    expect(header).toContain("5/5");
    expect(frame).toContain("✕ Close");
  } finally {
    setup.renderer.destroy();
  }
});

test("QueuePanel groups by title in first-added order (interleaved adds regroup)", async () => {
  const entries = [
    { playableId: 1, titleId: 1, titleName: "Alpha Show", label: "1", watched: false },
    { playableId: 2, titleId: 2, titleName: "Beta Show", label: "1", watched: false },
    { playableId: 3, titleId: 1, titleName: "Alpha Show", label: "2", watched: false },
  ];
  const setup = await testRender(
    <QueuePanel entries={entries} currentIndex={0} cursor={0} focused visibleRows={10} width={44} showHint={false} />,
    { width: 60, height: 14 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const alpha = frame.indexOf("Alpha Show");
    const beta = frame.indexOf("Beta Show");
    const ep2 = frame.indexOf("EP2");
    expect(alpha).toBeGreaterThanOrEqual(0);
    expect(ep2).toBeGreaterThan(alpha); // Alpha's EP2 sits inside the Alpha group…
    expect(beta).toBeGreaterThan(ep2); // …before the Beta group (first-added order)
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer seek track click seeks to the clicked fraction", async () => {
  const seeks: number[] = [];
  const setup = await testRender(
    <MiniPlayer
      snap={snap({ queueLength: 5, queueIndex: 1, queueEntries: FIVE_EPS })}
      onTogglePause={() => {}} onNext={() => {}} onPrev={() => {}} onQueueToggle={() => {}}
      onSeekTo={(sec) => seeks.push(sec)} onOpenPlayer={() => {}}
    />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("●"));
    expect(row).toBeGreaterThanOrEqual(0);
    const origin = (lines[row] ?? "").indexOf("─");
    expect(origin).toBe(10); // pad 2 + poster 6 + gap 2 (measured layout)
    setup.mockMouse.click(origin + 9, row);
    await setup.renderOnce();
    // cells = 100 - 14 - len("10:00 / 20:00") = 73; 9/73 * 1200 ≈ 148
    expect(seeks).toEqual([148]);
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer seek track drag scrubs to the release position", async () => {
  const seeks: number[] = [];
  const setup = await testRender(
    <MiniPlayer
      snap={snap({ queueLength: 5, queueIndex: 1, queueEntries: FIVE_EPS })}
      onTogglePause={() => {}} onNext={() => {}} onPrev={() => {}} onQueueToggle={() => {}}
      onSeekTo={(sec) => seeks.push(sec)} onOpenPlayer={() => {}}
    />,
    { width: 100, height: 10 },
  );
  try {
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const row = lines.findIndex((l) => l.includes("●"));
    const origin = (lines[row] ?? "").indexOf("─");
    await setup.mockMouse.drag(origin + 5, row, origin + 64, row);
    await setup.renderOnce();
    expect(seeks.length).toBeGreaterThanOrEqual(1);
    expect(seeks[seeks.length - 1]).toBe(Math.round((64 / 73) * 1200));
  } finally {
    setup.renderer.destroy();
  }
});

test("QueueDrawer C asks confirmation; Esc cancels, Enter clears", async () => {
  const { calls, props } = spies();
  const setup = await testRender(
    <QueueDrawer snap={drawerSnap()} onClose={() => calls.push("close")} {...props} />,
    { width: 100, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("C");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Clear ALL");
    expect(calls).not.toContain("clearq");
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("Clear ALL");
    expect(calls).not.toContain("clearq");
    expect(setup.captureCharFrame()).toContain("✕ Close"); // drawer still open
    setup.mockInput.pressKey("C");
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toContain("clearq");
  } finally {
    setup.renderer.destroy();
  }
});

test("player queue focus C asks confirmation; Enter clears the queue", async () => {
  const { calls, props } = spies();
  const setup = await testRender(<PlayerScreen snap={queueSnap()} {...props} />, { width: 110, height: 30 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressTab(); // focus queue panel
    await setup.renderOnce();
    setup.mockInput.pressKey("C");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Clear ALL");
    expect(calls).not.toContain("clearq");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(calls).toContain("clearq");
  } finally {
    setup.renderer.destroy();
  }
});
