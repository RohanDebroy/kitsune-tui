/** Generic episode discovery helpers, usable by any site adapter. Ported from the reference core (EpisodeRef → PlayableDTO). */

import type { PlayableDTO } from "../domain";
import type { Fetcher } from "../net";
import { absolutize, anchors, attr, openingTags, stripTags } from "./html";

const EPISODE_RE = /(?:episode|(?<![a-z])ep)[\s._-]*(?:no\.?|number|#)?[\s._-]*(\d+(?:\.\d+)?)/i;
const SHARE_HOST_RE = /(?:facebook|twitter|x\.com|t\.me|telegram|whatsapp|pinterest|reddit|linkedin)\./i;

export function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export function sameUrl(a: string, b: string): boolean {
  return normalizeUrl(a) === normalizeUrl(b);
}

function matchEpisode(value: string): number | null {
  const match = value.match(EPISODE_RE);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : null;
}

/** Best-effort numeric order for an episode label/URL. */
export function episodeNumber(label: string, url: string): number | undefined {
  const fromLabel = label.match(/(\d+(?:\.\d+)?)/)?.[1];
  return (
    matchEpisode(label) ??
    matchEpisode(url) ??
    (fromLabel ? Number(fromLabel) : undefined)
  );
}

export function labelFromUrl(url: string): string | null {
  const number = matchEpisode(url);
  return number === null ? null : String(number);
}

export function dedupeEpisodes(episodes: PlayableDTO[]): PlayableDTO[] {
  const seen = new Set<string>();
  const result: PlayableDTO[] = [];
  for (const episode of episodes) {
    // Key includes the number: range-entry expansions share one URL across
    // several episode numbers (e.g. a combined "1 to 3" video) and must survive.
    const key = `${normalizeUrl(episode.externalRef)}|${episode.number ?? ""}`;
    if (!episode.externalRef || seen.has(key)) continue;
    seen.add(key);
    result.push(episode);
  }
  return result;
}

export function sortEpisodes(episodes: PlayableDTO[]): PlayableDTO[] {
  return episodes
    .map((episode, index) => ({ episode, index }))
    .sort((a, b) => {
      const aNum = a.episode.number ?? Number.POSITIVE_INFINITY;
      const bNum = b.episode.number ?? Number.POSITIVE_INFINITY;
      if (aNum !== bNum) return aNum - bNum;
      return a.index - b.index;
    })
    .map(({ episode }) => episode);
}

/** Generic "this looks like an episode link" scan over anchor tags. */
export function extractGenericEpisodeLinks(html: string, baseUrl: string): PlayableDTO[] {
  const results: PlayableDTO[] = [];
  const seen = new Set<string>();

  for (const tag of anchors(html)) {
    const href = attr(tag, "href");
    if (!href) continue;
    const url = absolutize(href, baseUrl);
    if (!url || SHARE_HOST_RE.test(url)) continue;

    const inUrl = matchEpisode(url);
    if (inUrl === null) continue;

    const key = normalizeUrl(url);
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ label: String(inUrl), externalRef: url, number: inUrl });
  }

  return results;
}

function matchesNext(tag: string): boolean {
  const rel = (attr(tag, "rel") ?? "").toLowerCase();
  if (rel.split(/\s+/).includes("next")) return true;
  const aria = (attr(tag, "aria-label") ?? "").toLowerCase();
  if (aria === "next" || aria === "next episode") return true;
  const className = (attr(tag, "class") ?? "").toLowerCase();
  return /(?:^|\s)(?:next|next-post|nav-next|episode-next)(?:\s|$)/.test(className);
}

function matchesPrev(tag: string): boolean {
  const rel = (attr(tag, "rel") ?? "").toLowerCase();
  if (rel.split(/\s+/).includes("prev") || rel.split(/\s+/).includes("previous")) return true;
  const aria = (attr(tag, "aria-label") ?? "").toLowerCase();
  if (aria === "prev" || aria === "previous" || aria === "previous episode") return true;
  const className = (attr(tag, "class") ?? "").toLowerCase();
  return /(?:^|\s)(?:prev|previous|prev-post|nav-prev|episode-prev)(?:\s|$)/.test(className);
}

function findRelLink(html: string, baseUrl: string, tagName: "a" | "link", predicate: (tag: string) => boolean): string | null {
  for (const tag of openingTags(html, tagName)) {
    if (!predicate(tag)) continue;
    const href = attr(tag, "href");
    if (!href) continue;
    const url = absolutize(href, baseUrl);
    if (url) return url;
  }
  return null;
}

export function extractNextUrl(html: string, baseUrl: string): string | null {
  return findRelLink(html, baseUrl, "link", matchesNext) ?? findRelLink(html, baseUrl, "a", matchesNext);
}

export function extractPrevUrl(html: string, baseUrl: string): string | null {
  return findRelLink(html, baseUrl, "link", matchesPrev) ?? findRelLink(html, baseUrl, "a", matchesPrev);
}

export function genericNeighbourUrls(html: string, baseUrl: string): string[] {
  return [extractNextUrl(html, baseUrl), extractPrevUrl(html, baseUrl)].filter((url): url is string => Boolean(url));
}

export function extractTitleFromHtml(html: string): string | null {
  const h1 = html.match(/<h1[^>]*class=["'][^"']*(?:entry-title|post-title|video-title)[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) return stripTags(h1[1]!) || null;

  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  if (og) return stripTags(og[1]!) || null;

  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (title) return stripTags(title[1]!) || null;

  return null;
}

export function extractSeriesTitleFromHtml(html: string): string | null {
  const title = extractTitleFromHtml(html);
  if (!title) return null;
  return (
    title
      .replace(/\s*[-|–]\s*lucifer\s*donghua.*$/i, "")
      .replace(/\s*episode\s*\d+(?:\.\d+)?.*$/i, "")
      .replace(/\s*ep\.?\s*\d+(?:\.\d+)?.*$/i, "")
      .trim() || null
  );
}

/** Mirror/server selector: any <select> that looks like a server picker. */
export function extractMirrorOptions(html: string, baseUrl: string): { name: string; url: string }[] {
  const selectRe = /<select\b[^>]*>([\s\S]*?)<\/select>/gi;
  let selectMatch: RegExpExecArray | null;
  while ((selectMatch = selectRe.exec(html)) !== null) {
    const openTag = selectMatch[0].slice(0, selectMatch[0].indexOf(">") + 1);
    const identity = `${attr(openTag, "class") ?? ""} ${attr(openTag, "name") ?? ""} ${attr(openTag, "id") ?? ""}`;
    if (!/mirror|server|source|video-?option/i.test(identity)) continue;

    const options: { name: string; url: string }[] = [];
    const optionsBody = selectMatch[1]!;
    const optionRe = /<option\b[^>]*>([\s\S]*?)<\/option>/gi;
    let optionMatch: RegExpExecArray | null;
    while ((optionMatch = optionRe.exec(optionsBody)) !== null) {
      const value = attr(optionMatch[0], "value");
      if (!value) continue;
      const url = absolutize(value, baseUrl);
      if (!url) continue;
      options.push({ name: stripTags(optionMatch[1]!) || url, url });
    }
    if (options.length > 0) return options;
  }
  return [];
}

/**
 * Walk next/prev links to assemble an episode list when the page does not
 * expose one. Bounded by maxPages so a bad page cannot run away.
 */
export async function crawlNeighbourhood(
  fetcher: Fetcher,
  seed: string,
  opts: { maxPages: number; neighbourUrls?: (html: string, url: string) => string[] },
): Promise<PlayableDTO[]> {
  const queue: string[] = [seed];
  const visited = new Set<string>();
  const found: PlayableDTO[] = [];

  while (queue.length > 0 && visited.size < opts.maxPages) {
    const nextUrl = queue.shift();
    if (!nextUrl) break;
    const key = normalizeUrl(nextUrl);
    if (visited.has(key)) continue;
    visited.add(key);

    let page;
    try {
      page = await fetcher.get(nextUrl);
    } catch {
      continue;
    }

    const base = page.finalUrl;
    found.push(...extractGenericEpisodeLinks(page.html, base));

    if (matchEpisode(nextUrl) !== null) {
      const num = matchEpisode(nextUrl);
      found.push({ label: labelFromUrl(nextUrl) ?? "current", externalRef: nextUrl, ...(num !== null ? { number: num } : {}) });
    }

    const neighbours = opts.neighbourUrls ? opts.neighbourUrls(page.html, base) : genericNeighbourUrls(page.html, base);
    for (const neighbour of neighbours) {
      if (!visited.has(normalizeUrl(neighbour))) queue.push(neighbour);
    }
  }

  const result = dedupeEpisodes(found);
  if (!result.some((ep) => sameUrl(ep.externalRef, seed))) {
    const num = matchEpisode(seed);
    result.push({ label: labelFromUrl(seed) ?? "current", externalRef: seed, ...(num !== null ? { number: num } : {}) });
  }
  return sortEpisodes(result);
}
