import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { DownloadListRow } from "@tui-stream/storage";
import type { DownloadService } from "../src/services/downloads";
import { QueueScreen } from "../src/ui/screens";

function row(over: Partial<DownloadListRow>): DownloadListRow {
  return {
    id: 1,
    titleId: 10,
    playableId: 100,
    path: null,
    status: "downloading",
    bytesDone: 0,
    bytesTotal: 0,
    pid: 4242,
    error: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    titleName: "Download Show",
    epLabel: "1",
    ...over,
  };
}

const ROWS: DownloadListRow[] = [
  row({ id: 1, playableId: 100, epLabel: "1" }),
  row({ id: 2, playableId: 101, epLabel: "2", status: "queued", pid: null }),
  row({ id: 3, playableId: 102, epLabel: "3", status: "done", path: "/dl/Download Show EP3.mp4" }),
  row({ id: 4, playableId: 103, epLabel: "4", status: "failed", error: "HTTP 403" }),
];

function stubService() {
  const calls: string[] = [];
  const live = new Map([[1, { id: 1, pct: 45, bytesDone: 450, bytesTotal: 1000, speed: "5.00MiB/s", eta: "00:02" }]]);
  const service = {
    subscribe: (cb: (rows: DownloadListRow[], live: Map<number, never>) => void) => {
      cb(ROWS, live as never);
      return () => {};
    },
    list: () => ROWS,
    pause: (id: number) => calls.push(`pause:${id}`),
    resume: async (id: number) => {
      calls.push(`resume:${id}`);
    },
    cancel: async (id: number) => {
      calls.push(`cancel:${id}`);
    },
    retry: async (id: number) => {
      calls.push(`retry:${id}`);
    },
    move: (id: number, dir: number) => calls.push(`move:${id}:${dir}`),
    clearDone: () => calls.push("clear"),
    removeDownload: async (id: number) => {
      calls.push(`remove:${id}`);
      return { kind: "removed" as const };
    },
  } as unknown as DownloadService;
  return { service, calls };
}

test("52-row queue windows: first frame shows EP1 not EP52; cursor reaches EP52 via down keys", async () => {
  const many: DownloadListRow[] = Array.from({ length: 52 }, (_, i) =>
    row({ id: i + 1, playableId: 100 + i, epLabel: String(i + 1), status: "queued", pid: null }),
  );
  const service = {
    subscribe: (cb: (rows: DownloadListRow[], live: Map<number, never>) => void) => {
      cb(many, new Map<number, never>());
      return () => {};
    },
    list: () => many,
    pause: () => {},
    resume: async () => {},
    cancel: async () => {},
    retry: async () => {},
    move: () => {},
    clearDone: () => {},
  } as unknown as DownloadService;
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const first = setup.captureCharFrame();
    expect(first).toContain("Download Show EP1");
    expect(first).not.toContain("Download Show EP52");

    for (let i = 0; i < 51; i++) setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    const last = setup.captureCharFrame();
    expect(last).toContain("Download Show EP52");
    expect(last).toContain("▶ Download Show EP52");
  } finally {
    setup.renderer.destroy();
  }
});

test("inputLocked gates queue keys (quit prompt modal: c does not clear, space does not pause)", async () => {
  const { service, calls } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} inputLocked />, {
    width: 90,
    height: 24,
  });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("c");
    await setup.renderOnce();
    setup.mockInput.pressKey(" ");
    await setup.renderOnce();
    setup.mockInput.pressKey("x");
    await setup.renderOnce();
    expect(calls).toEqual([]);
  } finally {
    setup.renderer.destroy();
  }
});

test("renders Downloading/Waiting/Completed sections with live progress", async () => {
  const { service } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 90, height: 40 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Downloading");
    expect(frame).toContain("Waiting (1)");
    expect(frame).toContain("Completed (2)");
    expect(frame).toContain("45%");
    expect(frame).toContain("✓ done · enter play");
    expect(frame).toContain("HTTP 403");
  } finally {
    setup.renderer.destroy();
  }
});

test("keys dispatch pause/resume/cancel/retry/move/clear/play", async () => {
  const { service, calls } = stubService();
  const played: [number, number][] = [];
  const setup = await testRender(
    <QueueScreen service={service} onPlay={(t, p) => played.push([t, p])} />,
    { width: 90, height: 24 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey(" "); // pause downloading row
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // -> queued row
    await setup.renderOnce();
    setup.mockInput.pressKey("J"); // move queued down (spy)
    await setup.renderOnce();
    setup.mockInput.pressKey(" "); // resume queued row
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // -> done row
    await setup.renderOnce();
    setup.mockInput.pressEnter(); // play done row
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // -> failed row
    await setup.renderOnce();
    setup.mockInput.pressKey("r"); // retry failed
    await setup.renderOnce();
    setup.mockInput.pressKey("x"); // cancel focused
    await setup.renderOnce();
    setup.mockInput.pressKey("c"); // clear done
    await setup.renderOnce();

    expect(calls).toContain("pause:1");
    expect(calls).toContain("move:2:1");
    expect(calls).toContain("resume:2");
    expect(calls).toContain("retry:4");
    expect(calls).toContain("cancel:4");
    expect(calls).toContain("clear");
    expect(played).toEqual([[10, 102]]);
  } finally {
    setup.renderer.destroy();
  }
});

test("rows are single-line with right-aligned status and wash focus", async () => {
  const { service } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    const frameLines = setup.captureCharFrame().split("\n");
    const ep1 = frameLines.find((l) => l.includes("Download Show EP1")) ?? "";
    expect(ep1).toContain("45%");
    expect(ep1).toContain("▶ Download Show EP1");
    const waitingIdx = frameLines.findIndex((l) => l.includes("Waiting"));
    expect(waitingIdx).toBeGreaterThan(0);
    expect(frameLines[waitingIdx - 1]!.trim()).toBe("");
    const completedIdx = frameLines.findIndex((l) => l.includes("Completed"));
    expect(frameLines[completedIdx + 1]!.trim()).toBe(""); // blank below group label
    const ep3Idx = frameLines.findIndex((l) => l.includes("Download Show EP3"));
    const ep4Idx = frameLines.findIndex((l) => l.includes("Download Show EP4"));
    expect(ep4Idx).toBe(ep3Idx + 1); // rows consecutive within a group
  } finally {
    setup.renderer.destroy();
  }
});

test("Delete opens the prompt for a done row; esc cancels without calling remove", async () => {
  const { service, calls } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // done EP3
    await setup.renderOnce();
    setup.mockInput.pressKey("DELETE");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Move Download Show EP3 to Trash?");
    expect(frame).toContain("/dl/Download Show EP3.mp4");
    expect(frame).toContain("[enter]");
    expect(frame).toContain("Move to Trash");
    expect(frame).toContain("[esc]");
    const frameLines = frame.split("\n");
    const enterIdx = frameLines.findIndex((l) => l.includes("[enter]"));
    expect(frameLines[enterIdx - 1]!.replaceAll("│", "").trim()).toBe(""); // blank line above the action buttons
    setup.mockInput.pressEscape();
    await new Promise((r) => setTimeout(r, 80)); // lone ESC parses after a short delay
    await setup.renderOnce();
    expect(calls).not.toContain("remove:3");
  } finally {
    setup.renderer.destroy();
  }
});

test("enter confirms removal and shows the status line", async () => {
  const { service, calls } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressArrow("down"); // done EP3
    await setup.renderOnce();
    setup.mockInput.pressKey("DELETE");
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(calls).toContain("remove:3");
    expect(setup.captureCharFrame()).toContain("Removed Download Show EP3 from queue");
  } finally {
    setup.renderer.destroy();
  }
});

test("Delete on a downloading row prompts cancel-and-remove", async () => {
  const { service } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 100, height: 40 });
  try {
    await setup.renderOnce();
    setup.mockInput.pressKey("DELETE");
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Cancel and remove Download Show EP1 from the queue?");
  } finally {
    setup.renderer.destroy();
  }
});

test("long failed-error text truncates and keeps r retry visible at 80 cols", async () => {
  const longErrorRow = row({
    id: 11,
    playableId: 111,
    epLabel: "11",
    status: "failed",
    pid: null,
    error: `ERROR: Unable to download webpage: HTTP Error 403: Forbidden while downloading the video page ${"x".repeat(120)}`,
  });
  const service = {
    subscribe: (cb: (rows: DownloadListRow[], live: Map<number, never>) => void) => {
      cb([longErrorRow], new Map<number, never>());
      return () => {};
    },
    list: () => [longErrorRow],
  } as unknown as DownloadService;
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("r retry");
    const errLine = frame.split("\n").find((l) => l.includes("✗")) ?? "";
    expect(errLine.trimEnd().length).toBeLessThanOrEqual(80);
  } finally {
    setup.renderer.destroy();
  }
});

test("long title truncates to one line and status stays visible at 80 cols", async () => {
  const longRow = row({
    id: 9,
    playableId: 109,
    epLabel: "9",
    status: "queued",
    pid: null,
    titleName: "Download Show With An Extremely Long Title That Goes On And On And On For Testing Truncation",
  });
  const service = {
    subscribe: (cb: (rows: DownloadListRow[], live: Map<number, never>) => void) => {
      cb([longRow], new Map<number, never>());
      return () => {};
    },
    list: () => [longRow],
  } as unknown as DownloadService;
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    const queuedLines = setup.captureCharFrame().split("\n").filter((l) => l.includes("queued"));
    expect(queuedLines).toHaveLength(1);
    expect(queuedLines[0]!.trimEnd().length).toBeLessThanOrEqual(80);
  } finally {
    setup.renderer.destroy();
  }
});
