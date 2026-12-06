/** Generic media extraction. Works for any page, independent of site. Ported from the reference core (MediaLink → StreamDTO). */

import type { StreamDTO } from "../domain";
import { attr, openingTags, unescapeUrl } from "./html";

type ParsedMedia = { provider: string; videoId: string | null; canonical: string; embed: string };
type MediaParser = { provider: string; parse(url: URL): ParsedMedia | null };

const DM_HOST = /(^|\.)dailymotion\.com$|^dai\.ly$/i;

const dailymotion: MediaParser = {
  provider: "dailymotion",
  parse(url) {
    if (!DM_HOST.test(url.hostname)) return null;
    const id =
      url.searchParams.get("video") ??
      url.pathname.match(/\/video\/([a-z0-9]+)/i)?.[1] ??
      url.pathname.match(/\/embed\/video\/([a-z0-9]+)/i)?.[1] ??
      (url.hostname === "dai.ly" ? url.pathname.split("/").filter(Boolean)[0] : null);
    if (!id || !/^[a-z0-9]+$/i.test(id)) return null;
    return { provider: "dailymotion", videoId: id, canonical: `https://www.dailymotion.com/video/${id}`, embed: `https://www.dailymotion.com/embed/video/${id}` };
  },
};

const youtube: MediaParser = {
  provider: "youtube",
  parse(url) {
    if (!/(^|\.)youtube(?:-nocookie)?\.com$|^youtu\.be$/i.test(url.hostname)) return null;
    const id =
      url.searchParams.get("v") ??
      url.pathname.match(/\/(?:embed|shorts|live)\/([\w-]+)/)?.[1] ??
      (url.hostname === "youtu.be" ? url.pathname.split("/").filter(Boolean)[0] : null);
    if (!id || !/^[\w-]{6,}$/.test(id)) return null;
    return { provider: "youtube", videoId: id, canonical: `https://www.youtube.com/watch?v=${id}`, embed: `https://www.youtube.com/embed/${id}` };
  },
};

const vimeo: MediaParser = {
  provider: "vimeo",
  parse(url) {
    if (!/(^|\.)vimeo\.com$|^player\.vimeo\.com$/i.test(url.hostname)) return null;
    const id = url.pathname.match(/\/video\/(\d+)/)?.[1] ?? url.pathname.match(/^\/(\d+)/)?.[1];
    if (!id) return null;
    return { provider: "vimeo", videoId: id, canonical: `https://vimeo.com/${id}`, embed: `https://player.vimeo.com/video/${id}` };
  },
};

const direct: MediaParser = {
  provider: "direct",
  parse(url) {
    if (!/\.(?:mp4|m3u8|webm|mkv)(?:$|[?#])/i.test(url.pathname + url.search)) return null;
    return { provider: "direct", videoId: null, canonical: url.toString(), embed: url.toString() };
  },
};

const PARSERS: MediaParser[] = [dailymotion, youtube, vimeo, direct];

function parseCandidate(raw: string, pageUrl: string): ParsedMedia | null {
  let url: URL;
  try {
    url = new URL(unescapeUrl(raw), pageUrl);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  for (const parser of PARSERS) {
    const parsed = parser.parse(url);
    if (parsed) {
      if (parsed.provider === "dailymotion" && /\/player\//i.test(url.pathname)) {
        parsed.embed = url.toString();
      }
      return parsed;
    }
  }
  return null;
}

/** Collect raw media candidate URLs from a page. */
function collectCandidates(html: string, pageUrl: string): string[] {
  const candidates: string[] = [];
  const push = (value: string | null) => {
    if (value) candidates.push(value);
  };

  for (const tag of openingTags(html, "iframe")) {
    push(attr(tag, "src"));
    push(attr(tag, "data-src"));
  }
  for (const tag of openingTags(html, "video")) {
    push(attr(tag, "src"));
    push(attr(tag, "data-src"));
  }
  for (const tag of openingTags(html, "source")) {
    push(attr(tag, "src"));
  }
  for (const tag of openingTags(html, "meta")) {
    const key = (attr(tag, "itemprop") ?? attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
    if (key === "embedurl" || key === "contenturl" || key === "og:video" || key === "og:video:url" || key === "og:video:secure_url" || key === "twitter:player") {
      push(attr(tag, "content"));
    }
  }

  // Dailymotion's player script embeds the id in data-video, not an iframe.
  for (const tag of openingTags(html, "script")) {
    const dataVideo = attr(tag, "data-video") ?? attr(tag, "data-video-id") ?? attr(tag, "data-videoid");
    if (!dataVideo) continue;
    const src = attr(tag, "src") ?? "";
    const playerId = src.match(/\/player\/([a-z0-9]+)\.js/i)?.[1];
    push(playerId ? `https://geo.dailymotion.com/player/${playerId}.html?video=${dataVideo}` : `https://www.dailymotion.com/embed/video/${dataVideo}`);
  }

  const rawRe = /https?:\\?\/\\?\/(?:geo\.)?(?:dailymotion\.com|dai\.ly|youtube(?:-nocookie)?\.com|youtu\.be|vimeo\.com|player\.vimeo\.com)[^\s"'<>\\]+/gi;
  let match: RegExpExecArray | null;
  while ((match = rawRe.exec(html)) !== null) {
    push(unescapeUrl(match[0]));
  }

  return candidates;
}

/** Extract playable stream candidates (StreamDTO: provider + embed URL), deduped in page order. */
export function extractMediaLinks(html: string, pageUrl: string): StreamDTO[] {
  const results: StreamDTO[] = [];
  const seen = new Set<string>();

  for (const candidate of collectCandidates(html, pageUrl)) {
    const parsed = parseCandidate(candidate, pageUrl);
    if (!parsed) continue;
    const key = `${parsed.provider}:${parsed.videoId ?? parsed.canonical}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ provider: parsed.provider, url: parsed.embed });
  }

  return results;
}

/** Merge candidate lists, preserving order and de-duplicating by provider+url. */
export function mergeStreamCandidates(...lists: StreamDTO[][]): StreamDTO[] {
  const merged: StreamDTO[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const candidate of list) {
      const key = `${candidate.provider ?? ""}:${candidate.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(candidate);
    }
  }
  return merged;
}
