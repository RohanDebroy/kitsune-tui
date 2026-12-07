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
  search: "type to search · ↑↓ move · enter open · ctrl+p play next · esc back · ? help",
  queue: "↑↓ move · space pause/resume · x cancel · r retry · K/J reorder · D remove… · c clear · p play · esc back",
  settings: "↑↓ choose · ←→/enter change · enter on directory: browse · e: edit path · K/J reorder shelves",
  details: "↑↓ episode · g/G first/last · enter play · space select · d/D download · w mark watched · r refresh · esc back",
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
  // Settings path editor / native picker owns the keyboard while open: App-level
  // keys (tabs, search, help, quit) must not leak through the editor.
  const editorLockedRef = useRef(false);
  const handleEditorLockChange = useCallback((locked: boolean) => {
    editorLockedRef.current = locked;
  }, []);
  const [snap, setSnap] = useState<PlaybackSnapshot>(() => props.services.playback.snapshot());
  const [appSettings, setAppSettings] = useState<Settings>(() => props.services.settings.get());
  const imageProtocol = protocolForMode(appSettings.imageMode);
  const [upNextSeconds, setUpNextSeconds] = useState(8);
  const endedForRef = useRef<number | null>(null);
  const prevDownloadStatus = useRef(new Map<number, string>());
  const healthStatusRef = useRef(new Map<string, ProviderHealthStatus>());
  const upNextAttemptRef = useRef<string | null>(null);
  const screenName = state.screen.name;
  const inputFocused = searchFocused && screenName === "search";
  const playback = props.services.playback;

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
    if (screenName !== "player") dispatch({ type: "open", screen: { name: "player" } });
  };
  const toastIfPlayFailed = (ok: boolean) => {
    if (ok) return;
    const s = playback.snapshot();
    if (s.error) toastsService.push("error", s.error);
  };
  const handlePlay = async (titleId: number, playableId: number) => {
    // Open the player even on failure: it renders the snapshot error (mpv missing, no sources…).
    const ok = await playback.playPlayable(titleId, playableId);
    toastIfPlayFailed(ok);
    openPlayer();
  };
  const handlePlayNext = async (titleId: number) => {
    const ok = await playback.playNextForTitle(titleId);
    toastIfPlayFailed(ok);
    openPlayer();
  };
  const handlePlayCard = async (card: ShelfCard) => {
    const ok =
      card.playableId !== null
        ? await playback.playPlayable(card.titleId, card.playableId)
        : await playback.playNextForTitle(card.titleId);
    toastIfPlayFailed(ok);
    openPlayer();
  };
  const handleUpNextPlayNow = () => {
    const next = snap.nextPlayable;
    if (!next || snap.titleId === null) return;
    // Attempt each (current → next) pair at most once: a failing autoplay must toast
    // once, not spin at 0s re-firing play attempts.
    const attemptKey = `${snap.playableId}:${next.playableId}`;
    if (upNextAttemptRef.current === attemptKey) return;
    upNextAttemptRef.current = attemptKey;
    void playback.playPlayable(snap.titleId, next.playableId).then((ok) => {
      if (ok) dispatch({ type: "replace", screen: { name: "player" } });
      else toastIfPlayFailed(ok);
    });
  };
  const handleUpNextCancel = () => {
    void playback.stop().catch(() => {});
    // Land on the show's Details, discarding the stale player/upnext frames beneath it
    // so the next esc leaves Details instead of flashing a dead Player (Phase 7 polish).
    if (snap.titleId !== null) {
      dispatch({ type: "popTo", screen: { name: "details", titleId: snap.titleId } });
    } else {
      dispatch({ type: "back" });
    }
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
    if (editorLockedRef.current) return;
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
      <box flexGrow={1}>
        {screenName === "home" ? (
          <HomeScreen
            service={props.services.home}
            images={props.services.images}
            protocol={imageProtocol}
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
            feedCache={props.services.feedCache}
            pickDirectory={props.services.pickDirectory}
            onEditorLockChange={handleEditorLockChange}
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
            onSkipIntro={() => void playback.skipIntro()}
            images={props.services.images}
            protocol={imageProtocol}
            inputLocked={quitPrompt}
          />
        ) : null}
        {screenName === "upnext" ? (
          <UpNextScreen snap={snap} secondsLeft={upNextSeconds} inputLocked={quitPrompt} images={props.services.images} protocol={imageProtocol} onPlayNow={handleUpNextPlayNow} onCancel={handleUpNextCancel} onEpisodes={handleUpNextCancel} />
        ) : null}
        {quitPrompt ? (
          <box flexDirection="column" padding={1} border borderStyle="single">
            <text>Downloads active — [c] Continue detached · [s] Stop &amp; requeue · [esc] Back</text>
          </box>
        ) : null}
        {state.helpOpen ? <HelpOverlay /> : null}
      </box>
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
        <text>{FOOTER_HINTS[screenName] ?? ""}</text>
      </box>
    </box>
  );
}
