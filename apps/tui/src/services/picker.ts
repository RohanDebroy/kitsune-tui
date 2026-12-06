/** Native directory picker (spec §6): macOS Finder panel via `osascript` `choose folder`, injected process runner for tests. Resolves `null` on user cancel, rejects on real errors (caller falls back to the text editor). */

import { execFile } from "node:child_process";

export type DirectoryPicker = (initialDir: string) => Promise<string | null>;

export type PickerRunner = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: PickerRunner = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, (error, stdout, stderr) => {
      if (error) {
        const err = error as Error & { stderr?: string };
        err.stderr = String(stderr ?? "");
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });

function pickerScript(initialDir: string): string {
  const withDefault = initialDir
    ? ` default location (POSIX file "${initialDir.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" as alias)`
    : "";
  return `POSIX path of (choose folder with prompt "Choose download directory"${withDefault})`;
}

function isCancelError(cause: unknown): boolean {
  const err = cause as { message?: string; stderr?: string } | null;
  const text = `${err?.stderr ?? ""} ${err?.message ?? (cause instanceof Error ? cause.message : String(cause))}`;
  return /-128|User canceled/i.test(text);
}

export function createDirectoryPicker(platform: string, run: PickerRunner = defaultRunner): DirectoryPicker | undefined {
  if (platform !== "darwin") return undefined;
  return async (initialDir: string) => {
    try {
      const { stdout } = await run("osascript", ["-e", pickerScript(initialDir)]);
      const picked = stdout.trim();
      return picked ? picked : null;
    } catch (cause) {
      if (isCancelError(cause)) return null;
      throw cause;
    }
  };
}
