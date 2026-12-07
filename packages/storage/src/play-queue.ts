import type { Database } from "bun:sqlite";

/** One queued episode (spec §4): ordered play queue persisted across restarts. */
export interface PlayQueueEntry {
  titleId: number;
  playableId: number;
}

export class PlayQueueRepo {
  constructor(readonly db: Database) {}

  load(): { entries: PlayQueueEntry[]; currentIndex: number } {
    const rows = this.db
      .query<{ title_id: number; playable_id: number; position: number }, []>(
        "SELECT position, title_id, playable_id FROM play_queue ORDER BY position ASC",
      )
      .all();
    const state = this.db
      .query<{ current_index: number }, [number]>("SELECT current_index FROM play_queue_state WHERE id = 1")
      .get(1);
    return {
      entries: rows.map((r) => ({ titleId: r.title_id, playableId: r.playable_id })),
      currentIndex: state?.current_index ?? 0,
    };
  }

  save(entries: PlayQueueEntry[], currentIndex: number): void {
    this.db.transaction(() => {
      this.db.query("DELETE FROM play_queue").run();
      const insert = this.db.query(
        "INSERT INTO play_queue(position, title_id, playable_id) VALUES (?, ?, ?)",
      );
      entries.forEach((e, i) => insert.run(i, e.titleId, e.playableId));
      this.db
        .query("INSERT OR REPLACE INTO play_queue_state(id, current_index) VALUES (1, ?)")
        .run(currentIndex);
    })();
  }

  clear(): void {
    this.db.transaction(() => {
      this.db.query("DELETE FROM play_queue").run();
      this.db.query("DELETE FROM play_queue_state").run();
    })();
  }
}
