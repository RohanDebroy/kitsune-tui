import { expect, test } from "bun:test";
import { createDirectoryPicker, type PickerRunner } from "../src/services/picker";

test("createDirectoryPicker returns undefined off darwin", () => {
  expect(createDirectoryPicker("linux")).toBeUndefined();
  expect(createDirectoryPicker("win32")).toBeUndefined();
});

test("picker resolves the trimmed stdout path and targets osascript choose folder", async () => {
  let capturedFile = "";
  let capturedArgs: string[] = [];
  const run: PickerRunner = async (file, args) => {
    capturedFile = file;
    capturedArgs = args;
    return { stdout: "/tmp/picked\n", stderr: "" };
  };
  const picker = createDirectoryPicker("darwin", run);
  expect(picker).toBeDefined();
  await expect(picker!("/tmp/start")).resolves.toBe("/tmp/picked");
  expect(capturedFile).toBe("osascript");
  expect(capturedArgs[0]).toBe("-e");
  expect(capturedArgs[1]).toContain("choose folder");
  expect(capturedArgs[1]).toContain("/tmp/start");
});

test("picker resolves null on whitespace stdout", async () => {
  const picker = createDirectoryPicker("darwin", async () => ({ stdout: "  \n", stderr: "" }));
  await expect(picker!("/tmp/start")).resolves.toBeNull();
});

test("picker resolves null when the user cancels (-128)", async () => {
  const err = Object.assign(new Error("exit 1"), { stderr: "User canceled. (-128)" });
  const picker = createDirectoryPicker("darwin", async () => {
    throw err;
  });
  await expect(picker!("/tmp/start")).resolves.toBeNull();
});

test("picker rejects on generic runner failure", async () => {
  const picker = createDirectoryPicker("darwin", async () => {
    throw new Error("spawn osascript ENOENT");
  });
  await expect(picker!("/tmp/start")).rejects.toThrow("ENOENT");
});
