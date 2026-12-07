/** Player remote-control screen + Up Next overlay (spec §3.5/§3.6). Dumb components: render snapshots, emit key actions. */

import { createTextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import type { ReactNode } from "react";
import type { PlaybackSnapshot } from "../services/playback";
import type { ImageProtocolMode, ImageService } from "../services/images";
import { Poster } from "./poster";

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

function bar(frac: number, cells = 24): string {
  const f = Math.max(0, Math.min(cells, Math.round(frac * cells)));
  return `[${"█".repeat(f)}${"░".repeat(cells - f)}]`;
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
  images?: ImageService;
  protocol?: ImageProtocolMode;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}

export function PlayerScreen(props: PlayerScreenProps): ReactNode {
  const { snap } = props;
  useKeyboard((key) => {
    if (props.inputLocked) return;
    const name = key.shift && key.name === "n" ? "N" : key.name;
    if (key.name === "space") props.onPause();
    else if (name === "right" || name === "l") props.onSeek(5);
    else if (name === "left" || name === "h") props.onSeek(-5);
    else if (name === "up") props.onVolume(5);
    else if (name === "down") props.onVolume(-5);
    else if (name === "n") props.onNext();
    else if (name === "N") props.onPrev();
    else if (name === "s") props.onCycleSub();
    else if (name === "a") props.onCycleAudio();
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

  return (
    <box flexDirection="row" padding={1}>
      {props.images && snap.posterUrl ? (
        <Poster service={props.images} url={snap.posterUrl} width={14} height={8} protocol={props.protocol ?? null} label={snap.titleName ?? ""} />
      ) : null}
      <box flexDirection="column" paddingLeft={props.images && snap.posterUrl ? 2 : 0}>
        <text>
          {snap.titleName ?? "Nothing playing"}
          {snap.episodeLabel ? ` — EP${snap.episodeLabel}` : ""}
        </text>
        <text>
          {statusText} {bar(snap.duration > 0 ? snap.timePos / snap.duration : 0)} {fmt(snap.timePos)} / {fmt(snap.duration)}
        </text>
        <text>
          Vol {snap.volume} · Subs: {snap.subTrack ?? "—"} · Audio: {snap.audioTrack ?? "—"}
        </text>
        {snap.error ? <text>{snap.error}</text> : null}
        {snap.introEndAt !== null ? <text>[i] Skip intro</text> : null}
        <text>space pause · ←→ seek · ↑↓ volume · n/N episode · s subs · a audio · esc back</text>
      </box>
    </box>
  );
}

export interface UpNextScreenProps {
  snap: PlaybackSnapshot;
  secondsLeft: number;
  onPlayNow(): void;
  onCancel(): void;
  onEpisodes(): void;
  images?: ImageService;
  protocol?: ImageProtocolMode;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}

export function UpNextScreen(props: UpNextScreenProps): ReactNode {
  useKeyboard((key) => {
    if (props.inputLocked) return;
    if (key.name === "enter" || key.name === "return") props.onPlayNow();
    else if (key.name === "e") props.onEpisodes();
    // esc is handled by App (cancel semantics differ from plain back)
  });
  const next = props.snap.nextPlayable;
  return (
    <box flexDirection="row" padding={1} border borderStyle="single">
      {props.images && next?.posterUrl ? (
        <Poster service={props.images} url={next.posterUrl} width={14} height={8} protocol={props.protocol ?? null} label={next.label} />
      ) : null}
      <box flexDirection="column" paddingLeft={props.images && next?.posterUrl ? 2 : 0}>
        <text>Up Next</text>
        <text>
          {props.snap.titleName ?? ""} — EP{next?.label ?? "?"}
        </text>
        <text>Playing in {Math.ceil(props.secondsLeft)}s…</text>
        <text>[enter] Play now · [esc] Cancel · [e] Episodes</text>
      </box>
    </box>
  );
}

export interface MiniPlayerProps {
  snap: PlaybackSnapshot;
  onTogglePause(): void;
  onNext(): void;
  onPrev(): void;
  onExpand(): void;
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
  const cells = Math.max(8, width - 4 - times.length - 1);
  const title = `${snap.titleName ?? ""}${snap.episodeLabel ? ` EP${snap.episodeLabel}` : ""}`;
  const pos = `${snap.queueIndex + 1}/${snap.queueLength}`;
  const glyph = snap.paused || snap.status === "paused" || snap.status === "idle" ? "▶" : "⏸";
  const titleBudget = Math.max(8, width - 28 - pos.length);
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} backgroundColor="#0d1420">
      <box flexDirection="row">
        {props.images && snap.posterUrl ? (
          <Poster service={props.images} url={snap.posterUrl} width={5} height={2} protocol={props.protocol ?? null} label={snap.episodeLabel ?? ""} />
        ) : (
          <box width={5} height={2} backgroundColor="#22344d" justifyContent="center" alignItems="center">
            <text fg="#9fc2e8">{`EP${snap.episodeLabel ?? ""}`}</text>
          </box>
        )}
        <text wrapMode="none" fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
          {" "}
          {truncate(title, titleBudget)}
        </text>
        <text fg="#5b6a7a"> {pos}</text>
        <box flexGrow={1} />
        <text fg="#d6deeb">{`⏮ ${glyph} ⏭`}</text>
      </box>
      <box flexDirection="row">
        <text fg="#9fc2e8">{bar(frac, cells)}</text>
        <text fg="#8b98a9"> {times}</text>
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
