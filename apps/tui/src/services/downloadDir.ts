/** Download-directory path handling (spec §4.3): `~` expansion shared with the download service, plus validation/creation for the Settings editor. */

import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

export type DownloadDirValidation = { ok: true; path: string } | { ok: false; error: string };

/** Trim → expand `~` → require absolute → create the folder. Persistence is the caller's job. */
export function validateDownloadDir(candidate: string): DownloadDirValidation {
  const trimmed = candidate.trim();
  if (!trimmed) return { ok: false, error: "Path is empty." };
  const expanded = expandHome(trimmed);
  if (!expanded.startsWith("/")) return { ok: false, error: "Use an absolute path or ~/…" };
  const normalized = expanded.length > 1 ? expanded.replace(/\/+$/, "") : expanded;
  try {
    mkdirSync(normalized, { recursive: true });
    if (!statSync(normalized).isDirectory()) {
      return { ok: false, error: `Could not create folder: ${normalized} is not a directory` };
    }
  } catch (cause) {
    return {
      ok: false,
      error: `Could not create folder: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
  return { ok: true, path: normalized };
}
