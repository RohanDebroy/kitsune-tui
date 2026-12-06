import type { Database } from "bun:sqlite";

export interface ShelfLayoutRow {
  shelfId: string;
  position: number;
  enabled: boolean;
}

/** Default Home shelf order (spec §3.1): local shelves first, then Lucifer feeds. */
export const DEFAULT_SHELF_LAYOUT: { shelfId: string; position: number }[] = [
  { shelfId: "continue-watching", position: 0 },
  { shelfId: "new-episodes", position: 1 },
  { shelfId: "watchlist", position: 2 },
  { shelfId: "latest-release", position: 3 },
  { shelfId: "popular-today", position: 4 },
  { shelfId: "top-movies", position: 5 },
  { shelfId: "completed", position: 6 },
  { shelfId: "recommendation", position: 7 },
];

export const SHELF_LABELS: Record<string, string> = {
  "continue-watching": "Continue Watching",
  "new-episodes": "New Episodes",
  watchlist: "My Watchlist",
  "latest-release": "Latest Release",
  "popular-today": "Popular Today",
  "top-movies": "Top Movies",
  completed: "Completed",
  recommendation: "Recommendation",
};

/** Persisted shelf order/visibility (spec §4 `shelf_layout`). Seeded with defaults on first read. */
export class ShelfLayoutRepo {
  constructor(readonly db: Database) {}

  getLayout(): ShelfLayoutRow[] {
    const existing = this.db
      .query<{ shelf_id: string; position: number; enabled: number }, []>(
        "SELECT shelf_id, position, enabled FROM shelf_layout ORDER BY position, shelf_id",
      )
      .all();
    if (existing.length === 0) {
      const insert = this.db.query("INSERT INTO shelf_layout(shelf_id, position, enabled) VALUES (?, ?, 1)");
      const tx = this.db.transaction(() => {
        for (const row of DEFAULT_SHELF_LAYOUT) insert.run(row.shelfId, row.position);
      });
      tx();
      return DEFAULT_SHELF_LAYOUT.map((r) => ({ shelfId: r.shelfId, position: r.position, enabled: true }));
    }
    return existing.map((r) => ({ shelfId: r.shelf_id, position: r.position, enabled: r.enabled === 1 }));
  }

  setEnabled(shelfId: string, enabled: boolean): void {
    // Ensure the row exists (seeds defaults first if this is the very first touch).
    this.getLayout();
    this.db.query("UPDATE shelf_layout SET enabled = ? WHERE shelf_id = ?").run(enabled ? 1 : 0, shelfId);
  }

  /** Swap a shelf with its neighbour; boundary/unknown id = no-op. */
  move(shelfId: string, dir: 1 | -1): void {
    const layout = this.getLayout();
    const idx = layout.findIndex((s) => s.shelfId === shelfId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= layout.length) return;
    const ids = layout.map((s) => s.shelfId);
    const tmp = ids[idx]!;
    ids[idx] = ids[target]!;
    ids[target] = tmp;
    this.setOrder(ids);
  }

  setOrder(shelfIdsInOrder: string[]): void {
    this.getLayout();
    const update = this.db.query("UPDATE shelf_layout SET position = ? WHERE shelf_id = ?");
    const tx = this.db.transaction((ids: string[]) => {
      ids.forEach((id, i) => update.run(i, id));
    });
    tx(shelfIdsInOrder);
  }
}
