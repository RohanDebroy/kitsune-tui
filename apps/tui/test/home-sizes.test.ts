import { expect, test } from "bun:test";
import { heroPosterSize, homePosterSizes } from "../src/ui/screens";

test("tall terminals get the full fixed sizes", () => {
  for (const h of [36, 50, 80]) {
    const s = homePosterSizes(h);
    expect(s.feed).toEqual({ w: 16, h: 12 });
    expect(s.continueWatching).toEqual({ w: 18, h: 14 });
  }
});

test("short terminals shrink proportionally to the floors", () => {
  const s = homePosterSizes(24);
  expect(s.feed).toEqual({ w: 12, h: 9 });
  expect(s.continueWatching).toEqual({ w: 12, h: 9 }); // floor equals feed's; tiering kicks in ≥30 rows
});

test("sizes grow monotonically with height between floor and base", () => {
  const at24 = homePosterSizes(24);
  const at30 = homePosterSizes(30);
  const at36 = homePosterSizes(36);
  for (const key of ["feed", "continueWatching"] as const) {
    expect(at30[key].h).toBeGreaterThanOrEqual(at24[key].h);
    expect(at30[key].h).toBeLessThanOrEqual(at36[key].h);
    expect(at30[key].w).toBeGreaterThanOrEqual(at24[key].w);
  }
  expect(at30.continueWatching.h).toBeGreaterThan(at24.continueWatching.h);
});

test("extreme heights never exceed base or below floor", () => {
  expect(homePosterSizes(8).feed).toEqual({ w: 12, h: 9 });
  expect(homePosterSizes(300).feed).toEqual({ w: 16, h: 12 });
});

// Hero height derived AFTER the worst shelf block: panel + worst block (+ hero gap)
// must fit the content box (height − 4 chrome) at EVERY height.
test("heroPosterSize keeps heroPanel + worstBlock + gap ≤ height − 4", () => {
  const cases: [number, number, boolean][] = [
    // [height, worstBlockH, gapsOn]
    [24, 13, false],
    [30, 15, false],
    [36, 19, true],
    [50, 19, true],
    [80, 19, true],
  ];
  for (const [height, worst, gaps] of cases) {
    const hero = heroPosterSize(height, worst, gaps);
    const panel = hero.h + 2; // border only (poster bleeds flush, no vertical padding)
    expect(panel + worst + (gaps ? 1 : 0)).toBeLessThanOrEqual(height - 4);
    expect(hero.h).toBeGreaterThanOrEqual(3);
    expect(hero.h).toBeLessThanOrEqual(15);
  }
});

test("heroPosterSize specific budgets", () => {
  expect(heroPosterSize(24, 13, false)).toEqual({ w: 7, h: 5 });
  // User-requested smaller hero: cap 11 rows even on tall terminals.
  expect(heroPosterSize(50, 19, true)).toEqual({ w: 15, h: 11 });
  expect(heroPosterSize(80, 19, true)).toEqual({ w: 15, h: 11 });
});

import { wrapLines } from "../src/ui/screens";

test("wrapLines caps lines and width, ellipsizes when cut", () => {
  const long = "word ".repeat(60).trim();
  const lines = wrapLines(long, 20, 2);
  expect(lines.length).toBe(2);
  for (const l of lines) expect(l.length).toBeLessThanOrEqual(20);
  expect(lines[1]).toContain("…");

  expect(wrapLines("short text", 20, 2)).toEqual(["short text"]);
  expect(wrapLines("one two three four five", 11, 2)).toEqual(["one two", "three four…"]);
  // A single over-wide word is truncated, never wrapped past the cap.
  expect(wrapLines("supercalifragilistic", 5, 2)).toEqual(["supe…".slice(0, 5)]);
});
