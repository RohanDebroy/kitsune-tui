/** Canonical DTOs — every provider adapter translates its service into these types (spec §5). Nothing above the adapter layer sees provider-specific data. */

export type MediaKind = "anime" | "movie" | "show" | "other";

export interface TitleDTO {
  kind: MediaKind;
  name: string;
  aliases?: string[];
  year?: number;
  synopsis?: string | null;
  poster?: string | null;
  banner?: string | null;
  genres?: string[];
  status?: string | null;
  latestEpisodeLabel?: string | null;
  /** Provider-native id (slug, URL, numeric id — provider's choice). */
  externalId: string;
}

export interface PlayableDTO {
  /** Provider-native episode reference (episode page URL for Lucifer). Used verbatim — never synthesized. */
  externalRef: string;
  label: string;
  number?: number;
  name?: string | null;
}

export interface StreamDTO {
  url: string;
  provider?: string;
  serverName?: string | null;
  headers?: Record<string, string>;
}

export interface FeedSpec {
  id: string;
  title: string;
}

/** Normalized title for fuzzy matching (spec §5.2 step 2): lowercase, punctuation → space, collapsed. */
export function normalizeTitleKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
