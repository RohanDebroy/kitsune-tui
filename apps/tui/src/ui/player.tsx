/** Player remote-control screen + Up Next overlay (spec §3.5/§3.6). Dumb components: render snapshots, emit key actions. */

import { createTextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PlaybackSnapshot } from "../services/playback";
import type { ImageProtocolMode, ImageService } from "../services/images";
import { Poster } from "./poster";
import { useExtraChromeRows } from "./chrome";

function fmt(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const ss = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}:${String(m % 60).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }
  return `${m}:${String(ss).padStart(2, "0")}`;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function seekTrack(frac: number, cells: number): ReactNode {
  const f = Math.max(0, Math.min(cells - 1, Math.round(frac * cells)));
  return (
    <>
      <text fg="#9fc2e8">{"─".repeat(f)}</text>
      <text fg="#ffffff">●</text>
      <text fg="#2a3648">{"─".repeat(Math.max(0, cells - f - 1))}</text>
    </>
  );
}

export function queueWindow<T>(entries: T[], cursor: number, visibleCount: number): { start: number; visible: T[] } {
  const start = Math.min(
    Math.max(0, cursor - Math.floor(visibleCount / 2)),
    Math.max(0, entries.length - visibleCount),
  );
  return { start, visible: entries.slice(start, start + visibleCount) };
}

export interface QueuePanelEntry {
  playableId: number;
  titleName: string;
  label: string;
  watched: boolean;
}

export interface QueuePanelProps {
  /** Full queue in playback order; grouping/windowing happen inside. */
  entries: QueuePanelEntry[];
  currentIndex: number;
  cursor: number;
  focused: boolean;
  /** Max display rows (group headers + entries) to show. */
  visibleRows: number;
  width: number;
  borderColor?: string;
  showHint: boolean;
  hintText?: string;
  headerRight?: ReactNode;
}

type QueueDisplayRow =
  | { kind: "header"; title: string }
  | { kind: "entry"; entry: QueuePanelEntry; queueIndex: number };

export function QueuePanel(props: QueuePanelProps): ReactNode {
  // Group by series title in first-added order; entries keep queue order
  // within their group. Playback order/cursor stay by queue index.
  const groups = new Map<string, { entry: QueuePanelEntry; queueIndex: number }[]>();
  props.entries.forEach((entry, idx) => {
    const group = groups.get(entry.titleName);
    if (group) group.push({ entry, queueIndex: idx });
    else groups.set(entry.titleName, [{ entry, queueIndex: idx }]);
  });
  const rows: QueueDisplayRow[] = [];
  for (const [title, groupEntries] of groups) {
    rows.push({ kind: "header", title });
    for (const item of groupEntries) {
      rows.push({ kind: "entry", entry: item.entry, queueIndex: item.queueIndex });
    }
  }
  const cursorRow = Math.max(0, rows.findIndex((r) => r.kind === "entry" && r.queueIndex === props.cursor));
  const { visible } = queueWindow(rows, cursorRow, Math.max(1, props.visibleRows));
  const position = props.entries.length > 0 ? `${props.currentIndex + 1}/${props.entries.length}` : "";
  return (
    <box flexDirection="column" width={props.width} border={["left"]} borderStyle="single" borderColor={props.borderColor ?? "#1c2735"} paddingLeft={2}>
      <box flexDirection="row">
        <text fg="#5b6a7a">QUEUE</text>
        <box flexGrow={1} />
        {position ? <text fg="#5b6a7a">{position} </text> : null}
        {props.headerRight}
      </box>
      <box height={1} />
      {visible.map((row, vi) => {
        if (row.kind === "header") {
          return (
            <box key={`h:${row.title}`} flexDirection="row" width={props.width - 3}>
              <text fg="#9fb2c8" attributes={createTextAttributes({ bold: true })} wrapMode="none">
                {truncate(row.title, props.width - 8)}
              </text>
            </box>
          );
        }
        const e = row.entry;
        const idx = row.queueIndex;
        const isCurrent = idx === props.currentIndex;
        const isCursor = props.focused && idx === props.cursor;
        const label = `EP${e.label}`;
        return (
          <box key={e.playableId} flexDirection="row" width={props.width - 3} {...(isCurrent ? { backgroundColor: "#1d3350" } : {})}>
            <text fg={isCurrent || isCursor ? "#ffffff" : "#4f8ff7"}>{isCurrent ? "▶ " : isCursor ? "▸ " : "  "}</text>
            <text wrapMode="none" fg={isCurrent ? "#ffffff" : e.watched ? "#5b6a7a" : "#d6deeb"}>
              {truncate(label, props.width - 8)}
            </text>
            {e.watched ? <text fg="#3fb68b"> ✓</text> : null}
          </box>
        );
      })}
      {props.showHint ? <text fg="#5b6a7a">{props.hintText ?? "enter play · x remove · K/J move · esc back"}</text> : null}
    </box>
  );
}

export interface QueueDrawerProps {
  snap: PlaybackSnapshot;
  onClose(): void;
  onOpenPlayer(): void;
  onClearQueue(): void;
  onPlayQueueIndex(index: number): void;
  onRemoveQueueEntry(index: number): void;
  onMoveQueueEntry(from: number, to: number): void;
}

/** Right-side queue overlay (spec 2026-12-07-queue-drawer): always-focused queue list over the current screen. */
export function QueueDrawer(props: QueueDrawerProps): ReactNode {
  const { snap } = props;
  const { width, height } = useTerminalDimensions();
  const extraChrome = useExtraChromeRows();
  const entries = snap.queueEntries ?? [];
  const [cursor, setCursor] = useState(Math.max(0, snap.queueIndex));
  const [confirmClear, setConfirmClear] = useState(false);
  // Follow the playing *entry* (identity), not its index: removals/moves can
  // shift queueIndex without changing what's playing, and the cursor must not
  // teleport then. Length changes only clamp.
  const currentPlayableId = entries[snap.queueIndex]?.playableId;
  const prevCurrentIdRef = useRef(currentPlayableId);
  useEffect(() => {
    if (currentPlayableId !== prevCurrentIdRef.current) {
      prevCurrentIdRef.current = currentPlayableId;
      setCursor(Math.max(0, Math.min(snap.queueIndex, Math.max(0, entries.length - 1))));
    }
  }, [currentPlayableId, snap.queueIndex, entries.length]);
  useEffect(() => {
    setCursor((c) => Math.min(c, Math.max(0, entries.length - 1)));
  }, [entries.length]);
  const drawerW = Math.min(44, Math.max(28, Math.floor(width * 0.38)));

  useKeyboard((key) => {
    const name =
      key.shift && (key.name === "n" || key.name === "k" || key.name === "j")
        ? key.name.toUpperCase()
        : key.name;
    if (confirmClear) {
      if (key.name === "enter" || key.name === "return") {
        setConfirmClear(false);
        props.onClearQueue();
      } else if (key.name === "escape") {
        setConfirmClear(false);
      }
      return;
    }
    if (key.shift && key.name === "c") {
      setConfirmClear(true);
      return;
    }
    // `v` toggle is owned solely by App's ref-synced gate: handling it here too
    // would double-close on same-tick bursts (this handler still runs on the
    // press that reopens, before unmount).
    if (key.name === "escape") {
      key.stopPropagation();
      props.onClose();
      return;
    }
    if (key.name === "tab") {
      key.stopPropagation();
      props.onOpenPlayer(); // App closes the drawer, then opens the full Player
      return;
    }
    if (name === "n" || name === "N") {
      key.stopPropagation(); // swallowed: global transport is inert while the drawer owns keys
      return;
    }
    if (name === "up" || name === "k") {
      setCursor((c) => Math.max(0, c - 1));
      return;
    }
    if (name === "down" || name === "j") {
      setCursor((c) => Math.min(Math.max(0, entries.length - 1), c + 1));
      return;
    }
    if (key.name === "enter" || key.name === "return") {
      props.onPlayQueueIndex(cursor); // play-and-stay: drawer remains open
      return;
    }
    if (key.name === "x") {
      props.onRemoveQueueEntry(cursor);
      return;
    }
    if (name === "K") {
      props.onMoveQueueEntry(cursor, cursor - 1);
      setCursor((c) => Math.max(0, c - 1));
      return;
    }
    if (name === "J") {
      props.onMoveQueueEntry(cursor, cursor + 1);
      setCursor((c) => Math.min(Math.max(0, entries.length - 1), c + 1));
      return;
    }
  });

  return (
    <box position="absolute" top={0} right={0} bottom={0} width={drawerW} backgroundColor="#0d1420">
      <QueuePanel
        entries={entries} currentIndex={snap.queueIndex}
        cursor={cursor} focused visibleRows={Math.max(1, height - 12 - extraChrome)}
        width={drawerW}
        borderColor="#264f78" showHint hintText={confirmClear ? "Clear ALL episodes? enter confirm · esc cancel" : "enter play · tab expand · x remove · K/J move · C clear · esc back"}
        headerRight={
          <box
            flexShrink={0}
            backgroundColor="#264f78"
            paddingLeft={1}
            paddingRight={1}
            onMouseDown={(e) => {
              if (e.button === 0) props.onClose();
            }}
          >
            <text fg="#ffffff">✕ Close</text>
          </box>
        }
      />
    </box>
  );
}

export interface PlayerScreenProps {
  snap: PlaybackSnapshot;
  onPause(): void;
  onSeek(sec: number): void;
  onVolume(delta: number): void;
  onNext(): void;
  onPrev(): void;
  onCycleSub(): void;
  onCycleAudio(): void;
  onSkipIntro(): void;
  onPlayQueueIndex?(index: number): void;
  onRemoveQueueEntry?(index: number): void;
  onClearQueue?(): void;
  onMoveQueueEntry(from: number, to: number): void;
  /** Fired synchronously when queue-panel focus toggles; App swallows esc-back meanwhile. */
  onQueueFocusChange?(focused: boolean): void;
  images?: ImageService;
  protocol?: ImageProtocolMode;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}

export function PlayerScreen(props: PlayerScreenProps): ReactNode {
  const { snap } = props;
  const { width, height } = useTerminalDimensions();
  const extraChrome = useExtraChromeRows();
  const [queueFocus, setQueueFocus] = useState(false);
  const [confirmClearQueue, setConfirmClearQueue] = useState(false);
  const [queueCursor, setQueueCursor] = useState(Math.max(0, snap.queueIndex));
  const entries = snap.queueEntries ?? [];
  const showQueue = snap.queueLength > 0;

  // Follow the playing *entry* (identity), not its index — removals/moves can
  // shift queueIndex without changing what's playing, and the cursor must not
  // teleport then (same semantics as QueueDrawer). Length changes only clamp.
  const currentPlayableId = entries[snap.queueIndex]?.playableId;
  const prevCurrentIdRef = useRef(currentPlayableId);
  useEffect(() => {
    if (currentPlayableId !== prevCurrentIdRef.current) {
      prevCurrentIdRef.current = currentPlayableId;
      setQueueCursor(Math.max(0, Math.min(snap.queueIndex, Math.max(0, entries.length - 1))));
    }
  }, [currentPlayableId, snap.queueIndex, entries.length]);
  useEffect(() => {
    setQueueCursor((c) => Math.min(c, Math.max(0, entries.length - 1)));
  }, [entries.length]);
  useEffect(
    () => () => {
      props.onQueueFocusChange?.(false);
    },
    // mount-only cleanup: release App's queue-focus gate on unmount
    [],
  );

  const toggleQueueFocus = (focused: boolean) => {
    setQueueFocus(focused);
    props.onQueueFocusChange?.(focused);
  };

  useKeyboard((key) => {
    if (props.inputLocked) return;
    const name =
      key.shift && (key.name === "n" || key.name === "k" || key.name === "j")
        ? key.name.toUpperCase()
        : key.name;
    if (queueFocus) {
      if (confirmClearQueue) {
        if (key.name === "enter" || key.name === "return") {
          setConfirmClearQueue(false);
          props.onClearQueue?.();
        } else if (key.name === "escape") {
          setConfirmClearQueue(false);
        }
        return;
      }
      if (key.shift && key.name === "c") {
        setConfirmClearQueue(true);
        return;
      }
      if (key.name === "escape") {
        key.stopPropagation();
        toggleQueueFocus(false);
        return;
      }
      if (key.name === "tab") {
        toggleQueueFocus(false);
        return;
      }
      if (name === "up" || name === "k") {
        setQueueCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (name === "down" || name === "j") {
        setQueueCursor((c) => Math.min(Math.max(0, entries.length - 1), c + 1));
        return;
      }
      if (key.name === "enter" || key.name === "return") {
        props.onPlayQueueIndex?.(queueCursor);
        return;
      }
      if (key.name === "x") {
        props.onRemoveQueueEntry?.(queueCursor);
        return;
      }
      if (name === "K") {
        props.onMoveQueueEntry?.(queueCursor, queueCursor - 1);
        setQueueCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (name === "J") {
        props.onMoveQueueEntry?.(queueCursor, queueCursor + 1);
        setQueueCursor((c) => Math.min(Math.max(0, entries.length - 1), c + 1));
        return;
      }
      if (key.name === "s" && snap.watchedNotice) return; // banner owns s (App handles skip)
      return; // queue focus swallows other transport keys until toggled back
    }
    if (key.name === "tab" && showQueue) {
      setQueueCursor(Math.max(0, snap.queueIndex));
      toggleQueueFocus(true);
      return;
    }
    if (key.name === "s" && snap.watchedNotice) return; // banner owns s while visible
    if (key.name === "space" || key.name === "p") props.onPause();
    else if (name === "right" || name === "l") props.onSeek(5);
    else if (name === "left" || name === "h") props.onSeek(-5);
    else if (name === "up" || name === "k") props.onVolume(5);
    else if (name === "down" || name === "j") props.onVolume(-5);
    else if (name === "n") props.onNext();
    else if (name === "N") props.onPrev();
    else if (key.name === "s") props.onCycleSub();
    else if (key.name === "a") props.onCycleAudio();
    else if (key.name === "i") props.onSkipIntro();
  });

  const statusText =
    snap.status === "paused"
      ? "⏸ Paused"
      : snap.status === "starting"
        ? "Starting…"
        : snap.status === "ended"
          ? "Finished"
          : snap.status === "error"
            ? "Error"
            : "▶ Playing";

  const queueW = Math.min(44, Math.max(28, Math.floor(width * 0.38)));
  const leftW = Math.max(20, width - 4 - queueW - 1);
  const seekPrefix = `${statusText} `;
  const seekSuffix = ` ${fmt(snap.timePos)} / ${fmt(snap.duration)}`;
  const seekCells = Math.max(8, leftW - seekPrefix.length - seekSuffix.length - 1); // -1 safety, see MiniPlayer

  return (
    <box flexDirection="row" padding={1}>
      <box flexDirection="column" {...(showQueue ? { width: leftW } : {})} flexGrow={showQueue ? 0 : 1}>
        {props.images && snap.posterUrl ? (
          <Poster service={props.images} url={snap.posterUrl} width={14} height={8} protocol={props.protocol ?? null} label={snap.titleName ?? ""} />
        ) : null}
        <box flexDirection="column" paddingTop={1}>
          <text fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
            {snap.episodeLabel ? `EP${snap.episodeLabel}` : (snap.titleName ?? "Nothing playing")}
          </text>
          <text fg="#8b98a9">{snap.titleName ?? ""}</text>
          <box flexDirection="row">
            <text>{seekPrefix}</text>
            {seekTrack(snap.duration > 0 ? snap.timePos / snap.duration : 0, seekCells)}
            <text>{seekSuffix}</text>
          </box>
          <text fg="#d6deeb">{`⏮ ${snap.paused || snap.status === "paused" ? "▶" : "⏸"} ⏭`}</text>
          <text>
            Vol {snap.volume} · Subs: {snap.subTrack ?? "—"} · Audio: {snap.audioTrack ?? "—"}
          </text>
          {snap.error ? <text fg="#d9534f">{snap.error}</text> : null}
          {snap.introEndAt !== null ? <text>[i] Skip intro</text> : null}
          <text fg="#5b6a7a">space/p pause · ←→ seek · ↑↓ volume · n/N episode · s subs · a audio{showQueue ? " · tab queue" : ""} · esc back</text>
        </box>
      </box>
      {showQueue ? (
        <QueuePanel
          entries={entries} currentIndex={snap.queueIndex}
          cursor={queueCursor} focused={queueFocus} visibleRows={Math.max(1, height - 12 - extraChrome)}
          width={queueW} showHint={queueFocus} hintText={confirmClearQueue ? "Clear ALL episodes? enter confirm · esc cancel" : "enter play · x remove · K/J move · C clear · esc back"}
        />
      ) : null}
    </box>
  );
}

export interface MiniPlayerProps {
  snap: PlaybackSnapshot;
  onTogglePause(): void;
  onNext(): void;
  onPrev(): void;
  onQueueToggle(): void;
  onSeekTo(sec: number): void;
  onOpenPlayer(): void;
  images?: ImageService;
  protocol?: ImageProtocolMode;
}

/** Persistent bottom mini-bar (spec §7.1): visible on every view while a queue exists. */
export function MiniPlayer(props: MiniPlayerProps): ReactNode {
  const { snap } = props;
  const { width } = useTerminalDimensions();
  if (snap.queueLength === 0) return null;
  const frac = snap.duration > 0 ? snap.timePos / snap.duration : 0;
  const times = `${fmt(snap.timePos)} / ${fmt(snap.duration)}`;
  // Seek lives in the right column (row 3 of content): inner width = width -
  // root paddingLeft 2 - poster 6 - column paddingLeft 2 - root paddingRight 2;
  // then space + times + 1 safety.
  const cells = Math.max(8, width - 14 - times.length);
  const title = `${snap.titleName ?? ""}${snap.episodeLabel ? ` EP${snap.episodeLabel}` : ""}`;
  const pos = `${snap.queueIndex + 1}/${snap.queueLength}`;
  const glyph = snap.status === "playing" ? "⏸" : snap.status === "starting" ? "…" : "▶";
  const titleBudget = Math.max(8, width - 23 - pos.length); // pads (2+2+2) + poster 6 + space 1 + Queue button 9 + 1 safety
  // Seek track starts after root paddingLeft (2) + poster (6) + column paddingLeft (2).
  const seekOriginX = 10;
  const seekFromX = (x: number): void => {
    if (snap.duration <= 0) return;
    const fracX = Math.min(1, Math.max(0, (x - seekOriginX) / cells));
    props.onSeekTo(Math.round(fracX * snap.duration));
  };
  return (
    <box flexDirection="row" paddingTop={1} paddingBottom={1} paddingLeft={2} paddingRight={2} backgroundColor="#131c29">
      <box
        onMouseDown={(e) => {
          if (e.button === 0) props.onOpenPlayer();
        }}
      >
        {props.images && snap.posterUrl ? (
          <Poster service={props.images} url={snap.posterUrl} width={6} height={3} protocol={props.protocol ?? null} label={snap.episodeLabel ?? ""} />
        ) : (
          <box width={6} height={3} backgroundColor="#5e2438" justifyContent="center" alignItems="center">
            <text fg="#ffffff" attributes={createTextAttributes({ bold: true })}>{`EP${snap.episodeLabel ?? ""}`}</text>
          </box>
        )}
      </box>
      <box flexDirection="column" flexGrow={1} paddingLeft={2}>
        <box flexDirection="row" alignItems="center">
          <box
            onMouseDown={(e) => {
              if (e.button === 0) props.onOpenPlayer();
            }}
          >
            <text wrapMode="none" fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
              {truncate(title, titleBudget)}
            </text>
          </box>
          <text fg="#5b6a7a"> {pos}</text>
          <box flexGrow={1} />
          <box
            backgroundColor="#264f78"
            paddingLeft={1}
            paddingRight={1}
            onMouseDown={(e) => {
              if (e.button === 0) props.onQueueToggle();
            }}
          >
            <text fg="#ffffff">☰ Queue</text>
          </box>
        </box>
        <box flexDirection="row">
          <box flexGrow={1} />
          <box
            backgroundColor="#1d3350" paddingLeft={2} paddingRight={2}
            onMouseDown={(e) => {
              if (e.button === 0) props.onPrev();
            }}
          >
            <text fg="#d6deeb">⏮</text>
          </box>
          <box
            backgroundColor="#264f78" paddingLeft={2} paddingRight={2} marginLeft={1}
            onMouseDown={(e) => {
              if (e.button === 0) props.onTogglePause();
            }}
          >
            <text fg="#ffffff">{glyph}</text>
          </box>
          <box
            backgroundColor="#1d3350" paddingLeft={2} paddingRight={2} marginLeft={1}
            onMouseDown={(e) => {
              if (e.button === 0) props.onNext();
            }}
          >
            <text fg="#d6deeb">⏭</text>
          </box>
          <box flexGrow={1} />
        </box>
        <box flexDirection="row">
          <box
            flexDirection="row"
            width={cells}
            onMouseDown={(e) => {
              if (e.button === 0) seekFromX(e.x);
            }}
            onMouseDrag={(e) => {
              seekFromX(e.x);
            }}
          >
            {seekTrack(frac, cells)}
          </box>
          <text fg="#d6deeb"> {times}</text>
        </box>
      </box>
    </box>
  );
}

export interface WatchedBannerProps {
  label: string;
}

/** Non-interruptive watched-next notice (spec §6): playback already started; skip or close. */
export function WatchedBanner(props: WatchedBannerProps): ReactNode {
  return (
    <box flexDirection="row" paddingLeft={1}>
      <text fg="#ffb454">⚠ EP{props.label} already watched — </text>
      <text fg="#7ab3ff" attributes={createTextAttributes({ bold: true })}>[s]</text>
      <text fg="#ffffff"> Skip to next unwatched</text>
      <text fg="#5b6a7a"> · </text>
      <text fg="#7ab3ff" attributes={createTextAttributes({ bold: true })}>[esc]</text>
      <text fg="#ffffff"> Close</text>
    </box>
  );
}
