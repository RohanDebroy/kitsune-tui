/** Lucifer Donghua adapter (luciferdonghua.in) — live implementation. Ported from the reference adapter, adapted to the Provider contract + Fetcher. */

import {
  absolutize,
  anchors,
  attr,
  crawlNeighbourhood,
  dedupeEpisodes,
  episodeNumber,
  extractGenericEpisodeLinks,
  extractImageUrl,
  extractMediaLinks,
  extractMirrorOptions,
  extractNextUrl,
  extractPrevUrl,
  extractSearchThumbnails,
  extractSeriesTitleFromHtml,
  genericNeighbourUrls,
  mergeStreamCandidates,
  openingTags,
  parseHomeSections,
  parseLiveSearchResults,
  parseWordPressSearch,
  sameUrl,
  sortEpisodes,
  stripTags,
  type FeedSpec,
  type Fetcher,
  type PlayableDTO,
  type Provider,
  type StreamDTO,
  type TitleDTO,
} from "@tui-stream/core";

const FEEDS: FeedSpec[] = [
  { id: "popular-today", title: "Popular Today" },
  { id: "latest-release", title: "Latest Release" },
  { id: "top-movies", title: "Top Movies" },
  { id: "completed", title: "Completed" },
  { id: "recommendation", title: "Recommendation" },
];

const FEED_TITLE_BY_ID = new Map(FEEDS.map((f) => [f.id, f.title]));

/**
 * The site sometimes encodes several episodes as ONE entry with a range label
 * (e.g. "1 to 3" → a combined video page). Expand it into one row per episode
 * number, disambiguated by a URL fragment (never sent to the server) so DB
 * uniqueness and dedupe keep all rows while resolve() fetches the same page.
 */
function expandRangeLabel(ep: PlayableDTO): PlayableDTO[] {
  const m = ep.label.match(/^\s*(\d+)\s*(?:to|–|—|-)\s*(\d+)\s*$/i);
  if (!m) return [ep];
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!(end > start) || end - start > 20) return [ep];
  const rows: PlayableDTO[] = [];
  for (let n = start; n <= end; n++) {
    rows.push({ label: String(n), externalRef: `${ep.externalRef}#ep${n}`, number: n });
  }
  return rows;
}

/** Parse the inline `window.luciferEpMap = { url: label }` map. URLs are used verbatim (site typos included). */
export function parseEpisodeMap(html: string, baseUrl: string): PlayableDTO[] {
  const match = html.match(/window\.luciferEpMap\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!match) return [];

  const raw = match[1]!;
  let parsed: Record<string, string> | null = null;
  try {
    parsed = JSON.parse(raw) as Record<string, string>;
  } catch {
    try {
      parsed = JSON.parse(raw.replace(/,\s*}/g, "}")) as Record<string, string>;
    } catch {
      parsed = null;
    }
  }

  if (!parsed) {
    parsed = {};
    const pairRe = /"((?:[^"\\]|\\.)*)"\s*:\s*"([^"]*)"/g;
    let pair: RegExpExecArray | null;
    while ((pair = pairRe.exec(raw)) !== null) {
      parsed[pair[1]!.replace(/\\\//g, "/")] = pair[2]!;
    }
  }

  const episodes: PlayableDTO[] = [];
  for (const [rawUrl, label] of Object.entries(parsed)) {
    const url = absolutize(rawUrl.replace(/\\\//g, "/"), baseUrl);
    if (!url) continue;
    const text = String(label);
    const number = episodeNumber(text, url);
    episodes.push({ label: text, externalRef: url, ...(number !== undefined ? { number } : {}) });
  }

  return sortEpisodes(dedupeEpisodes(episodes.flatMap(expandRangeLabel)));
}

/** Parse `.lucifer-epcard` / `.lucifer-epnum` anchor cards. */
export function parseEpisodeCards(html: string, baseUrl: string): PlayableDTO[] {
  const episodes: PlayableDTO[] = [];
  for (const tag of anchors(html)) {
    const className = (attr(tag, "class") ?? "").toLowerCase();
    if (!/lucifer-epcard|\bepcard\b|lucifer-epnum|\bepnum\b/.test(className)) continue;

    const href = attr(tag, "href");
    if (!href) continue;
    const url = absolutize(href, baseUrl);
    if (!url) continue;

    const label =
      attr(tag, "data-label") ?? attr(tag, "data-episode") ?? attr(tag, "data-num") ?? attr(tag, "title") ?? "";
    const number = episodeNumber(label, url);
    episodes.push({
      label: label.trim() || stripTags(tag) || "?",
      externalRef: url,
      ...(number !== undefined ? { number } : {}),
    });
  }

  return sortEpisodes(dedupeEpisodes(episodes.flatMap(expandRangeLabel)));
}

function finish(episodes: PlayableDTO[], startRef: string): PlayableDTO[] {
  const deduped = sortEpisodes(dedupeEpisodes(episodes));
  const startNumber = episodeNumber("", startRef);
  if (startNumber !== undefined && !deduped.some((ep) => sameUrl(ep.externalRef, startRef))) {
    deduped.push({ label: String(startNumber), externalRef: startRef, number: startNumber });
  }
  return sortEpisodes(deduped);
}

export function createLuciferProvider(fetcher: Fetcher, opts?: { origin?: string; enrichmentTimeoutMs?: number }): Provider {
  const origin = (opts?.origin ?? "https://luciferdonghua.in").replace(/\/+$/, "");
  const enrichmentTimeoutMs = opts?.enrichmentTimeoutMs ?? 3_000;

  async function discoverEpisodes(ref: string): Promise<PlayableDTO[]> {
    const entry = await fetcher.get(ref);
    const base = entry.finalUrl;

    const fromMap = parseEpisodeMap(entry.html, base);
    if (fromMap.length > 1) return finish(fromMap, ref);

    const fromCards = parseEpisodeCards(entry.html, base);
    if (fromCards.length > 1) return finish(fromCards, ref);

    // Hub/listing pages don't carry the episode map; fetch the newest episode and read its map.
    const local = extractGenericEpisodeLinks(entry.html, base);
    if (local.length > 0) {
      const newest = local.reduce((best, ep) => ((ep.number ?? -1) > (best.number ?? -1) ? ep : best), local[0]!);
      try {
        const episodePage = await fetcher.get(newest.externalRef);
        const map = parseEpisodeMap(episodePage.html, episodePage.finalUrl);
        if (map.length > 1) return finish(map, ref);
      } catch {
        // fall through to local links / crawl
      }
      if (local.length > 1) return finish(local, ref);
    }

    return crawlNeighbourhood(fetcher, ref, {
      maxPages: 100,
      neighbourUrls: (html, url) => genericNeighbourUrls(html, url),
    });
  }

  async function search(query: string, page: number): Promise<TitleDTO[]> {
    // Preferred (page 1): the theme's live-search AJAX endpoint — posters, genres, latest episode in one JSON response.
    if (fetcher.post && page === 1) {
      try {
        const result = await fetcher.post(
          `${origin}/wp-admin/admin-ajax.php`,
          `action=ts_ac_do_search&ts_ac_query=${encodeURIComponent(query).replace(/%20/g, "+")}`,
        );
        if (result.status < 400) {
          const results = parseLiveSearchResults(JSON.parse(result.html) as unknown, origin);
          if (results.length > 0) return results;
        }
      } catch {
        // fall through to WP REST
      }
    }

    const url = `${origin}/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=20&page=${page}`;
    const result = await fetcher.get(url);
    if (result.status >= 400) throw new Error(`Search failed: HTTP ${result.status}`);

    let payload: unknown;
    try {
      payload = JSON.parse(result.html) as unknown;
    } catch {
      throw new Error("Search endpoint returned invalid JSON");
    }
    const results = parseWordPressSearch(payload, origin);

    // REST search has no images; the ?s= HTML page carries poster thumbnails keyed by title. Best-effort,
    // hard-bounded: a hanging enrichment page must never eat the search results budget.
    try {
      const enrichment = await Promise.race([
        fetcher.get(`${origin}/?s=${encodeURIComponent(query)}`).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), enrichmentTimeoutMs)),
      ]);
      if (enrichment && enrichment.status < 400) {
        const thumbs = extractSearchThumbnails(enrichment.html, enrichment.finalUrl);
        for (const title of results) {
          const thumbnail = thumbs.get(title.name.trim().toLowerCase());
          if (thumbnail && !title.poster) title.poster = thumbnail;
        }
      }
    } catch {
      // enrichment is best-effort
    }

    return results;
  }

  return {
    id: "lucifer-donghua",
    name: "Lucifer Donghua",
    kinds: new Set(["anime", "movie"]),
    capabilities: new Set(["SEARCH", "FEEDS", "DETAILS", "PLAYABLES", "RESOLVE"]),

    search,

    async feeds(): Promise<FeedSpec[]> {
      return FEEDS;
    },

    async feed(feedId: string, _page: number): Promise<TitleDTO[]> {
      const title = FEED_TITLE_BY_ID.get(feedId);
      if (!title) return [];
      const home = await fetcher.get(`${origin}/`);
      if (home.status >= 400) throw new Error(`Feed failed: HTTP ${home.status}`);
      const section = parseHomeSections(home.html, home.finalUrl || origin).find((s) => s.title === title);
      if (!section) return [];
      return section.items.map((item) => ({
        kind: (item.kind ?? "").toUpperCase().includes("MOVIE") ? "movie" : "anime",
        name: item.title,
        externalId: item.url,
        ...(item.thumbnail ? { poster: item.thumbnail } : {}),
        ...(item.badge ? { latestEpisodeLabel: item.badge } : {}),
      }));
    },

    async details(ref: string): Promise<TitleDTO> {
      const page = await fetcher.get(ref);
      if (page.status >= 400) throw new Error(`details failed: HTTP ${page.status}`);
      let poster: string | null = null;
      for (const tag of openingTags(page.html, "img")) {
        const classes = (attr(tag, "class") ?? "").split(/\s+/);
        if (!classes.includes("wp-post-image")) continue;
        const src = attr(tag, "src");
        poster = src ? absolutize(src, page.finalUrl) : null;
        if (poster) break;
      }
      poster ??= extractImageUrl(page.html, page.finalUrl);
      return {
        kind: "anime",
        name: extractSeriesTitleFromHtml(page.html) ?? "Unknown title",
        externalId: ref,
        poster,
      };
    },

    playables: discoverEpisodes,

    async resolve(playableRef: string): Promise<StreamDTO[]> {
      const page = await fetcher.get(playableRef);
      if (page.status >= 400) throw new Error(`resolve failed: HTTP ${page.status}`);
      const media = extractMediaLinks(page.html, page.finalUrl);
      const servers: StreamDTO[] = extractMirrorOptions(page.html, page.finalUrl).map((s) => ({
        serverName: s.name,
        url: s.url,
      }));
      return mergeStreamCandidates(media, servers);
    },
  };
}
