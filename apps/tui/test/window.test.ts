import { expect, test } from "bun:test";
import { windowedSlice } from "../src/ui/screens";

const items = Array.from({ length: 52 }, (_, i) => i + 1);

test("windowedSlice returns everything when it fits", () => {
  expect(windowedSlice(items.slice(0, 3), 0, 10)).toEqual({ slice: [1, 2, 3], start: 0 });
});

test("windowedSlice anchors at top for small cursor", () => {
  const { slice, start } = windowedSlice(items, 0, 10);
  expect(start).toBe(0);
  expect(slice).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("windowedSlice centers on a middle cursor", () => {
  const { slice, start } = windowedSlice(items, 25, 10); // cursor on ep26 (index 25), half=5
  expect(start).toBe(20);
  expect(slice[0]).toBe(21);
  expect(slice.at(-1)).toBe(30);
});

test("windowedSlice clamps at the end for the last cursor", () => {
  const { slice, start } = windowedSlice(items, 51, 10);
  expect(start).toBe(42);
  expect(slice.at(-1)).toBe(52);
});
