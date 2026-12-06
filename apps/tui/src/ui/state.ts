/** Navigation model: a current screen + back stack (esc pops). Pure — unit-tested without a renderer. */

export type TabName = "home" | "search" | "queue" | "settings";

export type Screen =
  | { name: "home" }
  | { name: "search" }
  | { name: "queue" }
  | { name: "settings" }
  | { name: "details"; titleId: number }
  | { name: "player" }
  | { name: "upnext" };

export interface UiState {
  screen: Screen;
  backStack: Screen[];
  helpOpen: boolean;
}

export const initialUiState: UiState = {
  screen: { name: "home" },
  backStack: [],
  helpOpen: false,
};

export type UiAction =
  | { type: "tab"; tab: TabName }
  | { type: "open"; screen: Screen }
  | { type: "replace"; screen: Screen }
  | { type: "popTo"; screen: Screen }
  | { type: "back" }
  | { type: "toggleHelp" }
  | { type: "closeHelp" };

function sameScreen(a: Screen, b: Screen): boolean {
  if (a.name !== b.name) return false;
  return a.name !== "details" || (b.name === "details" && a.titleId === b.titleId);
}

export function uiReducer(state: UiState, action: UiAction): UiState {
  switch (action.type) {
    case "tab":
      return { screen: { name: action.tab }, backStack: [], helpOpen: false };
    case "open":
      return { screen: action.screen, backStack: [...state.backStack, state.screen], helpOpen: false };
    case "replace":
      return { ...state, screen: action.screen, helpOpen: false };
    case "popTo": {
      // Pop back to an existing frame (discarding everything above it); if the target
      // isn't in the stack, fall back to replace semantics.
      let idx = -1;
      for (let i = state.backStack.length - 1; i >= 0; i--) {
        if (sameScreen(state.backStack[i]!, action.screen)) {
          idx = i;
          break;
        }
      }
      if (idx < 0) return { ...state, screen: action.screen, helpOpen: false };
      return { screen: action.screen, backStack: state.backStack.slice(0, idx), helpOpen: false };
    }
    case "back": {
      const previous = state.backStack[state.backStack.length - 1];
      if (!previous) return state;
      return { screen: previous, backStack: state.backStack.slice(0, -1), helpOpen: false };
    }
    case "toggleHelp":
      return { ...state, helpOpen: !state.helpOpen };
    case "closeHelp":
      return { ...state, helpOpen: false };
  }
}
