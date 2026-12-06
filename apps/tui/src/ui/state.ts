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
  | { type: "back" }
  | { type: "toggleHelp" }
  | { type: "closeHelp" };

export function uiReducer(state: UiState, action: UiAction): UiState {
  switch (action.type) {
    case "tab":
      return { screen: { name: action.tab }, backStack: [], helpOpen: false };
    case "open":
      return { screen: action.screen, backStack: [...state.backStack, state.screen], helpOpen: false };
    case "replace":
      return { ...state, screen: action.screen, helpOpen: false };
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
