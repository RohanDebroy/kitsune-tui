import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageService, protocolForMode } from "../src/services/images";

const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);

function setup(opts?: { maxBytes?: number; fetchImpl?: (url: string) => Promise<Response> }) {
  const dir = mkdtempSync(join(tmpdir(), "tui-stream-img-"));
  let fetchCalls = 0;
  const fetchFn = async (url: string): Promise<Response> => {
    fetchCalls++;
    if (opts?.fetchImpl) return opts.fetchImpl(url);
    return new Response(WEBP);
  };
  const service = new ImageService({ cacheDir: dir, fetchFn, maxBytes: () => opts?.maxBytes ?? 500_000_000 });
  return { service, dir, calls: () => fetchCalls };
}

test("ensure fetches once; second call is a disk hit", async () => {
  const { service, calls } = setup();
  const a = await service.ensure("https://img.example/poster/1");
  const b = await service.ensure("https://img.example/poster/1");
  expect(a).toEqual(WEBP);
  expect(b).toEqual(WEBP);
  expect(calls()).toBe(1);
});

test("concurrent ensure() calls dedupe to one fetch", async () => {
  let release!: (r: Response) => void;
  const gate = new Promise<Response>((r) => {
    release = r;
  });
  const dir = mkdtempSync(join(tmpdir(), "tui-stream-img-dedupe-"));
  let fetchCalls = 0;
  const service = new ImageService({
    cacheDir: dir,
    fetchFn: async () => {
      fetchCalls++;
      return gate;
    },
  });
  const p1 = service.ensure("https://img.example/same");
  const p2 = service.ensure("https://img.example/same");
  await new Promise((r) => setTimeout(r, 20));
  expect(fetchCalls).toBe(1);
  release(new Response(WEBP));
  const [a, b] = await Promise.all([p1, p2]);
  expect(a).toEqual(WEBP);
  expect(b).toEqual(WEBP);
});

test("failed fetch → null, nothing cached, next ensure retries", async () => {
  let attempts = 0;
  const { service, dir } = setup({
    fetchImpl: async () => {
      attempts++;
      if (attempts === 1) return new Response("nope", { status: 500 });
      return new Response(JPEG);
    },
  });
  expect(await service.ensure("https://img.example/flaky")).toBeNull();
  expect(readdirSync(dir)).toHaveLength(0);
  expect(await service.ensure("https://img.example/flaky")).toEqual(JPEG);
  expect(attempts).toBe(2);
});

test("extension sniffed from magic bytes (webp bytes under extensionless URL → .webp file)", async () => {
  const { service, dir } = setup();
  await service.ensure("https://img.example/no-extension-here");
  const files = readdirSync(dir);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/\.webp$/);
});

test("eviction: writes over cap evict oldest files until under cap", async () => {
  const big = new Uint8Array(100).fill(7);
  big[0] = 0xff;
  big[1] = 0xd8;
  big[2] = 0xff;
  const { service, dir } = setup({ maxBytes: 150, fetchImpl: async () => new Response(big) });
  await service.ensure("https://img.example/one");
  await service.ensure("https://img.example/two");
  const files = readdirSync(dir);
  expect(files).toHaveLength(1); // oldest evicted, newest kept (100B ≤ 150 cap alone)
  expect(service.cacheSizeBytes()).toBeLessThanOrEqual(150);
});

test("clearCache empties the directory; cacheSizeBytes sums files", async () => {
  const { service, dir } = setup();
  await service.ensure("https://img.example/a");
  await service.ensure("https://img.example/b");
  expect(service.cacheSizeBytes()).toBe(WEBP.length * 2);
  expect(readdirSync(dir)).toHaveLength(2);
  service.clearCache();
  expect(readdirSync(dir)).toHaveLength(0);
  expect(service.cacheSizeBytes()).toBe(0);
  expect(statSync(dir).isDirectory()).toBe(true);
});

test("protocolForMode maps settings modes (iterm2 folds to auto, off → null)", () => {  expect(protocolForMode("auto")).toBe("auto");
  expect(protocolForMode("kitty")).toBe("kitty");
  expect(protocolForMode("sixel")).toBe("sixel");
  expect(protocolForMode("iterm2")).toBe("auto");
  expect(protocolForMode("blocks")).toBe("blocks");
  expect(protocolForMode("off")).toBeNull();
});

test("non-image 200 body (HTML challenge page) is not cached and returns null", async () => {
  const { service, dir, calls } = setup({
    fetchImpl: async () => new Response("<html>Just a moment...</html>", { headers: { "content-type": "text/html" } }),
  });
  expect(await service.ensure("https://img.example/challenged")).toBeNull();
  expect(readdirSync(dir)).toHaveLength(0);
  expect(await service.ensure("https://img.example/challenged")).toBeNull();
  expect(calls()).toBe(2); // retried, not poisoned forever
});

test("poisoned cache hit (HTML stored under hash name) is evicted and refetched", async () => {
  const { service, dir } = setup();
  const url = "https://img.example/poisoned";
  const hash = createHash("sha256").update(url).digest("hex");
  writeFileSync(join(dir, `${hash}.img`), "<html>error page</html>");
  const bytes = await service.ensure(url);
  expect(bytes).toEqual(WEBP);
  const files = readdirSync(dir);
  expect(files.some((f) => f.endsWith(".img"))).toBe(false);
  expect(files.some((f) => f.endsWith(".webp"))).toBe(true);
});
