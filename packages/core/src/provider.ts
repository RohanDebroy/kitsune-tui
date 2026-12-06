import type { FeedSpec, MediaKind, PlayableDTO, StreamDTO, TitleDTO } from "./domain";

/** Capabilities an adapter declares; the aggregator only calls what is declared (spec §5). */
export type Capability = "SEARCH" | "FEEDS" | "DETAILS" | "PLAYABLES" | "RESOLVE";

export interface Provider {
  readonly id: string;
  readonly name: string;
  readonly kinds: ReadonlySet<MediaKind>;
  readonly capabilities: ReadonlySet<Capability>;

  search?(query: string, page: number): Promise<TitleDTO[]>;
  feeds?(): Promise<FeedSpec[]>;
  feed?(feedId: string, page: number): Promise<TitleDTO[]>;
  details?(ref: string): Promise<TitleDTO>;
  playables?(ref: string): Promise<PlayableDTO[]>;
  /** Ordered stream candidates — the aggregator/playback tries them in order with mirror fallback. */
  resolve?(playableRef: string): Promise<StreamDTO[]>;
}
