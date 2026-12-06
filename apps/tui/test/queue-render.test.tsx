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
  } as unknown as DownloadService;
  return { service, calls };
}

test("renders Downloading/Waiting/Completed sections with live progress", async () => {
  const { service } = stubService();
  const setup = await testRender(<QueueScreen service={service} onPlay={() => {}} />, { width: 90, height: 24 });
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Downloading");
    expect(frame).toContain("Waiting (1)");
    expect(frame).toContain("Completed (2)");
    expect(frame).toContain("45%");
    expect(frame).toContain("Download Show EP3.mp4");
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
    setup.mockInput.pressKey("p"); // play done row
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
