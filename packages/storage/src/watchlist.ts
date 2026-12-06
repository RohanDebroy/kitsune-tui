import type { Database } from "bun:sqlite";
import type { TitleRow } from "./titles";

/** Watchlist marks (spec §4 `watchlist`), newest-added first. */
export class WatchlistRepo {
  constructor(readonly db: Database) {}

  add(titleId: number): void {
    this.db.query("INSERT OR IGNORE INTO watchlist(title_id) VALUES (?)").run(titleId);
  }

  remove(titleId: number): void {
    this.db.query("DELETE FROM watchlist WHERE title_id = ?").run(titleId);
  }

  has(titleId: number): boolean {
    const row = this.db
      .query<{ id: number }, [number]>("SELECT title_id AS id FROM watchlist WHERE title_id = ? LIMIT 1")
      .get(titleId);
    return row !== null;
  }

  listIds(): number[] {
    return this.db
      .query<{ title_id: number }, []>("SELECT title_id FROM watchlist ORDER BY added_at DESC, title_id DESC")
      .all()
      .map((r) => r.title_id);
  }

  listTitles(): TitleRow[] {
    const rows = this.db
      .query<
        {
          id: number; kind: string; name: string; match_key: string; aliases: string; year: number | null;
          synopsis: string | null; poster: string | null; banner: string | null; genres: string;
          status: string | null; details_fetched_at: string | null; created_at: string; updated_at: string;
        },
        []
      >(
        `SELECT t.id, t.kind, t.name, t.match_key, t.aliases, t.year, t.synopsis, t.poster, t.banner,
                t.genres, t.status, t.details_fetched_at, t.created_at, t.updated_at
         FROM watchlist w JOIN title t ON t.id = w.title_id
         ORDER BY w.added_at DESC, w.title_id DESC`,
      )
      .all();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      matchKey: r.match_key,
      aliases: JSON.parse(r.aliases) as string[],
      year: r.year,
      synopsis: r.synopsis,
      poster: r.poster,
      banner: r.banner,
      genres: JSON.parse(r.genres) as string[],
      status: r.status,
      detailsFetchedAt: r.details_fetched_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }
}
