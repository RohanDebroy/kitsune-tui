import { createTextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { FeedCacheRepo, ProviderStateRepo, Settings, SettingsRepo, ShelfLayoutRepo } from "@tui-stream/storage";
import { SearchService } from "../services/search";
import { DetailsService } from "../services/details";
import type { HomeService, ShelfCard } from "../services/home";
import type { PlaybackService, PlaybackSnapshot } from "../services/playback";
import type { DownloadService } from "../services/downloads";
import { deriveProviderHealth, type ProviderHealthStatus } from "../services/health";
import type { Toast, ToastService } from "../services/toasts";
import type { DirectoryPicker } from "../services/picker";
import type { DownloadRow } from "@tui-stream/storage";
import { protocolForMode, type ImageService } from "../services/images";
import { keyToAction } from "./keys";
import { MiniPlayer, PlayerScreen, QueueDrawer, WatchedBanner } from "./player";
import { ChromeRowsContext } from "./chrome";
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
  toasts: ToastService;
  providerStates: ProviderStateRepo;
  providers: { id: string; label: string }[];
  feedCache: FeedCacheRepo;
  pickDirectory?: DirectoryPicker | undefined;
}

const HEALTH_COLORS: Record<ProviderHealthStatus, string> = {
  healthy: "#3fb68b",
  degraded: "#d9a13b",
  open: "#d9534f",
};

function fmtCooling(sec: number): string {
  return sec >= 60 ? `${Math.ceil(sec / 60)}m` : `${sec}s`;
}

const TABS: { name: TabName; label: string; key: string }[] = [
  { name: "home", label: "Home", key: "1" },
  { name: "search", label: "Search", key: "2" },
  { name: "queue", label: "Queue", key: "3" },
  { name: "settings", label: "Settings", key: "4" },
];

const FOOTER_HINTS: Record<string, string> = {
  home: "↑↓ move · ←→ section · enter play · i info · a watchlist · esc back",
  search: "type to search · ↑↓ move · enter open · ctrl+p play next · esc back",
  queue: "↑↓ move · space pause/resume · x cancel · r retry · K/J reorder · del remove… · c clear · enter play · esc back",
  settings: "↑↓ choose · ←→/enter change · enter on directory: browse · e: edit path · K/J reorder shelves",
  details: "↑↓ episode · g/G first/last · enter play · space select · d/D download · e queue · w mark watched · r refresh · esc back",
  player: "space/p pause · ←→ seek · ↑↓ volume · n/N episode · s subs · a audio · i intro · esc back",
};

function HelpOverlay() {
  return (
    <box flexDirection="column" padding={1} border borderStyle="single">
      <text>Keys</text>
      <text>1-4 — switch tabs (Home/Search/Queue/Settings)</text>
      <text>/ — jump to search and focus the input</text>
      <text>↑↓←→ / hjkl — move and adjust (per screen)</text>
      <text>enter — open details / play episode · ctrl+p — play next unwatched (search)</text>
      <text>p pause · n/N next/prev · v queue drawer / player · ctrl+c quit</text>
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
  // Settings path editor / native picker owns the keyboard while open: App-level
  // keys (tabs, search, help, quit) must not leak through the editor.
  const editorLockedRef = useRef(false);
  const playerOpenRef = useRef(false);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);
  const queueDrawerOpenRef = useRef(false);
  const openQueueDrawer = useCallback(() => {
    if (editorLockedRef.current || quitPrompt || state.helpOpen) return; // mouse path must respect the editor/quit/help locks like keyboard `v`
    queueDrawerOpenRef.current = true;
    setQueueDrawerOpen(true);
    setSearchFocused(false);
  }, [quitPrompt, state.helpOpen]);
  const closeQueueDrawer = useCallback(() => {
    queueDrawerOpenRef.current = false;
    setQueueDrawerOpen(false);
    if (state.screen.name === "search") setSearchFocused(true); // opening blurred search; restore it on close
  }, [state.screen.name]);
  const handleEditorLockChange = useCallback((locked: boolean) => {
    editorLockedRef.current = locked;
  }, []);
  const queueFocusRef = useRef(false);
  const handleQueueFocusChange = useCallback((focused: boolean) => {
    queueFocusRef.current = focused;
  }, []);
  const [snap, setSnap] = useState<PlaybackSnapshot>(() => props.services.playback.snapshot());
  const [appSettings, setAppSettings] = useState<Settings>(() => props.services.settings.get());
  const imageProtocol = protocolForMode(appSettings.imageMode);
  const prevDownloadStatus = useRef(new Map<number, string>());
  const healthStatusRef = useRef(new Map<string, ProviderHealthStatus>());
  const screenName = state.screen.name;
  const inputFocused = searchFocused && screenName === "search";
  const playback = props.services.playback;
  const miniVisible = snap.queueLength > 0 && screenName !== "player";
  const extraRows = (miniVisible ? 5 : 0) + (snap.watchedNotice ? 1 : 0);
  useEffect(() => {
    playerOpenRef.current = screenName === "player";
  }, [screenName]);

  // Drawer closes itself when the queue empties or the quit prompt takes over.
  useEffect(() => {
    if ((queueDrawerOpen && snap.queueLength === 0) || quitPrompt) closeQueueDrawer();
  }, [queueDrawerOpen, snap.queueLength, quitPrompt, closeQueueDrawer]);

  useEffect(() => playback.subscribe(setSnap), [playback]);

  const toastsService = props.services.toasts;
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => toastsService.subscribe(setToasts), [toastsService]);

  // Provider health: derived from persisted circuit state; 1s tick drives cooldown countdown.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(iv);
  }, []);
  const healths = props.services.providers.map((p) =>
    deriveProviderHealth(props.services.providerStates.get(p.id), p.id, p.label, nowMs),
  );
  const healthKey = healths.map((h) => `${h.id}:${h.status}`).join(",");
  useEffect(() => {
    for (const h of healths) {
      const prev = healthStatusRef.current.get(h.id);
      // Baseline on first derivation — a pre-existing open circuit at mount stays silent.
      if (prev !== undefined && prev !== "open" && h.status === "open") {
        toastsService.push("error", "Provider unavailable — cooling down, will retry shortly");
      }
      healthStatusRef.current.set(h.id, h.status);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [healthKey, toastsService]);

  useEffect(
    () =>
      props.services.downloads.subscribe((rows) => {
        setDlRows(rows);
        setQueueCount(rows.filter((r) => r.status === "queued" || r.status === "downloading" || r.status === "paused").length);
        // Toast on terminal transitions only (baseline = first snapshot per row).
        const prev = prevDownloadStatus.current;
        const next = new Map<number, string>();
        for (const r of rows) {
          const before = prev.get(r.id);
          if (before !== undefined && before !== "done" && r.status === "done") {
            toastsService.push("done", `Downloaded ${r.titleName} EP${r.epLabel}`);
          } else if (before !== undefined && before !== "failed" && r.status === "failed") {
            toastsService.push("error", `Download failed: ${(r.error ?? "failed").split("\n")[0]}`);
          }
          next.set(r.id, r.status);
        }
        prevDownloadStatus.current = next;
      }),
    [props.services.downloads, toastsService],
  );
  const downloadsActive = dlRows.some((r) => r.status === "downloading" || r.status === "paused");

  const openPlayer = () => {
    if (screenName !== "player") {
      playerOpenRef.current = true;
      dispatch({ type: "open", screen: { name: "player" } });
    }
  };
  const toastIfPlayFailed = (ok: boolean) => {
    if (ok) return;
    const s = playback.snapshot();
    if (s.error) toastsService.push("error", s.error);
  };
  const handlePlay = async (titleId: number, playableId: number) => {
    // Play in place: playback starts on the current screen (mini-bar shows
    // status; errors surface as toasts). The full Player opens only via the
    // mini-bar title/poster or drawer Tab.
    const ok = await playback.playPlayable(titleId, playableId);
    toastIfPlayFailed(ok);
  };
  const handlePlayNext = async (titleId: number) => {
    const ok = await playback.playNextForTitle(titleId);
    toastIfPlayFailed(ok);
  };
  const handlePlayCard = async (card: ShelfCard) => {
    const ok =
      card.playableId !== null
        ? await playback.playPlayable(card.titleId, card.playableId)
        : await playback.playNextForTitle(card.titleId);
    toastIfPlayFailed(ok);
  };
  // Player auto-exit: external mpv exit (idle) or caught-up EOF (ended, no next).
  useEffect(() => {
    if (screenName !== "player") return;
    if (snap.status === "idle" && snap.queueLength === 0) {
      dispatch({ type: "back" });
    } else if (snap.status === "ended" && !snap.nextPlayable) {
      void playback.stop().catch(() => {});
      dispatch({ type: "back" });
    }
  }, [screenName, snap.status, snap.nextPlayable, snap.queueLength, playback]);

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") { props.onQuit("stop"); return; }
    if (editorLockedRef.current) return;
    if (quitPrompt) {
      if (key.name === "c") props.onQuit("detach");
      else if (key.name === "s") props.onQuit("stop");
      else if (key.name === "escape") setQuitPrompt(false);
      return;
    }
    if (queueDrawerOpenRef.current) {
      if (key.name === "escape" || key.name === "v") { closeQueueDrawer(); return; }
      if (key.name === "s" && snap.watchedNotice) { void playback.skipWatched(); return; }
      if (key.name === "p" && screenName !== "queue") { void playback.pauseToggle(); return; }
      if (key.name === "q" && !key.ctrl && !key.meta) {
        // fall through: q quits via keyToAction below (drawer must not trap quit)
      } else {
        return; // freeze App nav; the drawer handles its own keys
      }
    }
    if (state.helpOpen && key.name === "escape") {
      dispatch({ type: "closeHelp" });
      return;
    }
    if (snap.watchedNotice && !inputFocused) {
      if (key.name === "s") {
        void playback.skipWatched();
        return;
      }
      if (key.name === "escape") {
        playback.dismissWatchedNotice();
        return;
      }
    }
    if (queueFocusRef.current && key.name === "escape") return; // player queue focus consumes esc first
    if (!inputFocused && screenName !== "player") {
      if (key.name === "p" && screenName !== "queue") {
        void playback.pauseToggle();
        return;
      }
      if (key.name === "n" && !key.shift) {
        void playback.nextEpisode();
        return;
      }
      if (key.name === "N" || (key.name === "n" && key.shift)) {
        void playback.previousEpisode();
        return;
      }
    }
    if (key.name === "v" && !inputFocused) {
      if (playerOpenRef.current) {
        playerOpenRef.current = false;
        dispatch({ type: "back" });
      } else if (snap.queueLength > 0) {
        openQueueDrawer();
      }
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
      case "back": {
        const previous = state.backStack[state.backStack.length - 1];
        dispatch({ type: "back" });
        if (previous?.name === "search") setSearchFocused(true); // returning to Search: refocus input
        else if (screenName === "search") setSearchFocused(false); // leaving Search: blur
        break;
      }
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
      <box flexDirection="column" border={["bottom"]} borderStyle="single" borderColor="#1c2735">
        <box flexDirection="row" paddingLeft={1} paddingRight={2} paddingTop={1}>
          <text fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
            TUI-STREAM
          </text>
          <box flexGrow={1} />
          {showNowPlaying ? <text fg="#9fc2e8">▶ {snap.titleName} EP{snap.episodeLabel} </text> : null}
          {healths.slice(0, 2).map((h, i) => (
            <text key={h.id} fg={HEALTH_COLORS[h.status]}>
              {i > 0 ? "  " : ""}
              ● {h.label}
              {h.status === "open" ? ` (cooling ${fmtCooling(h.cooldownRemainingSec)})` : h.status === "degraded" ? " (degraded)" : ""}
            </text>
          ))}
          {healths.length > 2 ? <text fg="#8b98a9"> +{healths.length - 2}</text> : null}
        </box>
        <box flexDirection="row" paddingLeft={1} paddingTop={1}>
          {TABS.map((tab) => {
            const active = screenName === tab.name;
            const label = tab.name === "queue" ? `Queue${queueCount > 0 ? ` ·${queueCount}` : ""}` : tab.label;
            return (
              <box
                key={tab.name}
                paddingLeft={1}
                paddingRight={1}
                {...(active ? { backgroundColor: "#264f78" } : {})}
                onMouseDown={(e) => {
                  if (quitPrompt || e.button !== 0) return;
                  closeQueueDrawer();
                  dispatch({ type: "tab", tab: tab.name });
                  setSearchFocused(tab.name === "search");
                }}
              >
                <text
                  fg={active ? "#ffffff" : "#8b98a9"}
                  {...(active ? { attributes: createTextAttributes({ bold: true }) } : {})}
                >
                  {label}
                </text>
              </box>
            );
          })}
        </box>
      </box>
      <ChromeRowsContext.Provider value={extraRows}>
      <box flexGrow={1}>
        {screenName === "home" ? (
          <HomeScreen
            service={props.services.home}
            images={props.services.images}
            protocol={imageProtocol}
            inputLocked={quitPrompt || queueDrawerOpen}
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
            onFocusInput={() => setSearchFocused(true)}
            onOpen={(titleId) => {
              dispatch({ type: "open", screen: { name: "details", titleId } });
              setSearchFocused(false);
            }}
            onPlayNext={(titleId) => void handlePlayNext(titleId)}
            images={props.services.images}
            protocol={imageProtocol}
            inputLocked={quitPrompt || queueDrawerOpen}
          />
        ) : null}
        {screenName === "queue" ? (
          <QueueScreen
            service={props.services.downloads}
            inputLocked={quitPrompt || queueDrawerOpen}
            onPlay={(titleId, playableId) => void handlePlay(titleId, playableId)}
          />
        ) : null}
        {screenName === "settings" ? (
          <SettingsScreen
            settings={props.services.settings}
            shelves={props.services.shelves}
            images={props.services.images}
            feedCache={props.services.feedCache}
            pickDirectory={props.services.pickDirectory}
            onEditorLockChange={handleEditorLockChange}
            inputLocked={quitPrompt || queueDrawerOpen}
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
            inputLocked={quitPrompt || queueDrawerOpen}
            onPlay={(playableId) => {
              if (state.screen.name === "details") void handlePlay(state.screen.titleId, playableId);
            }}
            onQueueEpisodes={(titleId, ids) =>
              playback.addToQueue(ids.map((playableId) => ({ titleId, playableId })))
            }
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
            onSkipIntro={() => void playback.skipIntro()}
            onPlayQueueIndex={(i) => void playback.playQueueIndex(i)}
            onRemoveQueueEntry={(i) => playback.removeFromQueue(i)}
            onClearQueue={() => void playback.clearQueue()}
            onMoveQueueEntry={(f, t) => playback.moveQueueEntry(f, t)}
            onQueueFocusChange={handleQueueFocusChange}
            images={props.services.images}
            protocol={imageProtocol}
            inputLocked={quitPrompt || queueDrawerOpen}
          />
        ) : null}
        {queueDrawerOpen && snap.queueLength > 0 ? (
          <QueueDrawer
            snap={snap}
            onClose={closeQueueDrawer}
            onOpenPlayer={() => {
              closeQueueDrawer();
              openPlayer();
            }}
            onClearQueue={() => void playback.clearQueue()}
            onPlayQueueIndex={(i) => void playback.playQueueIndex(i)}
            onRemoveQueueEntry={(i) => playback.removeFromQueue(i)}
            onMoveQueueEntry={(f, t) => playback.moveQueueEntry(f, t)}
          />
        ) : null}
        {quitPrompt ? (
          <box flexDirection="column" padding={1} border borderStyle="single">
            <text>Downloads active — [c] Continue detached · [s] Stop &amp; requeue · [esc] Back</text>
          </box>
        ) : null}
        {state.helpOpen ? <HelpOverlay /> : null}
      </box>
      </ChromeRowsContext.Provider>
      {snap.watchedNotice ? <WatchedBanner label={snap.watchedNotice.label} /> : null}
      {miniVisible ? (
        <MiniPlayer
          snap={snap}
          onTogglePause={() => void playback.pauseToggle()}
          onNext={() => void playback.nextEpisode()}
          onPrev={() => void playback.previousEpisode()}
          onQueueToggle={() => {
            if (queueDrawerOpenRef.current) closeQueueDrawer();
            else openQueueDrawer();
          }}
          onSeekTo={(sec) => void playback.seekTo(sec)}
          onOpenPlayer={openPlayer}
          images={props.services.images}
          protocol={imageProtocol}
        />
      ) : null}
      {toasts.length > 0 ? (
        <box
          position="absolute"
          bottom={2}
          right={1}
          width={Math.max(...toasts.map((t) => t.message.length + 6), 12)}
          flexDirection="column"
          paddingLeft={1}
          paddingRight={1}
          border
          borderStyle="single"
          borderColor="#2a3648"
          backgroundColor="#0d1420"
        >
          {toasts.map((t) => (
            <text key={t.id}>
              {t.kind === "error" ? "✗ " : t.kind === "done" ? "✓ " : "• "}
              {t.message}
            </text>
          ))}
        </box>
      ) : null}
      <box paddingLeft={1} border={["top"]} borderStyle="single" borderColor="#1c2735">
        <text>{(FOOTER_HINTS[screenName] ?? "") + (snap.queueLength > 0 && screenName !== "player" ? " · p pause · n/N next/prev · v queue" : "")}</text>
      </box>
    </box>
  );
}
