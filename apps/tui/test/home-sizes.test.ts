import { expect, test } from "bun:test";
import { homePosterSizes } from "../src/ui/screens";

test("tall terminals get the full fixed sizes", () => {
  for (const h of [36, 50, 80]) {
    const s = homePosterSizes(h);
    expect(s.feed).toEqual({ w: 16, h: 12 });
    expect(s.continueWatching).toEqual({ w: 18, h: 14 });
    expect(s.hero).toEqual({ w: 20, h: 15 });
  }
});

test("short terminals shrink proportionally to the floors", () => {
  const s = homePosterSizes(24);
  expect(s.feed).toEqual({ w: 12, h: 9 });
  expect(s.continueWatching).toEqual({ w: 12, h: 9 }); // floor equals feed's; tiering kicks in ≥30 rows
  // Hero yields to shelf content: at 24 rows only a thumb fits beside a full shelf.
  expect(s.hero).toEqual({ w: 5, h: 4 });
});

test("sizes grow monotonically with height between floor and base", () => {
  const at24 = homePosterSizes(24);
  const at30 = homePosterSizes(30);
  const at36 = homePosterSizes(36);
  for (const key of ["feed", "continueWatching", "hero"] as const) {
    expect(at30[key].h).toBeGreaterThanOrEqual(at24[key].h);
    expect(at30[key].h).toBeLessThanOrEqual(at36[key].h);
    expect(at30[key].w).toBeGreaterThanOrEqual(at24[key].w);
  }
  // Hero (largest base) is already scaling up by 30 rows.
  expect(at30.hero.h).toBeGreaterThan(at24.hero.h);
});

test("extreme heights never exceed base or below floor", () => {
  const tiny = homePosterSizes(8);
  expect(tiny.feed).toEqual({ w: 12, h: 9 });
  const huge = homePosterSizes(300);
  expect(huge.feed).toEqual({ w: 16, h: 12 });
});
