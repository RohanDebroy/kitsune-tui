import { useKeyboard } from "@opentui/react";
import { useReducer, useState, type ReactNode } from "react";
import type { SettingsRepo } from "@tui-stream/storage";
import { SearchService } from "../services/search";
import { DetailsService } from "../services/details";
import { keyToAction } from "./keys";
import { DetailsScreen, HomeScreen, QueueScreen, SearchScreen, SettingsScreen } from "./screens";
import { initialUiState, uiReducer, type TabName } from "./state";

export interface AppServices {
  search: SearchService;
  settings: SettingsRepo;
  details: DetailsService;
  queueCount: number;
}

const TABS: { name: TabName; label: string; key: string }[] = [
  { name: "home", label: "Home", key: "1" },
  { name: "search", label: "Search", key: "2" },
  { name: "queue", label: "Queue", key: "3" },
  { name: "settings", label: "Settings", key: "4" },
];

const FOOTER_HINTS: Record<string, string> = {
  home: "1-4 tabs · / search · ? help · q quit",
  search: "type to search · ↑↓ move · enter open · esc back · ? help",
  queue: "space pause · x cancel · r retry · esc back",
  settings: "↑↓ choose · ←→/enter change · esc back",
  details: "↑↓ episode · g/G first/last · enter play (Phase 3) · d download (Phase 6) · r refresh · esc back",
};

function HelpOverlay() {
  return (
    <box flexDirection="column" padding={1} border borderStyle="single">
      <text>Keys</text>
      <text>1-4 — switch tabs (Home/Search/Queue/Settings)</text>
      <text>/ — jump to search and focus the input</text>
      <text>↑↓←→ / hjkl — move and adjust (per screen)</text>
      <text>enter — open details from search · esc — back · ? — this help · q — Quit</text>
    </box>
  );
}

export function App(props: { services: AppServices; onQuit: () => void }): ReactNode {
  const [state, dispatch] = useReducer(uiReducer, initialUiState);
  const [searchFocused, setSearchFocused] = useState(false);
  const screenName = state.screen.name;
  const inputFocused = searchFocused && screenName === "search";

  useKeyboard((key) => {
    if (state.helpOpen && key.name === "escape") {
      dispatch({ type: "closeHelp" });
      return;
    }
    const action = keyToAction(key, { searchFocused: inputFocused });
    switch (action.type) {
      case "tab":
        dispatch({ type: "tab", tab: action.tab });
        setSearchFocused(action.tab === "search");
        break;
      case "searchFocus":
        dispatch({ type: "tab", tab: "search" });
        setSearchFocused(true);
        break;
      case "back":
        dispatch({ type: "back" });
        setSearchFocused(false);
        break;
      case "toggleHelp":
        dispatch({ type: "toggleHelp" });
        break;
      case "quit":
        props.onQuit();
        break;
      case "none":
        break;
    }
  });

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexDirection="row" paddingLeft={1} height={1}>
        <text>ANIME-TUI </text>
        {TABS.map((tab) => (
          <text key={tab.name}>
            {screenName === tab.name ? `[${tab.name === "queue" ? `Queue(${props.services.queueCount})` : tab.label}] ` : `${tab.name === "queue" ? `Queue(${props.services.queueCount})` : tab.label} `}
          </text>
        ))}
        <text> ● lucifer</text>
      </box>
      <box flexGrow={1}>
        {screenName === "home" ? <HomeScreen /> : null}
        {screenName === "search" ? (
          <SearchScreen
            service={props.services.search}
            focused={inputFocused}
            onOpen={(titleId) => {
              dispatch({ type: "open", screen: { name: "details", titleId } });
              setSearchFocused(false);
            }}
          />
        ) : null}
        {screenName === "queue" ? <QueueScreen /> : null}
        {screenName === "settings" ? <SettingsScreen settings={props.services.settings} /> : null}
        {screenName === "details" ? <DetailsScreen service={props.services.details} titleId={state.screen.titleId} /> : null}
        {state.helpOpen ? <HelpOverlay /> : null}
      </box>
      <box paddingLeft={1} height={1}>
        <text>{FOOTER_HINTS[screenName] ?? ""}</text>
      </box>
    </box>
  );
}
