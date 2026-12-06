import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandHome, validateDownloadDir } from "../src/services/downloadDir";

test("expandHome expands ~ and ~/x, leaves other paths untouched", () => {
  expect(expandHome("~")).toBe(homedir());
  expect(expandHome("~/Videos/anime")).toBe(join(homedir(), "Videos/anime"));
  expect(expandHome("/abs/path")).toBe("/abs/path");
  expect(expandHome("relative/path")).toBe("relative/path");
});

test("validateDownloadDir rejects empty and whitespace-only input", () => {
  expect(validateDownloadDir("")).toEqual({ ok: false, error: "Path is empty." });
  expect(validateDownloadDir("   ")).toEqual({ ok: false, error: "Path is empty." });
});

test("validateDownloadDir rejects relative paths", () => {
  const result = validateDownloadDir("relative/path");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toContain("absolute");
});

test("validateDownloadDir creates a nested absolute directory and normalizes the trailing slash", () => {
  const tmp = mkdtempSync(join(tmpdir(), "tui-stream-dldir-"));
  const result = validateDownloadDir(`${tmp}/a/b/`);
  expect(result).toEqual({ ok: true, path: `${tmp}/a/b` });
  expect(existsSync(`${tmp}/a/b`)).toBe(true);
});

test("validateDownloadDir rejects a path that is an existing file", () => {
  const tmp = mkdtempSync(join(tmpdir(), "tui-stream-dldir-file-"));
  const filePath = join(tmp, "afile");
  writeFileSync(filePath, "x");
  const result = validateDownloadDir(filePath);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toContain("Could not create folder:");
});
