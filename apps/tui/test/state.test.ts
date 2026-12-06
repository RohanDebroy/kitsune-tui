import { expect, test } from "bun:test";
import { uiReducer, initialUiState } from "../src/ui/state";

test("tab switches root and clears back stack", () => {
  const opened = uiReducer(initialUiState, { type: "open", screen: { name: "details", titleId: 7 } });
  const tabbed = uiReducer(opened, { type: "tab", tab: "search" });
  expect(tabbed.screen).toEqual({ name: "search" });
  expect(tabbed.backStack).toEqual([]);
  expect(tabbed.helpOpen).toBe(false);
});

test("open pushes, back pops to previous, back at root is a no-op", () => {
  const opened = uiReducer(initialUiState, { type: "open", screen: { name: "details", titleId: 7 } });
  expect(opened.screen).toEqual({ name: "details", titleId: 7 });
  expect(opened.backStack).toEqual([{ name: "home" }]);

  const back = uiReducer(opened, { type: "back" });
  expect(back.screen).toEqual({ name: "home" });
  expect(back.backStack).toEqual([]);

  expect(uiReducer(back, { type: "back" })).toEqual(back);
});

test("toggleHelp flips helpOpen without touching navigation; closeHelp clears it", () => {
  const withHelp = uiReducer(initialUiState, { type: "toggleHelp" });
  expect(withHelp.helpOpen).toBe(true);
  expect(withHelp.screen).toEqual({ name: "home" });
  expect(uiReducer(withHelp, { type: "closeHelp" }).helpOpen).toBe(false);
});
