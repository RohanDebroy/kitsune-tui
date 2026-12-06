import type { Database } from "bun:sqlite";
import { normalizeTitleKey, type PlayableDTO, type TitleDTO } from "@tui-stream/core";

/** camelCase row shape over the snake_case `title` table (aliases/genres are JSON text). */
export interface TitleRow {
  id: number;
  kind: string;
  name: string;
  matchKey: string;
  aliases: string[];
  year: number | null;
  synopsis: string | null;
  poster: string | null;
  banner: string | null;
  genres: string[];
  status: string | null;
  detailsFetchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface TitleDbRow {
  id: number;
  kind: string;
  name: string;
  match_key: string;
  aliases: string;
  year: number | null;
  synopsis: string | null;
  poster: string | null;
  banner: string | null;
  genres: string;
  status: string | null;
  details_fetched_at: string | null;
  created_at: string;
  updated_at: string;
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return []; // hand-corrupted cell -> empty, never throw out of a read path
  }
}

function toTitleRow(r: TitleDbRow): TitleRow {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    matchKey: r.match_key,
    aliases: parseStringArray(r.aliases),
    year: r.year,
    synopsis: r.synopsis,
    poster: r.poster,
    banner: r.banner,
    genres: parseStringArray(r.genres),
    status: r.status,
    detailsFetchedAt: r.details_fetched_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const TITLE_COLUMNS = "id, kind, name, match_key, aliases, year, synopsis, poster, banner, genres, status, details_fetched_at, created_at, updated_at";

export class TitleRepo {
  constructor(readonly db: Database) {}

  /** Insert, or update the title already attached to (provider, externalId). Returns the row. */
  upsertByProviderRef(providerId: string, dto: TitleDTO): TitleRow {
    const upsert = this.db.transaction((provider: string, d: TitleDTO): TitleRow => {
      const ref = this.db
        .query<{ title_id: number }, [string, string]>(
          "SELECT title_id FROM provider_ref WHERE provider = ? AND external_id = ?",
        )
        .get(provider, d.externalId);

      const aliases = JSON.stringify(d.aliases ?? []);
      const genres = JSON.stringify(d.genres ?? []);
      const matchKey = normalizeTitleKey(d.name);
      let id: number;
      if (ref) {
        id = ref.title_id;
        this.db
          .query(
            `UPDATE title SET kind = ?, name = ?, match_key = ?, aliases = ?, year = ?, synopsis = ?,
             poster = ?, banner = ?, genres = ?, status = ?, updated_at = datetime('now') WHERE id = ?`,
          )
          .run(d.kind, d.name, matchKey, aliases, d.year ?? null, d.synopsis ?? null, d.poster ?? null, d.banner ?? null, genres, d.status ?? null, id);
      } else {
        const inserted = this.db
          .query<
            { id: number },
            [string, string, string, string, number | null, string | null, string | null, string | null, string, string | null]
          >(
            `INSERT INTO title(kind, name, match_key, aliases, year, synopsis, poster, banner, genres, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          )
          .get(d.kind, d.name, matchKey, aliases, d.year ?? null, d.synopsis ?? null, d.poster ?? null, d.banner ?? null, genres, d.status ?? null);
        id = inserted!.id;
        this.db
          .query("INSERT INTO provider_ref(title_id, provider, external_id) VALUES (?, ?, ?)")
          .run(id, provider, d.externalId);
      }
      return this.get(id)!;
    });
    return upsert(providerId, dto);
  }

  get(id: number): TitleRow | null {
    const row = this.db.query<TitleDbRow, [number]>(`SELECT ${TITLE_COLUMNS} FROM title WHERE id = ?`).get(id);
    return row ? toTitleRow(row) : null;
  }

  list(): TitleRow[] {
    return this.db
      .query<TitleDbRow, []>(`SELECT ${TITLE_COLUMNS} FROM title ORDER BY name`)
      .all()
      .map(toTitleRow);
  }

  /** Exact match on the maintained match_key column (fuzzy matching lands with a second provider). */
  findByNameKey(key: string): TitleRow | null {
    const row = this.db
      .query<TitleDbRow, [string]>(`SELECT ${TITLE_COLUMNS} FROM title WHERE match_key = ? LIMIT 1`)
      .get(key);
    return row ? toTitleRow(row) : null;
  }

  findByProviderRef(provider: string, externalId: string): TitleRow | null {
    const row = this.db
      .query<TitleDbRow, [string, string]>(
        `SELECT t.id, t.kind, t.name, t.match_key, t.aliases, t.year, t.synopsis, t.poster, t.banner,
                t.genres, t.status, t.details_fetched_at, t.created_at, t.updated_at
         FROM title t JOIN provider_ref r ON r.title_id = t.id
         WHERE r.provider = ? AND r.external_id = ? LIMIT 1`,
      )
      .get(provider, externalId);
    return row ? toTitleRow(row) : null;
  }

  setDetailsFetchedAt(id: number, iso: string): void {
    this.db
      .query("UPDATE title SET details_fetched_at = ?, updated_at = datetime('now') WHERE id = ?")
      .run(iso, id);
  }
}

export interface ProviderRefRow {
  provider: string;
  externalId: string;
  confidence: number;
  manual: boolean;
}

export class ProviderRefRepo {
  constructor(readonly db: Database) {}

  upsert(titleId: number, provider: string, externalId: string, confidence = 1, manual = false): void {
    this.db
      .query(
        `INSERT INTO provider_ref(title_id, provider, external_id, confidence, manual) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider, external_id) DO UPDATE SET title_id = excluded.title_id,
           confidence = excluded.confidence, manual = excluded.manual`,
      )
      .run(titleId, provider, externalId, confidence, manual ? 1 : 0);
  }

  listForTitle(titleId: number): ProviderRefRow[] {
    return this.db
      .query<{ provider: string; external_id: string; confidence: number; manual: number }, [number]>(
        "SELECT provider, external_id, confidence, manual FROM provider_ref WHERE title_id = ? ORDER BY provider",
      )
      .all(titleId)
      .map((r) => ({ provider: r.provider, externalId: r.external_id, confidence: r.confidence, manual: r.manual === 1 }));
  }
}

export interface PlayableRow {
  id: number;
  externalRef: string;
  label: string;
  number: number | null;
  name: string | null;
  fetchedAt: string | null;
}

export class PlayableRepo {
  constructor(readonly db: Database) {}

  /**
   * Replace the cached episode list for (title, provider) atomically, stamping fetched_at.
   * Rows are matched by external_ref and UPDATED in place (ids preserved) so progress/
   * watched rows survive a refresh; only refs that vanished are deleted (their
   * progress/watched cascade away with them, which is correct).
   */
  replaceForTitle(titleId: number, provider: string, items: PlayableDTO[], fetchedAtIso: string = new Date().toISOString()): void {
    const tx = this.db.transaction((tid: number, prov: string, list: PlayableDTO[], stamp: string) => {
      const existing = this.db
        .query<{ id: number; external_ref: string }, [number, string]>(
          "SELECT id, external_ref FROM playable WHERE title_id = ? AND provider = ?",
        )
        .all(tid, prov);
      const byRef = new Map(existing.map((r) => [r.external_ref, r.id]));

      const deduped = new Map<string, PlayableDTO>();
      for (const item of list) if (!deduped.has(item.externalRef)) deduped.set(item.externalRef, item);

      for (const row of existing) {
        if (!deduped.has(row.external_ref)) {
          this.db.query("DELETE FROM playable WHERE id = ?").run(row.id);
        }
      }

      const insert = this.db.query(
        "INSERT INTO playable(title_id, provider, external_ref, label, number, name, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      const update = this.db.query(
        "UPDATE playable SET label = ?, number = ?, name = ?, fetched_at = ? WHERE id = ?",
      );
      for (const item of deduped.values()) {
        const existingId = byRef.get(item.externalRef);
        if (existingId !== undefined) {
          update.run(item.label, item.number ?? null, item.name ?? null, stamp, existingId);
        } else {
          insert.run(tid, prov, item.externalRef, item.label, item.number ?? null, item.name ?? null, stamp);
        }
      }
    });
    tx(titleId, provider, items, fetchedAtIso);
  }

  /** Newest fetched_at among the title's playables, or null when none are cached. */
  latestFetchedAt(titleId: number): string | null {
    const row = this.db
      .query<{ v: string | null }, [number]>("SELECT MAX(fetched_at) AS v FROM playable WHERE title_id = ?")
      .get(titleId);
    return row?.v ?? null;
  }

  listForTitle(titleId: number): PlayableRow[] {
    return this.db
      .query<
        { id: number; external_ref: string; label: string; number: number | null; name: string | null; fetched_at: string | null },
        [number]
      >(
        `SELECT id, external_ref, label, number, name, fetched_at FROM playable
         WHERE title_id = ? ORDER BY number IS NULL, number, id`,
      )
      .all(titleId)
      .map((r) => ({ id: r.id, externalRef: r.external_ref, label: r.label, number: r.number, name: r.name, fetchedAt: r.fetched_at }));
  }
}
