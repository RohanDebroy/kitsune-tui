import type { TabName } from "./state";

/** Structural subset of @opentui/react's keyboard event — keeps the mapper renderer-agnostic and unit-testable. */
export interface KeyEventLike {
  name: string;
  sequence?: string;
  ctrl?: boolean;
  shift?: boolean;
}

export type KeyAction =
  | { type: "tab"; tab: TabName }
  | { type: "back" }
  | { type: "toggleHelp" }
  | { type: "quit" }
  | { type: "searchFocus" }
  | { type: "none" };

const TAB_KEYS: Record<string, TabName> = {
  "1": "home",
  "2": "search",
  "3": "queue",
  "4": "settings",
};

/**
 * Shell-level keymap (spec §6). Movement keys (arrows/hjkl, enter, etc.) are
 * consumed by individual screens; this mapper only handles global/session keys.
 * While the search box is focused, printable keys type normally — only esc leaves.
 */
export function keyToAction(key: KeyEventLike, opts: { searchFocused: boolean }): KeyAction {
  if (key.name === "escape") return { type: "back" };
  if (opts.searchFocused) return { type: "none" };
  const tab = TAB_KEYS[key.name];
  if (tab) return { type: "tab", tab };
  switch (key.name) {
    case "/":
      return { type: "searchFocus" };
    case "?":
      return { type: "toggleHelp" };
    case "q":
      return { type: "quit" };
    default:
      return { type: "none" };
  }
}
