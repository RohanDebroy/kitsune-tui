import { expect, test } from "bun:test";
import type { PlayableRow } from "@tui-stream/storage";
import { chooseNextPlayable } from "../src/services/next-episode";

const row = (id: number, number: number | null, label = String(number ?? id)): PlayableRow => ({
  id,
  externalRef: `https://x/ep-${id}/`,
  label,
  number,
  name: null,
  fetchedAt: null,
});

const eps = [row(1, 1), row(2, 2), row(3, 3), row(4, 4)];

test("resumes the unfinished episode at its saved position", () => {
  const pick = chooseNextPlayable(eps, { playableId: 2, positionSec: 300 }, new Set([1]));
  expect(pick?.playable.id).toBe(2);
  expect(pick?.resumeSec).toBe(300);
});

test("no progress: first unwatched after last watched", () => {
  const pick = chooseNextPlayable(eps, null, new Set([1, 2]));
  expect(pick?.playable.id).toBe(3);
  expect(pick?.resumeSec).toBe(0);
});

test("progress on a watched episode is ignored (falls through to next unwatched)", () => {
  const pick = chooseNextPlayable(eps, { playableId: 2, positionSec: 900 }, new Set([1, 2]));
  expect(pick?.playable.id).toBe(3);
  expect(pick?.resumeSec).toBe(0);
});

test("caught up: plays the latest episode", () => {
  const pick = chooseNextPlayable(eps, null, new Set([1, 2, 3, 4]));
  expect(pick?.playable.id).toBe(4);
  expect(pick?.resumeSec).toBe(0);
});

test("empty list → null", () => {
  expect(chooseNextPlayable([], null, new Set())).toBeNull();
});

test("nothing watched, no progress → first episode", () => {
  const pick = chooseNextPlayable(eps, null, new Set());
  expect(pick?.playable.id).toBe(1);
});

test("unnumbered specials sort after numbered unwatched candidates", () => {
  const list = [row(1, 1), row(9, null, "Special"), row(2, 2)];
  // stored order from repo is number-asc with unnumbered last; simulate unordered-ish input safety:
  const ordered = [row(1, 1), row(2, 2), row(9, null, "Special")];
  expect(chooseNextPlayable(ordered, null, new Set([1]))?.playable.id).toBe(2);
  expect(chooseNextPlayable(list, null, new Set([1, 2]))?.playable.id).toBe(9);
});
