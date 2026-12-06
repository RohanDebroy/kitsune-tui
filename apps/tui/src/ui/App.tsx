import { useKeyboard } from "@opentui/react";
import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { Settings, SettingsRepo, ShelfLayoutRepo } from "@tui-stream/storage";
import { SearchService } from "../services/search";
import { DetailsService } from "../services/details";
import type { HomeService, ShelfCard } from "../services/home";
import type { PlaybackService, PlaybackSnapshot } from "../services/playback";
import type { DownloadService } from "../services/downloads";
import type { DownloadRow } from "@tui-stream/storage";
import { protocolForMode, type ImageService } from "../services/images";
import { keyToAction } from "./keys";
import { PlayerScreen, UpNextScreen } from "./player";
import { DetailsScreen, HomeScreen, QueueScreen, SearchScreen, SettingsScreen } from "./screens";import { initialUiState, uiReducer, type TabName } from "./state";

export interface AppServices {
  search: SearchService;
  settings: SettingsRepo;
  shelves: ShelfLayoutRepo;
  details: DetailsService;
  playback: PlaybackService;
  downloads: DownloadService;
  images: ImageService;
  home: HomeService;
  queueCount: number;
}

const TABS: { name: TabName; label: string; key: string }[] = [
  { name: "home", label: "Home", key: "1" },
  { name: "search", label: "Search", key: "2" },
  { name: "queue", label: "Queue", key: "3" },
  { name: "settings", label: "Settings", key: "4" },
];

const FOOTER_HINTS: Record<string, string> = {
  home: "enter play · i info · a watchlist · ↑↓ shelf · ←→ card · esc back",
  search: "type to search · ↑↓ move · enter open · ctrl+p play next · esc back · ? help",
  queue: "space pause/resume · x cancel · r retry · K/J reorder · c clear · p play · esc back",
  settings: "↑↓ choose · ←→/enter change · esc back",
  details: "↑↓ episode · g/G first/last · enter play · space select · d/D download · r refresh · b banner · esc back",
  player: "space pause · ←→ seek · ↑↓ volume · n/N episode · s subs · a audio · esc back",
  upnext: "enter play now · esc cancel · e episodes",
};

function HelpOverlay() {
  return (
    <box flexDirection="column" padding={1} border borderStyle="single">
      <text>Keys</text>
      <text>1-4 — switch tabs (Home/Search/Queue/Settings)</text>
      <text>/ — jump to search and focus the input</text>
      <text>↑↓←→ / hjkl — move and adjust (per screen)</text>
      <text>enter — open details / play episode · ctrl+p — play next unwatched (search)</text>
      <text>esc — back · ? — this help · q — Quit</text>
    </box>
  );
}

export function App(props: { services: AppServices; onQuit: (mode: "detach" | "stop") => void }): ReactNode {
  const [state, dispatch] = useReducer(uiReducer, initialUiState);
  const [searchFocused, setSearchFocused] = useState(false);
  const [dlRows, setDlRows] = useState<DownloadRow[]>([]);
  const [queueCount, setQueueCount] = useState(props.services.queueCount);
  const [quitPrompt, setQuitPrompt] = useState(false);
  const [snap, setSnap] = useState<PlaybackSnapshot>(() => props.services.playback.snapshot());
  const [appSettings, setAppSettings] = useState<Settings>(() => props.services.settings.get());
  const imageProtocol = protocolForMode(appSettings.imageMode);
  const [upNextSeconds, setUpNextSeconds] = useState(8);
  const endedForRef = useRef<number | null>(null);
  const screenName = state.screen.name;
  const inputFocused = searchFocused && screenName === "search";
  const playback = props.services.playback;

  useEffect(() => playback.subscribe(setSnap), [playback]);

  useEffect(
    () =>
      props.services.downloads.subscribe((rows) => {
        setDlRows(rows);
        setQueueCount(rows.filter((r) => r.status === "queued" || r.status === "downloading" || r.status === "paused").length);
      }),
    [props.services.downloads],
  );
  const downloadsActive = dlRows.some((r) => r.status === "downloading" || r.status === "paused");

  const openPlayer = () => {
    if (screenName !== "player") dispatch({ type: "open", screen: { name: "player" } });
  };
  const handlePlay = async (titleId: number, playableId: number) => {
    // Open the player even on failure: it renders the snapshot error (mpv missing, no sources…).
    await playback.playPlayable(titleId, playableId);
    openPlayer();
  };
  const handlePlayNext = async (titleId: number) => {
    await playback.playNextForTitle(titleId);
    openPlayer();
  };
  const handlePlayCard = async (card: ShelfCard) => {
    if (card.playableId !== null) {
      await playback.playPlayable(card.titleId, card.playableId);
    } else {
      await playback.playNextForTitle(card.titleId);
    }
    openPlayer();
  };
  const handleUpNextPlayNow = () => {
    const next = snap.nextPlayable;
    if (!next || snap.titleId === null) return;
    void playback.playPlayable(snap.titleId, next.playableId).then((ok) => {
      if (ok) dispatch({ type: "replace", screen: { name: "player" } });
    });
  };
  const handleUpNextCancel = () => {
    void playback.stop().catch(() => {});
    dispatch({ type: "back" });
    setSearchFocused(false);
  };

  // EOF with a next episode → Up Next overlay (once per ended playable; reset when leaving "ended"
  // so replaying the same episode to EOF fires it again).
  useEffect(() => {
    if (snap.status === "ended" && snap.nextPlayable && screenName === "player" && endedForRef.current !== snap.playableId) {
      endedForRef.current = snap.playableId;
      setUpNextSeconds(8);
      dispatch({ type: "open", screen: { name: "upnext" } });
    } else if (snap.status !== "ended") {
      endedForRef.current = null;
    }
  }, [snap.status, snap.nextPlayable, snap.playableId, screenName]);

  // Up Next countdown → auto-play at zero.
  useEffect(() => {
    if (screenName !== "upnext") return;
    if (upNextSeconds <= 0) {
      handleUpNextPlayNow();
      return;
    }
    const t = setTimeout(() => setUpNextSeconds((s) => Math.max(0, s - 0.25)), 250);
    return () => clearTimeout(t);
  }, [screenName, upNextSeconds]);

  // Player auto-exit: external mpv exit (idle) or caught-up EOF (ended, no next).
  useEffect(() => {
    if (screenName !== "player") return;
    if (snap.status === "idle") {
      dispatch({ type: "back" });
    } else if (snap.status === "ended" && !snap.nextPlayable) {
      void playback.stop().catch(() => {});
      dispatch({ type: "back" });
    }
  }, [screenName, snap.status, snap.nextPlayable, playback]);

  useKeyboard((key) => {
    if (quitPrompt) {
      if (key.name === "c") props.onQuit("detach");
      else if (key.name === "s") props.onQuit("stop");
      else if (key.name === "escape") setQuitPrompt(false);
      return;
    }
    if (state.helpOpen && key.name === "escape") {
      dispatch({ type: "closeHelp" });
      return;
    }
    if (screenName === "upnext" && key.name === "escape") {
      handleUpNextCancel();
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
        if (downloadsActive) setQuitPrompt(true);
        else props.onQuit("stop");
        break;
      case "none":
        break;
    }
  });

  const showNowPlaying =
    snap.titleName !== null &&
    (snap.status === "starting" || snap.status === "playing" || snap.status === "paused") &&
    screenName !== "player" &&
    screenName !== "upnext";

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexDirection="row" paddingLeft={1} height={1}>
        <text>ANIME-TUI </text>
        {TABS.map((tab) => (
          <text key={tab.name}>
            {screenName === tab.name ? `[${tab.name === "queue" ? `Queue(${queueCount})` : tab.label}] ` : `${tab.name === "queue" ? `Queue(${queueCount})` : tab.label} `}
          </text>
        ))}
        <text> ● lucifer</text>
        {showNowPlaying ? <text> ▶ {snap.titleName} EP{snap.episodeLabel}</text> : null}
      </box>
      <box flexGrow={1}>
        {screenName === "home" ? (
          <HomeScreen
            service={props.services.home}
            images={props.services.images}
            protocol={imageProtocol}
            posterSize={appSettings.posterSize}
            inputLocked={quitPrompt}
            onPlayCard={(card) => void handlePlayCard(card)}
            onOpenDetails={(titleId) => {
              dispatch({ type: "open", screen: { name: "details", titleId } });
              setSearchFocused(false);
            }}
          />
        ) : null}
        {screenName === "search" ? (
          <SearchScreen
            service={props.services.search}
            focused={inputFocused}
            onOpen={(titleId) => {
              dispatch({ type: "open", screen: { name: "details", titleId } });
              setSearchFocused(false);
            }}
            onPlayNext={(titleId) => void handlePlayNext(titleId)}
            images={props.services.images}
            protocol={imageProtocol}
            inputLocked={quitPrompt}
          />
        ) : null}
        {screenName === "queue" ? (
          <QueueScreen
            service={props.services.downloads}
            inputLocked={quitPrompt}
            onPlay={(titleId, playableId) => void handlePlay(titleId, playableId)}
          />
        ) : null}
        {screenName === "settings" ? (
          <SettingsScreen
            settings={props.services.settings}
            shelves={props.services.shelves}
            images={props.services.images}
            inputLocked={quitPrompt}
            onChanged={(s) => setAppSettings(s)}
          />
        ) : null}
        {screenName === "details" ? (
          <DetailsScreen
            service={props.services.details}
            titleId={state.screen.titleId}
            downloads={props.services.downloads}
            images={props.services.images}
            protocol={imageProtocol}
            showBanner={appSettings.showBanner}
            inputLocked={quitPrompt}
            onPlay={(playableId) => {
              if (state.screen.name === "details") void handlePlay(state.screen.titleId, playableId);
            }}
          />
        ) : null}
        {screenName === "player" ? (
          <PlayerScreen
            snap={snap}
            onPause={() => void playback.pauseToggle()}
            onSeek={(sec) => void playback.seekBy(sec)}
            onVolume={(d) => void playback.setVolume(d)}
            onNext={() => void playback.nextEpisode()}
            onPrev={() => void playback.previousEpisode()}
            onCycleSub={() => void playback.cycleSub()}
            onCycleAudio={() => void playback.cycleAudio()}
            images={props.services.images}
            protocol={imageProtocol}
            inputLocked={quitPrompt}
          />
        ) : null}
        {screenName === "upnext" ? (
          <UpNextScreen snap={snap} secondsLeft={upNextSeconds} inputLocked={quitPrompt} onPlayNow={handleUpNextPlayNow} onCancel={handleUpNextCancel} onEpisodes={handleUpNextCancel} />
        ) : null}
        {quitPrompt ? (
          <box flexDirection="column" padding={1} border borderStyle="single">
            <text>Downloads active — [c] Continue detached · [s] Stop &amp; requeue · [esc] Back</text>
          </box>
        ) : null}
        {state.helpOpen ? <HelpOverlay /> : null}
      </box>
      <box paddingLeft={1} height={1}>
        <text>{FOOTER_HINTS[screenName] ?? ""}</text>
      </box>
    </box>
  );
}
