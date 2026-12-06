import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { Aggregator, Registry, type Provider } from "@tui-stream/core";
import { openDb, runMigrations, PlayableRepo, ProviderRefRepo, TitleRepo } from "@tui-stream/storage";
import { DetailsService } from "../src/services/details";
import { DetailsScreen } from "../src/ui/screens";

function seededService(): { service: DetailsService; titleId: number } {
  const path = join(mkdtempSync(join(tmpdir(), "tui-stream-details-ui-")), "app.db");
  const db = openDb(path);
  runMigrations(db);
  const titles = new TitleRepo(db);
  const refs = new ProviderRefRepo(db);
  const playables = new PlayableRepo(db);
  const title = titles.upsertByProviderRef("lucifer-donghua", {
    kind: "anime",
    name: "The Great Ruler [Da Zhuzai]",
    genres: ["Action", "Fantasy"],
    externalId: "https://luciferdonghua.in/anime/the-great-ruler-2023/",
  });
  const nowIso = new Date().toISOString();
  titles.setDetailsFetchedAt(title.id, nowIso);
  playables.replaceForTitle(
    title.id,
    "lucifer-donghua",
    [
      { externalRef: "https://x/ep-52/", label: "52", number: 52 },
      { externalRef: "https://x/ep-51/", label: "51", number: 51 },
    ],
    nowIso,
  );
  const deadProvider: Provider = {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime"]),
    capabilities: new Set(["DETAILS", "PLAYABLES"]),
    details: async () => {
      throw new Error("must not be called for fresh cache");
    },
    playables: async () => {
      throw new Error("must not be called for fresh cache");
    },
  };
  const service = new DetailsService({
    aggregator: new Aggregator(new Registry([{ provider: deadProvider, priority: 1, enabled: true }])),
    titles,
    refs,
    playables,
  });
  return { service, titleId: title.id };
}

test("DetailsScreen lists seeded episodes with title header and meta", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The Great Ruler [Da Zhuzai]");
    expect(frame).toContain("2 episodes");
    expect(frame).toContain("52");
    expect(frame).toContain("51");
  } finally {
    setup.renderer.destroy();
  }
});

test("pressing Enter on an episode shows the Phase 3 toast (no crash)", async () => {
  const { service, titleId } = seededService();
  const setup = await testRender(<DetailsScreen service={service} titleId={titleId} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Phase 3");
  } finally {
    setup.renderer.destroy();
  }
});
