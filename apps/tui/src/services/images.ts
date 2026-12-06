/** Fetch-once poster disk cache (spec §6, narrowed to what OpenTUI doesn't do: it handles decode/protocol/scaling itself). */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Settings } from "@tui-stream/storage";

export type ImageProtocolMode = "auto" | "kitty" | "sixel" | "blocks" | null;

/** Map the settings image-mode onto OpenTUI's protocol values (iterm2 folds into auto; off → null = no images). */
export function protocolForMode(mode: Settings["imageMode"]): ImageProtocolMode {
  switch (mode) {
    case "kitty":
      return "kitty";
    case "sixel":
      return "sixel";
    case "blocks":
      return "blocks";
    case "off":
      return null;
    case "auto":
    case "iterm2":
      return "auto";
  }
}

const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function sniffExt(bytes: Uint8Array, url: string): string {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 4 && ascii(0, 4) === "GIF8") return "gif";
  const m = url.match(/\.(webp|jpg|jpeg|png|gif)(?:[?#]|$)/i);
  return m ? m[1]!.toLowerCase().replace("jpeg", "jpg") : "img";
}

export interface ImageServiceDeps {
  cacheDir?: string;
  fetchFn?: (url: string) => Promise<Response>;
  maxBytes?: () => number;
  userAgent?: string;
  timeoutMs?: number;
}

/**
 * Cache-then-fetch poster bytes. Concurrent ensure() calls for one URL share a
 * single fetch; failures return null and are never cached (next mount retries).
 */
export class ImageService {
  readonly #cacheDir: string;
  readonly #fetchFn: (url: string) => Promise<Response>;
  readonly #maxBytes: () => number;
  readonly #inflight = new Map<string, Promise<Uint8Array | null>>();

  constructor(deps?: ImageServiceDeps) {
    this.#cacheDir = deps?.cacheDir ?? join(homedir(), ".cache", "tui-stream", "images");
    const ua = deps?.userAgent ?? DEFAULT_UA;
    const timeoutMs = deps?.timeoutMs ?? 15_000;
    this.#fetchFn =
      deps?.fetchFn ??
      ((url: string) =>
        fetch(url, { headers: { "user-agent": ua }, signal: AbortSignal.timeout(timeoutMs) }));
    this.#maxBytes = deps?.maxBytes ?? (() => 500 * 1_000_000);
  }

  cacheDirPath(): string {
    return this.#cacheDir;
  }

  async ensure(url: string): Promise<Uint8Array | null> {
    const hash = createHash("sha256").update(url).digest("hex");
    const hit = this.#findCached(hash);
    if (hit) {
      try {
        return new Uint8Array(readFileSync(hit));
      } catch {
        return null;
      }
    }
    const existing = this.#inflight.get(url);
    if (existing) return existing;
    const promise = this.#fetchAndStore(url, hash).finally(() => {
      this.#inflight.delete(url);
    });
    this.#inflight.set(url, promise);
    return promise;
  }

  cacheSizeBytes(): number {
    let total = 0;
    for (const entry of this.#entries()) total += entry.size;
    return total;
  }

  clearCache(): void {
    mkdirSync(this.#cacheDir, { recursive: true });
    for (const entry of this.#entries()) {
      try {
        unlinkSync(join(this.#cacheDir, entry.name));
      } catch {}
    }
  }

  async #fetchAndStore(url: string, hash: string): Promise<Uint8Array | null> {
    let bytes: Uint8Array;
    try {
      const res = await this.#fetchFn(url);
      if (!res.ok) return null;
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
    if (bytes.length === 0) return null;

    const dest = join(this.#cacheDir, `${hash}.${sniffExt(bytes, url)}`);
    try {
      mkdirSync(this.#cacheDir, { recursive: true });
      const tmp = `${dest}.tmp-${process.pid}`;
      writeFileSync(tmp, bytes);
      renameSync(tmp, dest);
    } catch {
      return bytes; // cache write failed — still hand back the bytes for this mount
    }
    this.#evict(dest);
    return bytes;
  }

  #findCached(hash: string): string | null {
    try {
      const name = readdirSync(this.#cacheDir).find((f) => f.startsWith(`${hash}.`) && !f.includes(".tmp-"));
      return name ? join(this.#cacheDir, name) : null;
    } catch {
      return null;
    }
  }

  #entries(): { name: string; size: number; mtimeMs: number }[] {
    try {
      return readdirSync(this.#cacheDir)
        .filter((name) => !name.includes(".tmp-"))
        .map((name) => {
          const st = statSync(join(this.#cacheDir, name));
          return { name, size: st.size, mtimeMs: st.mtimeMs };
        });
    } catch {
      return [];
    }
  }

  #evict(justWritten: string): void {
    try {
      const cap = this.#maxBytes();
      let entries = this.#entries().sort((a, b) => a.mtimeMs - b.mtimeMs);
      let total = entries.reduce((sum, e) => sum + e.size, 0);
      for (const entry of entries) {
        if (total <= cap) break;
        if (join(this.#cacheDir, entry.name) === justWritten && entries.length > 1) continue;
        try {
          unlinkSync(join(this.#cacheDir, entry.name));
          total -= entry.size;
        } catch {}
        entries = entries.filter((e) => e !== entry);
      }
    } catch {}
  }
}
