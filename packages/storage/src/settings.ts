import type { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";

export type ImageMode = "auto" | "kitty" | "sixel" | "iterm2" | "blocks" | "off";

export interface Settings {
  autoplayNext: boolean;
  watchedAtPct: number;
  prefetchAtPct: number;
  imageMode: ImageMode;
  downloadDir: string;
  cacheLimitMb: number;
  showBanner: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  autoplayNext: true,
  watchedAtPct: 90,
  prefetchAtPct: 90,
  imageMode: "auto",
  downloadDir: join(homedir(), "Videos", "anime"),
  cacheLimitMb: 500,
  showBanner: true,
};

const SETTINGS_KEY = "app";
const IMAGE_MODES: ImageMode[] = ["auto", "kitty", "sixel", "iterm2", "blocks", "off"];

/** Stored as a single JSON blob under settings key "app" (schema_version lives alongside it). */
export class SettingsRepo {
  constructor(readonly db: Database) {}

  get(): Settings {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY);
    if (!row) return { ...DEFAULT_SETTINGS };
    let stored: unknown;
    try {
      stored = JSON.parse(row.value) as unknown;
    } catch {
      return { ...DEFAULT_SETTINGS }; // corrupt blob -> defaults, app must still start (spec §7.4)
    }
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return { ...DEFAULT_SETTINGS };
    return sanitizeSettings(stored as Record<string, unknown>);
  }

  /** Persist the sanitized merge (never the raw patch); returns the effective settings. */
  set(patch: Partial<Settings>): Settings {
    const next = sanitizeSettings({ ...this.get(), ...patch });
    this.db
      .query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)")
      .run(SETTINGS_KEY, JSON.stringify(next));
    return next;
  }
}

/** Merge an untrusted record over defaults, validating each field (garbage in -> defaults/clamps out). */
function sanitizeSettings(stored: Record<string, unknown>): Settings {
  const merged: Settings = { ...DEFAULT_SETTINGS };
  if (typeof stored.autoplayNext === "boolean") merged.autoplayNext = stored.autoplayNext;
  if (typeof stored.showBanner === "boolean") merged.showBanner = stored.showBanner;
  if (typeof stored.downloadDir === "string" && stored.downloadDir.length > 0) merged.downloadDir = stored.downloadDir;
  if (typeof stored.cacheLimitMb === "number" && Number.isFinite(stored.cacheLimitMb) && stored.cacheLimitMb > 0) {
    merged.cacheLimitMb = stored.cacheLimitMb;
  }
  // watchedAtPct: non-numeric -> 90; numeric -> clamp 1..100 (Review Focus: garbage settings)
  merged.watchedAtPct =
    typeof stored.watchedAtPct === "number" && Number.isFinite(stored.watchedAtPct)
      ? Math.min(100, Math.max(1, Math.round(stored.watchedAtPct)))
      : DEFAULT_SETTINGS.watchedAtPct;
  // prefetchAtPct: same contract (default 90; the ≥80% extraction trigger)
  merged.prefetchAtPct =
    typeof stored.prefetchAtPct === "number" && Number.isFinite(stored.prefetchAtPct)
      ? Math.min(100, Math.max(1, Math.round(stored.prefetchAtPct)))
      : DEFAULT_SETTINGS.prefetchAtPct;
  if (IMAGE_MODES.includes(stored.imageMode as ImageMode)) merged.imageMode = stored.imageMode as ImageMode;
  return merged;
}
