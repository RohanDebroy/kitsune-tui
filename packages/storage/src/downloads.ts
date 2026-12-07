import type { Database } from "bun:sqlite";

export type DownloadStatus = "queued" | "downloading" | "paused" | "done" | "failed" | "cancelled";

export interface DownloadRow {
  id: number;
  titleId: number;
  playableId: number;
  path: string | null;
  status: DownloadStatus;
  bytesDone: number;
  bytesTotal: number;
  pid: number | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DownloadListRow extends DownloadRow {
  titleName: string;
  epLabel: string;
}

interface DbRow {
  id: number;
  title_id: number;
  playable_id: number;
  path: string | null;
  status: string;
  bytes_done: number;
  bytes_total: number;
  pid: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = "id, title_id, playable_id, path, status, bytes_done, bytes_total, pid, error, created_at, updated_at";

function toRow(r: DbRow): DownloadRow {
  return {
    id: r.id,
    titleId: r.title_id,
    playableId: r.playable_id,
    path: r.path,
    status: r.status as DownloadStatus,
    bytesDone: r.bytes_done,
    bytesTotal: r.bytes_total,
    pid: r.pid,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Persistent download queue (spec §3.8/§7.2). Queue order = created_at ASC (id tiebreak). */
export class DownloadRepo {
  constructor(readonly db: Database) {}

  /**
   * Idempotent enqueue: an existing queued/downloading/paused/done row for the
   * playable is returned as-is; a failed/cancelled row is reset to queued.
   */
  enqueue(titleId: number, playableId: number): DownloadRow {
    const latest = this.activeForPlayable(playableId);
    if (latest) {
      if (latest.status === "failed" || latest.status === "cancelled") {
        this.update(latest.id, { status: "queued", error: null, pid: null });
        return this.get(latest.id)!;
      }
      return latest;
    }
    const inserted = this.db
      .query<{ id: number }, [number, number]>(
        `INSERT INTO downloads(title_id, playable_id, status, created_at, updated_at)
         VALUES (?, ?, 'queued', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING id`,
      )
      .get(titleId, playableId);
    return this.get(inserted!.id)!;
  }

  get(id: number): DownloadRow | null {
    const row = this.db.query<DbRow, [number]>(`SELECT ${COLUMNS} FROM downloads WHERE id = ?`).get(id);
    return row ? toRow(row) : null;
  }

  list(): DownloadListRow[] {
    return this.db
      .query<DbRow & { title_name: string; ep_label: string }, []>(
        `SELECT d.id, d.title_id, d.playable_id, d.path, d.status, d.bytes_done, d.bytes_total, d.pid,
                d.error, d.created_at, d.updated_at, t.name AS title_name, p.label AS ep_label
         FROM downloads d
         JOIN title t ON t.id = d.title_id
         JOIN playable p ON p.id = d.playable_id
         ORDER BY d.created_at ASC, d.id ASC`,
      )
      .all()
      .map((r) => ({ ...toRow(r), titleName: r.title_name, epLabel: r.ep_label }));
  }

  update(
    id: number,
    patch: Partial<Pick<DownloadRow, "path" | "status" | "bytesDone" | "bytesTotal" | "pid" | "error">>,
  ): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.path !== undefined) { sets.push("path = ?"); values.push(patch.path); }
    if (patch.status !== undefined) { sets.push("status = ?"); values.push(patch.status); }
    if (patch.bytesDone !== undefined) { sets.push("bytes_done = ?"); values.push(Math.round(patch.bytesDone)); }
    if (patch.bytesTotal !== undefined) { sets.push("bytes_total = ?"); values.push(Math.round(patch.bytesTotal)); }
    if (patch.pid !== undefined) { sets.push("pid = ?"); values.push(patch.pid); }
    if (patch.error !== undefined) { sets.push("error = ?"); values.push(patch.error); }
    if (sets.length === 0) return;
    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
    values.push(id);
    this.db.query(`UPDATE downloads SET ${sets.join(", ")} WHERE id = ?`).run(...(values as never[]));
  }

  /** Move a queued/paused row one step towards the front (-1) or back (+1) among actionable rows. */
  move(id: number, dir: 1 | -1): void {
    const rows = this.db
      .query<{ id: number; created_at: string }, []>(
        `SELECT id, created_at FROM downloads
         WHERE status IN ('queued', 'paused') ORDER BY created_at ASC, id ASC`,
      )
      .all();
    const idx = rows.findIndex((r) => r.id === id);
    if (idx === -1) return;
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= rows.length) return;
    const order = rows.map((r) => r.id);
    [order[idx], order[swapIdx]] = [order[swapIdx]!, order[idx]!];
    const base = Date.parse(rows[0]!.created_at);
    const baseMs = Number.isNaN(base) ? Date.now() : base;
    const update = this.db.query("UPDATE downloads SET created_at = ? WHERE id = ?");
    const tx = this.db.transaction((ids: number[]) => {
      ids.forEach((rowId, i) => update.run(new Date(baseMs + i * 1_000).toISOString(), rowId));
    });
    tx(order);
  }

  /** Delete done + cancelled rows (their files stay on disk). */
  clearDone(): void {
    this.db.query("DELETE FROM downloads WHERE status IN ('done', 'cancelled')").run();
  }

  deleteById(id: number): void {
    this.db.query("DELETE FROM downloads WHERE id = ?").run(id);
  }

  /** Latest row for a playable (any status), or null. */
  activeForPlayable(playableId: number): DownloadRow | null {
    const row = this.db
      .query<DbRow, [number]>(`SELECT ${COLUMNS} FROM downloads WHERE playable_id = ? ORDER BY id DESC LIMIT 1`)
      .get(playableId);
    return row ? toRow(row) : null;
  }

  donePathForPlayable(playableId: number): string | null {
    const row = this.db
      .query<{ path: string | null }, [number]>(
        "SELECT path FROM downloads WHERE playable_id = ? AND status = 'done' ORDER BY id DESC LIMIT 1",
      )
      .get(playableId);
    return row?.path ?? null;
  }
}
