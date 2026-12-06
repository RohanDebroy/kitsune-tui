/** Tiny HTML helpers. No DOM dependency, works in Bun/Node. Ported from the reference core. */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
};

export function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) => {
      const value = NAMED_ENTITIES[name.toLowerCase()];
      return value ?? match;
    });
}

/** Collapse an HTML fragment to plain, whitespace-normalised text. */
export function stripTags(input: string): string {
  return decodeEntities(
    input
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Read an attribute from a single tag string, handling all quote styles. */
export function attr(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
  const match = tag.match(re);
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
}

/** Resolve a possibly-relative URL, returning null when it is unusable. */
export function absolutize(href: string, base: string): string | null {
  const cleaned = decodeEntities(href.trim());
  if (!cleaned || cleaned.startsWith("#") || cleaned.startsWith("javascript:")) return null;
  try {
    return new URL(cleaned, base).toString();
  } catch {
    return null;
  }
}

/** Iterate every opening tag of a given name (attributes only, no children). */
export function* openingTags(html: string, tagName: string): Generator<string> {
  const re = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    yield match[0];
  }
}

/** Best-effort social-card image (og:image / twitter:image), absolutized. */
export function extractImageUrl(html: string, baseUrl: string): string | null {
  for (const tag of openingTags(html, "meta")) {
    const property = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
    if (property !== "og:image" && property !== "twitter:image") continue;
    const content = attr(tag, "content");
    const url = content ? absolutize(content, baseUrl) : null;
    if (url) return url;
  }
  return null;
}

/** Iterate every anchor opening tag. */
export function* anchors(html: string): Generator<string> {
  yield* openingTags(html, "a");
}

/** Normalise JSON-escaped URLs coming out of inline scripts. */
export function unescapeUrl(raw: string): string {
  return decodeEntities(raw.replace(/\\\//g, "/").replace(/\\u0026/gi, "&"));
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}
