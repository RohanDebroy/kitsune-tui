import type { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";

export type PosterSize = "small" | "medium" | "large";
export type ImageMode = "auto" | "kitty" | "sixel" | "iterm2" | "blocks" | "off";

export interface Settings {
  autoplayNext: boolean;
  watchedAtPct: number;
  posterSize: PosterSize;
  imageMode: ImageMode;
  downloadDir: string;
  cacheLimitMb: number;
  showBanner: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  autoplayNext: true,
  watchedAtPct: 90,
  posterSize: "medium",
  imageMode: "auto",
  downloadDir: join(homedir(), "Videos", "anime"),
  cacheLimitMb: 500,
  showBanner: true,
};

const SETTINGS_KEY = "app";
const POSTER_SIZES: PosterSize[] = ["small", "medium", "large"];
const IMAGE_MODES: ImageMode[] = ["auto", "kitty", "sixel", "iterm2", "blocks", "off"];

/** Stored as a single JSON blob under settings key "app" (schema_version lives alongside it). */
export class SettingsRepo {
  constructor(readonly db: Database) {}

  get(): Settings {
    const merged: Settings = { ...DEFAULT_SETTINGS };
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY);
    if (!row) return merged;
    let stored: Record<string, unknown>;
    try {
      stored = JSON.parse(row.value) as Record<string, unknown>;
    } catch {
      return merged; // corrupt blob -> defaults, app must still start (spec §7.4)
    }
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
    if (POSTER_SIZES.includes(stored.posterSize as PosterSize)) merged.posterSize = stored.posterSize as PosterSize;
    if (IMAGE_MODES.includes(stored.imageMode as ImageMode)) merged.imageMode = stored.imageMode as ImageMode;
    return merged;
  }

  /** Persist a patch over current effective settings; returns the merged result. */
  set(patch: Partial<Settings>): Settings {
    const next: Settings = { ...this.get(), ...patch };
    this.db
      .query("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)")
      .run(SETTINGS_KEY, JSON.stringify(next));
    return this.get();
  }
}
