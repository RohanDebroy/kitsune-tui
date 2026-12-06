/** Homepage section discovery (poster rows). Ported from the reference core. */

import { absolutize, attr, stripTags } from "./html";

export interface HomeItem {
  title: string;
  url: string;
  thumbnail?: string;
  /** Episode badge text, e.g. "Ep 112 [4K]". */
  badge?: string;
  /** Card type label, e.g. "TV", "ONA", "MOVIE". */
  kind?: string;
}

export interface HomeSection {
  title: string;
  items: HomeItem[];
}

const SECTION_TITLES = new Map<string, string>([
  ["popular today", "Popular Today"],
  ["latest release", "Latest Release"],
  ["top movies", "Top Movies"],
  ["completed", "Completed"],
  ["recommendation", "Recommendation"],
]);
const MAX_ITEMS = 12;

function cardFromAnchor(attrs: string, inner: string, baseUrl: string): HomeItem | null {
  const href = attr(attrs, "href");
  if (!href) return null;
  const url = absolutize(href, baseUrl);
  if (!url) return null;
  const img = inner.match(/<img\b([^>]*)>/i);
  if (!img) return null;
  const thumbnail = attr(img[1]!, "src");
  const thumbUrl = thumbnail ? absolutize(thumbnail, baseUrl) : null;
  const title = (attr(attrs, "title") ?? "").trim() || stripTags(inner);
  if (!title) return null;
  const badgeMatch = inner.match(/<span[^>]*class="[^"]*\bepx\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
  const typeMatch = inner.match(/<div[^>]*class="[^"]*\btypez\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  return {
    title,
    url,
    ...(thumbUrl ? { thumbnail: thumbUrl } : {}),
    ...(badgeMatch ? { badge: stripTags(badgeMatch[1]!) } : {}),
    ...(typeMatch ? { kind: stripTags(typeMatch[1]!) } : {}),
  };
}

/** Parse allowlisted homepage sections and their poster cards. */
export function parseHomeSections(html: string, baseUrl: string): HomeSection[] {
  const headings = [...html.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h[23]>/gi)].map((match) => ({
    index: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
    level: match[1],
    text: stripTags(match[2]!).trim().toLowerCase(),
  }));
  const isBoundary = (h: (typeof headings)[number]) => h.level === "3" || SECTION_TITLES.has(h.text);

  const sections: HomeSection[] = [];
  const seenTitles = new Set<string>();
  headings.forEach((heading, position) => {
    const display = SECTION_TITLES.get(heading.text);
    if (!display || seenTitles.has(display)) return;
    seenTitles.add(display);
    const next = headings.slice(position + 1).find(isBoundary);
    const segment = html.slice(heading.end, next?.index ?? html.length);
    const items: HomeItem[] = [];
    const seen = new Set<string>();
    for (const anchor of segment.matchAll(/<a\b([^>]*\bitemprop=["']url["'][^>]*)>([\s\S]*?)<\/a>/gi)) {
      const item = cardFromAnchor(anchor[1]!, anchor[2]!, baseUrl);
      if (!item || seen.has(item.url)) continue;
      seen.add(item.url);
      items.push(item);
      if (items.length >= MAX_ITEMS) break;
    }
    if (items.length > 0) sections.push({ title: display, items });
  });
  return sections;
}
