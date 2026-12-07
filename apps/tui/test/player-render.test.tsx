import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { PlaybackSnapshot } from "../src/services/playback";
import { MiniPlayer, PlayerScreen, UpNextScreen, WatchedBanner } from "../src/ui/player";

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

test("UpNextScreen shows next episode + countdown and Enter plays", async () => {
  let played = false;
  const setup = await testRender(
    <UpNextScreen
      snap={snap({ status: "ended", nextPlayable: { playableId: 11, label: "36", posterUrl: null } })}
      secondsLeft={5}
      onPlayNow={() => {
        played = true;
      }}
      onCancel={() => {}}
      onEpisodes={() => {}}
    />,
    { width: 80, height: 16 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Up Next");
    expect(frame).toContain("36");
    expect(frame).toContain("Playing in 5s");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(played).toBe(true);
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

test("UpNextScreen requests the next-episode poster image", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { ImageService } = await import("../src/services/images");
  const fetched: string[] = [];
  const images = new ImageService({
    cacheDir: join(mkdtempSync(join(tmpdir(), "tui-stream-upnext-img-")), "cache"),
    fetchFn: async (url: string) => {
      fetched.push(url);
      return new Response(Uint8Array.from({ length: 16 }, (_, i) => i));
    },
  });
  const setup = await testRender(
    <UpNextScreen
      snap={snap({
        status: "ended",
        nextPlayable: { playableId: 11, label: "36", posterUrl: "https://img.example/next.webp" },
      })}
      secondsLeft={5}
      images={images}
      protocol="blocks"
      onPlayNow={() => {}}
      onCancel={() => {}}
      onEpisodes={() => {}}
    />,
    { width: 80, height: 16 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 150));
    await setup.renderOnce();
    expect(fetched).toContain("https://img.example/next.webp");
    expect(setup.captureCharFrame()).toContain("36");
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer renders title, position, progress and transport glyphs", async () => {
  const setup = await testRender(
    <MiniPlayer
      snap={snap({ queueLength: 52, queueIndex: 4, status: "paused", paused: true })}
      onTogglePause={() => {}}
      onNext={() => {}}
      onPrev={() => {}}
      onExpand={() => {}}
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
  } finally {
    setup.renderer.destroy();
  }
});

test("MiniPlayer renders nothing when the queue is empty", async () => {
  const setup = await testRender(
    <MiniPlayer snap={snap({ queueLength: 0, queueIndex: -1 })} onTogglePause={() => {}} onNext={() => {}} onPrev={() => {}} onExpand={() => {}} />,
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
