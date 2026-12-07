import type { Database } from "bun:sqlite";

/** Resume positions (spec §4 `progress`). One row per (title, playable). */
export interface ProgressRow {
  titleId: number;
  playableId: number;
  positionSec: number;
  duration: number | null;
  updatedAt: string;
}

export interface RecentProgressRow extends ProgressRow {
  titleName: string;
  epLabel: string;
}

export class ProgressRepo {
  constructor(readonly db: Database) {}

  upsert(titleId: number, playableId: number, positionSec: number, duration: number | null): void {
    this.db
      .query(
        `INSERT INTO progress(title_id, playable_id, position_sec, duration, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(title_id, playable_id) DO UPDATE SET position_sec = excluded.position_sec,
           duration = excluded.duration, updated_at = excluded.updated_at`,
      )
      .run(titleId, playableId, Math.round(positionSec), duration !== null ? Math.round(duration) : null);
  }

  /** The unfinished playable's progress for a title (most recently updated wins if several exist). */
  getByTitle(titleId: number): ProgressRow | null {
    const row = this.db
      .query<
        { title_id: number; playable_id: number; position_sec: number; duration: number | null; updated_at: string },
        [number]
      >(
        `SELECT title_id, playable_id, position_sec, duration, updated_at FROM progress
         WHERE title_id = ? ORDER BY updated_at DESC, playable_id DESC LIMIT 1`,
      )
      .get(titleId);
    if (!row) return null;
    return {
      titleId: row.title_id,
      playableId: row.playable_id,
      positionSec: row.position_sec,
      duration: row.duration,
      updatedAt: row.updated_at,
    };
  }

  deleteForPlayable(playableId: number): void {
    this.db.query("DELETE FROM progress WHERE playable_id = ?").run(playableId);
  }

  /** Newest progress rows joined with title/episode names (Continue Watching shelf, Phase 4). */
  listRecent(limit: number): RecentProgressRow[] {
    return this.db
      .query<
        {
          title_id: number;
          playable_id: number;
          position_sec: number;
          duration: number | null;
          updated_at: string;
          title_name: string;
          ep_label: string;
        },
        [number]
      >(
        `SELECT p.title_id, p.playable_id, p.position_sec, p.duration, p.updated_at,
                t.name AS title_name, pl.label AS ep_label
         FROM progress p
         JOIN title t ON t.id = p.title_id
         JOIN playable pl ON pl.id = p.playable_id
         ORDER BY p.updated_at DESC, p.playable_id DESC LIMIT ?`,
      )
      .all(limit)
      .map((r) => ({
        titleId: r.title_id,
        playableId: r.playable_id,
        positionSec: r.position_sec,
        duration: r.duration,
        updatedAt: r.updated_at,
        titleName: r.title_name,
        epLabel: r.ep_label,
      }));
  }
}

/** Watched marks (spec §4 `watched`). */
export class WatchedRepo {
  constructor(readonly db: Database) {}

  mark(titleId: number, playableId: number): void {
    this.db
      .query("INSERT OR IGNORE INTO watched(title_id, playable_id) VALUES (?, ?)")
      .run(titleId, playableId);
  }

  unmark(playableId: number): void {
    this.db.query("DELETE FROM watched WHERE playable_id = ?").run(playableId);
  }

  has(playableId: number): boolean {
    const row = this.db
      .query<{ id: number }, [number]>("SELECT playable_id AS id FROM watched WHERE playable_id = ? LIMIT 1")
      .get(playableId);
    return row !== null;
  }

  watchedIdsForTitle(titleId: number): Set<number> {
    const rows = this.db
      .query<{ playable_id: number }, [number]>("SELECT playable_id FROM watched WHERE title_id = ?")
      .all(titleId);
    return new Set(rows.map((r) => r.playable_id));
  }
}
