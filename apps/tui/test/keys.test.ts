import { expect, test } from "bun:test";
import { keyToAction, type KeyAction, type KeyEventLike } from "../src/ui/keys";

const cases: [KeyEventLike, boolean, KeyAction][] = [
  [{ name: "1" }, false, { type: "tab", tab: "home" }],
  [{ name: "2" }, false, { type: "tab", tab: "search" }],
  [{ name: "3" }, false, { type: "tab", tab: "queue" }],
  [{ name: "4" }, false, { type: "tab", tab: "settings" }],
  [{ name: "/" }, false, { type: "searchFocus" }],
  [{ name: "?" }, false, { type: "toggleHelp" }],
  [{ name: "q" }, false, { type: "quit" }],
  [{ name: "q" }, true, { type: "none" }], // typing in search box
  [{ name: "escape" }, true, { type: "back" }],
  [{ name: "escape" }, false, { type: "back" }],
  [{ name: "enter" }, false, { type: "none" }],
  [{ name: "a" }, true, { type: "none" }],
];

for (const [key, focused, expected] of cases) {
  test(`key ${key.name} focused=${focused} -> ${expected.type}`, () => {
    expect(keyToAction(key, { searchFocused: focused })).toEqual(expected);
  });
}
