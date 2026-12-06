import type { FeedSpec, PlayableDTO, StreamDTO, TitleDTO } from "@tui-stream/core";

/**
 * Phase 1 fixture data — replaced by live scraping in Phase 2.
 * URLs mirror real site shapes (including the site's own "subtilte" typo) to pin verbatim handling.
 */
export const FIXTURE_TITLES: TitleDTO[] = [
  {
    kind: "anime",
    name: "The Great Ruler [Da Zhuzai]",
    aliases: ["Da Zhuzai"],
    genres: ["Action", "Fantasy"],
    status: "Airing",
    latestEpisodeLabel: "52",
    poster: null,
    externalId: "https://luciferdonghua.in/anime/the-great-ruler-2023/",
  },
  {
    kind: "anime",
    name: "Martial Universe Season 7",
    aliases: ["Wu Dong Qian Kun"],
    genres: ["Action", "Martial Arts"],
    status: "Airing",
    latestEpisodeLabel: "14",
    poster: null,
    externalId: "https://luciferdonghua.in/anime/martial-universe-season-7/",
  },
];

export const FIXTURE_FEEDS: FeedSpec[] = [
  { id: "latest-release", title: "Latest Release" },
  { id: "popular-today", title: "Popular Today" },
  { id: "top-movies", title: "Top Movies" },
  { id: "completed", title: "Completed" },
  { id: "recommendation", title: "Recommendation" },
];

export const FIXTURE_FEED_ITEMS: Record<string, TitleDTO[]> = {
  "latest-release": FIXTURE_TITLES,
  "popular-today": [],
  "top-movies": [],
  completed: [],
  recommendation: [],
};

const GREAT_RULER_EPS: PlayableDTO[] = [
  { externalRef: "https://luciferdonghua.in/the-great-ruler-da-zhuzai-episode-1-subtitle/", label: "1", number: 1 },
  { externalRef: "https://luciferdonghua.in/the-great-ruler-da-zhuzai-episode-2-subtitle/", label: "2", number: 2 },
  // Intentional verbatim typo from the live site's ep map.
  { externalRef: "https://luciferdonghua.in/the-great-ruler-da-zhuzai-episode-52-subtilte/", label: "3", number: 3 },
];

export const FIXTURE_PLAYABLES: Record<string, PlayableDTO[]> = {
  "https://luciferdonghua.in/anime/the-great-ruler-2023/": GREAT_RULER_EPS,
};

export const FIXTURE_STREAMS: StreamDTO[] = [
  { provider: "dailymotion", url: "https://www.dailymotion.com/video/fixture-great-ruler-ep1" },
  { serverName: "ADS FREE", url: "https://luciferdonghua.in/v/2/" },
];
