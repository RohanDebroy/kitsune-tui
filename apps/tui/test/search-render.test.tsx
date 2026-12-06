import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import type { TitleRow } from "@tui-stream/storage";
import type { SearchService } from "../src/services/search";
import { ImageService } from "../src/services/images";
import { SearchScreen } from "../src/ui/screens";

function row(over: Partial<TitleRow>): TitleRow {
  return {
    id: 1,
    kind: "anime",
    name: "Alpha Show",
    matchKey: "alpha show",
    aliases: [],
    year: 2024,
    synopsis: "Alpha synopsis text for preview testing purposes here.",
    poster: "https://img.example/alpha.webp",
    banner: null,
    genres: ["Action", "Fantasy"],
    status: "airing",
    detailsFetchedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...over,
  };
}

const ROWS: TitleRow[] = [
  row({ id: 1, name: "Alpha Show", poster: "https://img.example/alpha.webp" }),
  row({ id: 2, name: "Beta Show", matchKey: "beta show", poster: "https://img.example/beta.webp", synopsis: null }),
  row({ id: 3, name: "Gamma Show", matchKey: "gamma show", poster: null, synopsis: null, year: null, genres: [] }),
  row({ id: 4, name: "Delta Show", matchKey: "delta show", poster: null, synopsis: null }),
];

function stubService(): SearchService {
  return {
    search: async (q: string) => ROWS.filter((r) => r.name.toLowerCase().includes(q.toLowerCase())),
    lastErrors: () => [],
  } as unknown as SearchService;
}

function stubImages() {
  const fetched: string[] = [];
  const images = new ImageService({
    cacheDir: join(mkdtempSync(join(tmpdir(), "tui-stream-search-img-")), "cache"),
    fetchFn: async (url: string) => {
      fetched.push(url);
      return new Response(Uint8Array.from({ length: 16 }, (_, i) => i));
    },
  });
  return { images, fetched };
}

async function renderSearch(
  dims: { width: number; height: number },
  opened: number[],
  images?: ImageService,
) {
  const setup = await testRender(
    <SearchScreen
      service={stubService()}
      focused
      inputLocked={false}
      {...(images ? { images, protocol: "blocks" as const } : {})}
      onOpen={(id) => opened.push(id)}
      onPlayNext={() => {}}
    />,
    dims,
  );
  await setup.renderOnce();
  await setup.mockInput.typeText("show");
  await new Promise((r) => setTimeout(r, 450)); // debounce 300ms + search
  await setup.renderOnce();
  return setup;
}

const markerLine = (setup: Awaited<ReturnType<typeof testRender>>) =>
  setup.captureCharFrame().split("\n").find((l) => l.includes("▶")) ?? "";

test("results render as list blocks with marker; preview shows focused synopsis + fetches poster", async () => {
  const opened: number[] = [];
  const { images, fetched } = stubImages();
  const setup = await renderSearch({ width: 120, height: 40 }, opened, images);
  try {
    const frame = setup.captureCharFrame();
    expect(markerLine(setup)).toContain("Alpha Show"); // first result focused
    expect(frame).toContain("Beta Show");
    expect(frame).toContain("Alpha synopsis text"); // preview synopsis (wide)
    await new Promise((r) => setTimeout(r, 150));
    expect(fetched).toContain("https://img.example/alpha.webp"); // preview poster fetched
  } finally {
    setup.renderer.destroy();
  }
});

test("narrow terminal hides preview (no synopsis text)", async () => {
  const opened: number[] = [];
  const setup = await renderSearch({ width: 80, height: 24 }, opened);
  try {
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Alpha Show");
    expect(frame).not.toContain("Alpha synopsis");
  } finally {
    setup.renderer.destroy();
  }
});

test("mouse: click focuses row, click again opens; wheel steps one item", async () => {
  const opened: number[] = [];
  const setup = await renderSearch({ width: 100, height: 40 }, opened);
  try {
    expect(markerLine(setup)).toContain("Alpha Show");
    await setup.mockMouse.click(10, 9); // second row block (Beta; below bordered input + spacer)
    await setup.renderOnce();
    expect(markerLine(setup)).toContain("Beta Show");
    expect(opened).toEqual([]);

    await setup.mockMouse.click(10, 9); // already focused -> open
    await setup.renderOnce();
    expect(opened).toEqual([2]);

    await setup.mockMouse.scroll(10, 10, "down"); // wheel -> Gamma
    await setup.renderOnce();
    expect(markerLine(setup)).toContain("Gamma Show");
  } finally {
    setup.renderer.destroy();
  }
});

test("Enter opens the selected row", async () => {
  const opened: number[] = [];
  const setup = await renderSearch({ width: 100, height: 40 }, opened);
  try {
    setup.mockInput.pressArrow("down");
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(opened).toEqual([2]);
  } finally {
    setup.renderer.destroy();
  }
});

test("searching state: spinner appears while fetch is in flight, clears after", async () => {
  const slowService = {
    search: async () => {
      await new Promise((r) => setTimeout(r, 700));
      return ROWS;
    },
    lastErrors: () => [],
  } as unknown as SearchService;
  const setup = await testRender(
    <SearchScreen service={slowService} focused inputLocked={false} onOpen={() => {}} />,
    { width: 100, height: 40 },
  );
  try {
    await setup.renderOnce();
    await setup.mockInput.typeText("show");
    await new Promise((r) => setTimeout(r, 150)); // debounce+fetch still pending
    await setup.renderOnce();
    const during = setup.captureCharFrame();
    expect(during).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/); // braille spinner glyph
    expect(during).toContain("searching");

    await new Promise((r) => setTimeout(r, 900)); // fetch resolves
    await setup.renderOnce();
    const after = setup.captureCharFrame();
    expect(after).toContain("Alpha Show");
    expect(after).not.toContain("searching");
  } finally {
    setup.renderer.destroy();
  }
});
