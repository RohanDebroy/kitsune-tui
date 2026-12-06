/** Search result parsers (live AJAX, WP REST, ?s= thumbnails). Ported from the reference core (SearchResult → TitleDTO). */

import type { MediaKind, TitleDTO } from "../domain";
import { absolutize, attr, openingTags, stripTags } from "./html";

function kindFromGroup(group: string, postType?: string): MediaKind {
  const g = group.toLowerCase();
  const t = (postType ?? "").toLowerCase();
  if (t === "movie" || g.includes("movie")) return "movie";
  if (g === "anime" || t === "tv" || t === "ona" || t === "ova") return "anime";
  return "other";
}

/** Parse `/wp-json/wp/v2/search` output. */
export function parseWordPressSearch(payload: unknown, baseUrl: string): TitleDTO[] {
  if (!Array.isArray(payload)) return [];

  const results: TitleDTO[] = [];
  for (const raw of payload) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const url = typeof item.url === "string" ? absolutize(item.url, baseUrl) : null;
    const title = typeof item.title === "string" ? stripTags(item.title) : "";
    if (!url || !title) continue;

    const subtype = typeof item.subtype === "string" ? item.subtype : typeof item.type === "string" ? item.type : "result";
    results.push({
      kind: subtype === "anime" ? "anime" : subtype.toLowerCase().includes("movie") ? "movie" : "other",
      name: title,
      externalId: url,
    });
  }

  return results;
}

/** Parse `ts_ac_do_search` live-search AJAX output (`{ group: [{ all: [...] }] }`). */
export function parseLiveSearchResults(payload: unknown, baseUrl: string): TitleDTO[] {
  if (!payload || typeof payload !== "object") return [];

  const results: TitleDTO[] = [];
  for (const [group, value] of Object.entries(payload as Record<string, unknown>)) {
    const buckets = Array.isArray(value) ? value : [value];
    for (const bucket of buckets) {
      if (!bucket || typeof bucket !== "object") continue;
      const items = (bucket as Record<string, unknown>).all;
      if (!Array.isArray(items)) continue;
      for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Record<string, unknown>;
        const url = typeof item.post_link === "string" ? absolutize(item.post_link, baseUrl) : null;
        const title = typeof item.post_title === "string" ? stripTags(item.post_title) : "";
        if (!url || !title) continue;

        const image = typeof item.post_image === "string" ? absolutize(item.post_image, baseUrl) : null;
        const poster = image ? image.replace(/resize=\d+,\d+/, "resize=247,350") : null;
        const genres =
          typeof item.post_genres === "string"
            ? item.post_genres.split(",").map((genre) => genre.trim()).filter(Boolean)
            : [];

        results.push({
          kind: kindFromGroup(group, typeof item.post_type === "string" ? item.post_type : undefined),
          name: title,
          externalId: url,
          ...(poster ? { poster } : {}),
          ...(genres.length > 0 ? { genres } : {}),
          ...(typeof item.post_latest === "string" && item.post_latest ? { latestEpisodeLabel: item.post_latest } : {}),
        });
      }
    }
  }

  return results;
}

/**
 * Map result titles (lowercased) to poster URLs found in search-page HTML.
 * Cards typically carry `<img class="... wp-post-image" title="<same title>">`;
 * WordPress-post-image entries win over other titled images.
 */
export function extractSearchThumbnails(html: string, baseUrl: string): Map<string, string> {
  const entries: { key: string; url: string; preferred: boolean }[] = [];
  for (const tag of openingTags(html, "img")) {
    const title = (attr(tag, "title") ?? "").trim();
    const src = attr(tag, "src");
    if (!title || !src) continue;
    const url = absolutize(src, baseUrl);
    if (!url) continue;
    const classes = (attr(tag, "class") ?? "").split(/\s+/);
    entries.push({ key: title.toLowerCase(), url, preferred: classes.includes("wp-post-image") });
  }
  const byTitle = new Map<string, string>();
  for (const entry of entries.filter((e) => e.preferred)) {
    if (!byTitle.has(entry.key)) byTitle.set(entry.key, entry.url);
  }
  for (const entry of entries) {
    if (!byTitle.has(entry.key)) byTitle.set(entry.key, entry.url);
  }
  return byTitle;
}
