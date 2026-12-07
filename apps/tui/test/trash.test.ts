import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moveToTrash, trashDirFor } from "../src/services/trash";

test("trashDirFor maps home-volume and external-volume paths", () => {
  expect(trashDirFor("/Users/x/Videos/a.mkv", "/Users/x", 501)).toBe("/Users/x/.Trash");
  expect(trashDirFor("/Volumes/EXT/v/a.mkv", "/Users/x", 501)).toBe("/Volumes/EXT/.Trashes/501");
});

test("moveToTrash moves the file into ~/.Trash on darwin", async () => {
  const home = mkdtempSync(join(tmpdir(), "tui-stream-trash-"));
  const videos = join(home, "Videos");
  mkdirSync(videos, { recursive: true });
  const src = join(videos, "a.mkv");
  writeFileSync(src, "video-bytes");
  const dest = await moveToTrash(src, { platform: "darwin", home, uid: 501 });
  expect(dest).toBe(join(home, ".Trash", "a.mkv"));
  expect(existsSync(src)).toBe(false);
  expect(readFileSync(dest, "utf8")).toBe("video-bytes");
});

test("moveToTrash suffixes collisions instead of overwriting", async () => {
  const home = mkdtempSync(join(tmpdir(), "tui-stream-trash-"));
  const videos = join(home, "Videos");
  const trash = join(home, ".Trash");
  mkdirSync(videos, { recursive: true });
  mkdirSync(trash, { recursive: true });
  writeFileSync(join(trash, "a.mkv"), "sentinel");
  const src = join(videos, "a.mkv");
  writeFileSync(src, "new-bytes");
  const dest = await moveToTrash(src, { platform: "darwin", home, uid: 501 });
  expect(dest).toBe(join(trash, "a 2.mkv"));
  expect(readFileSync(join(trash, "a.mkv"), "utf8")).toBe("sentinel");
  expect(readFileSync(dest, "utf8")).toBe("new-bytes");
});

test("moveToTrash rejects for a missing source file", async () => {
  const home = mkdtempSync(join(tmpdir(), "tui-stream-trash-"));
  await expect(moveToTrash(join(home, "nope.mkv"), { platform: "darwin", home, uid: 501 })).rejects.toThrow();
});

test("moveToTrash unlinks permanently off darwin", async () => {
  const home = mkdtempSync(join(tmpdir(), "tui-stream-trash-"));
  const src = join(home, "a.mkv");
  writeFileSync(src, "video-bytes");
  const dest = await moveToTrash(src, { platform: "linux", home, uid: 501 });
  expect(dest).toBe("");
  expect(existsSync(src)).toBe(false);
});
