import type { FeedSpec, Fetcher, PlayableDTO, Provider, StreamDTO, TitleDTO } from "@tui-stream/core";
import { FIXTURE_FEED_ITEMS, FIXTURE_FEEDS, FIXTURE_PLAYABLES, FIXTURE_STREAMS, FIXTURE_TITLES } from "./fixtures";

/**
 * Lucifer Donghua adapter — Phase 1 stub serving fixtures (spec §8).
 * Phase 2 replaces the bodies with the ported live implementation
 * (live-search AJAX + WP REST, homepage feeds, luciferEpMap discovery,
 * media/mirror extraction) behind the same Provider contract.
 */
export function createLuciferProvider(fetcher?: Fetcher): Provider {
  void fetcher; // accepted for interface symmetry; unused until Phase 2
  return {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime", "movie"]),
    capabilities: new Set(["SEARCH", "FEEDS", "DETAILS", "PLAYABLES", "RESOLVE"]),

    async search(query: string, page: number): Promise<TitleDTO[]> {
      if (page > 1) return [];
      const q = query.trim().toLowerCase();
      if (!q) return [];
      return FIXTURE_TITLES.filter(
        (t) => t.name.toLowerCase().includes(q) || (t.aliases ?? []).some((a) => a.toLowerCase().includes(q)),
      );
    },

    async feeds(): Promise<FeedSpec[]> {
      return FIXTURE_FEEDS;
    },

    async feed(feedId: string, _page: number): Promise<TitleDTO[]> {
      return FIXTURE_FEED_ITEMS[feedId] ?? [];
    },

    async details(ref: string): Promise<TitleDTO> {
      const found = FIXTURE_TITLES.find((t) => t.externalId === ref);
      if (!found) throw new Error(`unknown fixture ref: ${ref}`);
      return found;
    },

    async playables(ref: string): Promise<PlayableDTO[]> {
      return [...(FIXTURE_PLAYABLES[ref] ?? [])].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    },

    async resolve(_playableRef: string): Promise<StreamDTO[]> {
      return FIXTURE_STREAMS;
    },
  };
}

export const luciferProvider: Provider = createLuciferProvider();
