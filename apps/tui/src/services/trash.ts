/** Move downloaded files to the macOS Trash (spec §6): per-volume `.Trash`/`.Trashes/<uid>` via rename; non-darwin falls back to permanent unlink. */

import { existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";

/** Trash directory for a file: home volume → `<home>/.Trash`, external volumes → `/Volumes/<name>/.Trashes/<uid>`. */
export function trashDirFor(filePath: string, home: string, uid: number): string {
  const match = filePath.match(/^(\/Volumes\/[^/]+)\//);
  if (!match) return join(home, ".Trash");
  return join(match[1]!, ".Trashes", String(uid));
}

export interface TrashOptions {
  platform?: string;
  home?: string;
  uid?: number;
}

export async function moveToTrash(
  filePath: string,
  opts?: TrashOptions,
): Promise<string> {
  const platform = opts?.platform ?? process.platform;
  if (platform !== "darwin") {
    unlinkSync(filePath);
    return "";
  }
  const home = opts?.home ?? homedir();
  const uid = opts?.uid ?? (typeof process.getuid === "function" ? process.getuid() : 501);
  const dir = trashDirFor(filePath, home, uid);
  mkdirSync(dir, { recursive: true });
  const name = basename(filePath);
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let dest = join(dir, name);
  for (let n = 2; existsSync(dest); n++) {
    dest = join(dir, `${stem} ${n}${ext}`);
  }
  renameSync(filePath, dest);
  return dest;
}
