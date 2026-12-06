import { basename } from "node:path";
import { createTextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeedCacheRepo, Settings, SettingsRepo, ShelfLayoutRepo, ShelfLayoutRow, TitleRow } from "@tui-stream/storage";
import { SHELF_LABELS } from "@tui-stream/storage";
import { debounce, type SearchService } from "../services/search";
import { DownloadService, type DownloadLiveProgress } from "../services/downloads";
import type { DownloadListRow } from "@tui-stream/storage";
import { type DetailsService, type DetailsView } from "../services/details";
import type { HomeLoad, HomeService, Shelf, ShelfCard } from "../services/home";
import type { ImageProtocolMode, ImageService } from "../services/images";
import { Poster } from "./poster";

/**
 * Slice a long list around the cursor so it fits the terminal. Without this,
 * OpenTUI clips overflow rows unpredictably (episodes at both ends vanish).
 */
export function windowedSlice<T>(items: T[], cursor: number, visible: number): { slice: T[]; start: number } {
  const v = Math.max(1, visible);
  if (items.length <= v) return { slice: items, start: 0 };
  const half = Math.floor(v / 2);
  const start = Math.min(Math.max(0, cursor - half), items.length - v);
  return { slice: items.slice(start, start + v), start };
}

export interface PosterSizeCells {
  w: number;
  h: number;
}

export interface HomePosterSizes {
  feed: PosterSizeCells;
  continueWatching: PosterSizeCells;
  hero: PosterSizeCells;
}

/**
 * Homepage poster cell sizes (2026-12-06 redesign): fixed true-2:3 sizes on tall
 * terminals, proportionally shrunk (with floors) on short ones so hero + a shelf
 * never clip at 80×24. Bases: feed 16×12, Continue Watching 18×14.
 */
export function homePosterSizes(height: number): Omit<HomePosterSizes, "hero"> {
  const scale = Math.min(1, Math.max(0.6, (height - 10) / 26));
  const sized = (baseW: number, baseH: number, floorW: number, floorH: number): PosterSizeCells => ({
    w: Math.max(floorW, Math.ceil(baseW * scale)),
    h: Math.max(floorH, Math.ceil(baseH * scale)),
  });
  return {
    feed: sized(16, 12, 12, 9),
    continueWatching: sized(18, 14, 12, 9),
  };
}

/**
 * Hero poster size derived AFTER the worst shelf block is known, so the invariant
 * `heroPanel + worstShelfBlock + heroGap ≤ height − 4 (App chrome)` holds at every
 * height — the hero yields before shelf content ever clips (review Critical fix).
 * Panel chrome (border + padding) costs 4 rows; poster height clamps to [3, 15].
 */
export function heroPosterSize(height: number, worstBlockH: number, gapsOn: boolean): PosterSizeCells {
  const panelBudget = height - 4 - worstBlockH - (gapsOn ? 1 : 0);
  const h = Math.min(11, Math.max(3, panelBudget - 2));
  return { w: Math.max(4, Math.round((h * 4) / 3)), h };
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** Word-wrap to at most `maxLines` lines of ≤width chars; ellipsize the last line when cut. */
export function wrapLines(s: string, width: number, maxLines: number): string[] {
  const words = s.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  let truncated = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (cur.length === 0) {
      if (w.length > width) lines.push(truncate(w, width));
      else cur = w;
    } else if (cur.length + 1 + w.length <= width) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      if (lines.length === maxLines) {
        truncated = true;
        cur = "";
        break;
      }
      cur = w;
    }
    if (i === words.length - 1 && cur.length > 0) {
      lines.push(cur);
      cur = "";
    }
  }
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1]!;
    lines[lines.length - 1] = last.length >= width ? `${last.slice(0, width - 1)}…` : `${last}…`;
  }
  return lines;
}

function pctBar(pct: number): string {
  const f = Math.max(0, Math.min(20, Math.round(pct / 5)));
  return `[${"█".repeat(f)}${"░".repeat(20 - f)}]`;
}

/**
 * Streaming-style Home (spec §3.1): hero (auto-focused) + windowed shelves.
 * Both axes window around the cursor so long lists never clip (the Phase 2 bug).
 */
export function HomeScreen(props: {
  service?: HomeService;
  onPlayCard?: (card: ShelfCard) => void;
  onOpenDetails?: (titleId: number) => void;
  images?: ImageService;
  protocol?: ImageProtocolMode;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [load, setLoad] = useState<HomeLoad | null>(null);
  /** Focused shelf id; null = hero (or first shelf when there is no hero). */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [cursors, setCursors] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<string | null>(null);
  const { width, height } = useTerminalDimensions();
  const loadGen = useRef(0);

  const runLoad = useCallback(async () => {
    const service = props.service;
    if (!service) return;
    const gen = ++loadGen.current;
    const first = await service.load();
    if (gen !== loadGen.current) return; // superseded by a newer load — discard
    setLoad(first);
    if (first.staleFeeds) {
      await service.refreshFeeds().catch(() => {});
      if (gen !== loadGen.current) return;
      const refreshed = await service.load();
      if (gen !== loadGen.current) return;
      setLoad(refreshed);
    }
  }, [props.service]);

  useEffect(() => {
    void runLoad();
    return () => {
      loadGen.current++; // invalidate any in-flight load on unmount
    };
  }, [runLoad]);

  const shelves = load?.shelves ?? [];
  const hero = load?.hero ?? null;
  // Write back focus when the focused shelf vanished (reload/toggle): fall to hero/first shelf.
  useEffect(() => {
    if (load && focusId !== null && !load.shelves.some((s) => s.id === focusId)) {
      setFocusId(null);
    }
  }, [load, focusId]);
  const idxById = focusId ? shelves.findIndex((s) => s.id === focusId) : -1;
  const effShelf = idxById >= 0 ? idxById : hero ? -1 : shelves.length > 0 ? 0 : -1;
  const cardCursorFor = (shelfId: string, len: number) =>
    Math.min(cursors[shelfId] ?? 0, Math.max(0, len - 1));
  const setCardCursor = (shelfId: string, v: number) =>
    setCursors((cs) => ({ ...cs, [shelfId]: v }));

  const focusedCard = (): ShelfCard | null => {
    if (effShelf === -1) {
      return hero
        ? {
            titleId: hero.titleId,
            titleName: hero.titleName,
            kind: hero.kind,
            poster: hero.poster,
            badge: hero.episodeLabel ? `EP ${hero.episodeLabel}` : null,
            playableId: hero.playableId,
            progressPct: null,
            progressLabel: null,
            synopsis: hero.synopsis,
            year: hero.year,
            genres: hero.genres,
          }
        : null;
    }
    const shelf = shelves[effShelf];
    return shelf ? (shelf.cards[cardCursorFor(shelf.id, shelf.cards.length)] ?? null) : null;
  };

  useKeyboard((key) => {
    if (props.inputLocked) return;
    if (!props.service) return;
    const name = key.shift && key.name === "g" ? "G" : key.name;
    const shelf = effShelf >= 0 ? shelves[effShelf] : undefined;
    if (name === "up" || name === "k") {
      if (effShelf > 0) setFocusId(shelves[effShelf - 1]!.id);
      else if (effShelf === 0 && hero) setFocusId(null);
    } else if (name === "down" || name === "j") {
      const target = Math.min(Math.max(0, shelves.length - 1), effShelf + 1);
      if (shelves[target]) setFocusId(shelves[target]!.id);
    } else if (name === "left" || name === "h") {
      if (shelf) setCardCursor(shelf.id, Math.max(0, cardCursorFor(shelf.id, shelf.cards.length) - 1));
    } else if (name === "right" || name === "l") {
      if (shelf) setCardCursor(shelf.id, Math.min(Math.max(0, shelf.cards.length - 1), cardCursorFor(shelf.id, shelf.cards.length) + 1));
    } else if (name === "g") {
      if (shelf) setCardCursor(shelf.id, 0);
    } else if (name === "G") {
      if (shelf) setCardCursor(shelf.id, Math.max(0, shelf.cards.length - 1));
    } else if (name === "enter" || name === "return") {
      const card = focusedCard();
      if (card) props.onPlayCard?.(card);
    } else if (name === "i") {
      const card = focusedCard();
      if (card) props.onOpenDetails?.(card.titleId);
    } else if (name === "a") {
      const card = focusedCard();
      if (card) {
        const nowWatched = props.service.toggleWatchlist(card.titleId);
        setToast(nowWatched ? "Added to watchlist" : "Removed from watchlist");
        void runLoad();
      }
    } else if (name === "d") {
      setToast("Open a title with i to download episodes.");
    }
  });

  if (!props.service) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Nothing here yet. Press / and search for something to watch.</text>
      </box>
    );
  }
  if (!load) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Loading home…</text>
      </box>
    );
  }
  if (!hero && shelves.length === 0) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Nothing here yet. Press / and search for something to watch.</text>
        {toast ? <text>{toast}</text> : null}
      </box>
    );
  }

  const sizes = homePosterSizes(height);
  const gapsOn = height >= 34; // decorative spacing rows only when the budget allows
  // Shelf block heights: header + gap + poster + title + meta (+ progress bar row when any card has progress).
  const posterFor = (shelfId: string): PosterSizeCells =>
    shelfId === "continue-watching" ? sizes.continueWatching : sizes.feed;
  const blockH = (shelf: Shelf): number =>
    1 + (gapsOn ? 1 : 0) + posterFor(shelf.id).h + 1 + 1 + (shelf.cards.some((c) => c.progressPct !== null) ? 1 : 0);
  const worstBlockH = shelves.reduce((m, s) => Math.max(m, blockH(s)), 0);
  const heroDims = heroPosterSize(height, worstBlockH, gapsOn);
  const panelW = Math.min(Math.max(24, width - 4), 118); // ultrawide: cap panel instead of stretching it
  const heroH = hero ? heroDims.h + 2 : 0; // panel: border rows only (poster bleeds flush)
  // Fit a window of shelves containing the focused one into the content box
  // (terminal height minus App chrome: header+rule and footer+rule = 4 rows,
  // minus hero panel/gap and the in-flow toast row when shown),
  // expanding downward first, then upward, then downward again.
  const innerH = Math.max(1, height - 4 - heroH - (hero && gapsOn ? 1 : 0) - (toast ? 1 : 0));
  let shelfStart = 0;
  let shelfEnd = Math.min(1, shelves.length);
  let used = 0;
  if (shelves.length > 0) {
    const eff = Math.max(0, Math.min(effShelf, shelves.length - 1));
    let lo = eff;
    let hi = eff + 1;
    used = blockH(shelves[eff]!);
    const grow = (idx: number, dir: 1 | -1): boolean => {
      const cost = 1 + blockH(shelves[idx]!); // +1 divider between shelves
      if (used + cost > innerH) return false;
      used += cost;
      if (dir === 1) hi++;
      else lo--;
      return true;
    };
    let grew = true;
    while (grew) {
      grew = false;
      if (hi < shelves.length && grow(hi, 1)) grew = true;
      if (lo > 0 && grow(lo - 1, -1)) grew = true;
    }
    shelfStart = lo;
    shelfEnd = hi;
  }
  // Peek the next shelf at the bottom edge (clipped by the overflow-hidden container)
  // so leftover budget never pools as void while more shelves exist. When everything
  // fits, distribute slack as extra blank rows between shelves instead.
  const peek = shelfEnd < shelves.length && innerH - used >= 3;
  if (peek) shelfEnd++;
  const slack = Math.max(0, innerH - used);
  const gapCount = Math.max(0, shelfEnd - shelfStart - 1);
  const extraBlanks = peek || gapCount === 0 ? 0 : Math.min(4, Math.floor(slack / gapCount));
  const shelfSlice = shelves.slice(shelfStart, shelfEnd);

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2}>
      {hero ? (
        <box
          flexDirection="row"
          border
          borderStyle="single"
          borderColor={effShelf === -1 ? "#2a3648" : "#1c2735"}
          paddingLeft={1}
          width={panelW}
          height={heroDims.h + 2}
        >
          <box flexDirection="column" flexGrow={1} justifyContent="center" paddingRight={1}>
            <text
              attributes={createTextAttributes({ bold: true })}
              fg={effShelf === -1 ? "#ffffff" : "#8b98a9"}
            >
              {truncate(hero.titleName, Math.max(8, panelW - heroDims.w - 4))}
            </text>
            <text fg={effShelf === -1 ? "#9fb2c8" : "#8b98a9"}>
              {truncate(
                `EP${hero.episodeLabel}${hero.year ? ` · ${hero.year}` : ""} · ${hero.kind}${hero.genres.length > 0 ? ` · ${hero.genres.join(", ")}` : ""}`,
                Math.max(8, panelW - heroDims.w - 4),
              )}
            </text>
            {heroDims.h >= 9 && hero.synopsis?.trim() ? <box height={1} /> : null}
            {hero.synopsis?.trim() && heroDims.h > 3 ? (
              <>
                {wrapLines(
                  hero.synopsis.trim(),
                  Math.max(8, panelW - heroDims.w - 4),
                  Math.min(2, Math.max(1, heroDims.h - 3)),
                ).map((line, i) => (
                  <text key={i} fg="#7d8ca3">
                    {line}
                  </text>
                ))}
              </>
            ) : null}
            {heroDims.h >= 9 ? <box height={1} /> : null}
            <box flexDirection="row" gap={1}>
              <box backgroundColor={effShelf === -1 ? "#d6deeb" : "#2a3648"}>
                <text fg={effShelf === -1 ? "#0b0e13" : "#8b98a9"}>▶ Play EP{hero.episodeLabel}</text>
              </box>
              <text fg="#8b98a9">
                {hero.inWatchlist ? "✓ Watchlist (a removes)" : "+ Watchlist (a)"} · i info
              </text>
            </box>
          </box>
          {hero.poster && props.images ? (
            <Poster
              service={props.images}
              url={hero.poster}
              width={heroDims.w}
              height={heroDims.h}
              protocol={props.protocol ?? null}
              label={hero.kind}
            />
          ) : (
            <box width={heroDims.w} height={heroDims.h} />
          )}
        </box>
      ) : null}
      {hero && gapsOn ? <box height={1} /> : null}
      <box flexDirection="column" height={innerH} overflow="hidden">
      {shelfSlice.map((shelf, idx) => {
        const shelfIdx = shelfStart + idx;
        const dims = posterFor(shelf.id);
        const cursor = cardCursorFor(shelf.id, shelf.cards.length);
        const fitCards = Math.max(1, Math.floor((width - 4) / (dims.w + 1)));
        // Reserve one cell for the › overflow marker when cards remain right.
        const visibleCards = shelf.cards.length > fitCards ? Math.max(1, fitCards - 1) : fitCards;
        const { slice: cards, start: cardStart } = windowedSlice(shelf.cards, cursor, visibleCards);
        const shelfFocused = shelfIdx === effShelf;
        const headerHints =
          `${idx === 0 && shelfStart > 0 ? " · ↑ more above" : ""}` +
          `${idx === shelfSlice.length - 1 && shelfEnd < shelves.length ? " · ↓ more shelves" : ""}`;
        return (
          <box key={shelf.id} flexDirection="column" flexShrink={0}>
            {idx > 0 ? <text fg="#1c2735">{"─".repeat(Math.max(1, width - 4))}</text> : null}
            {idx > 0 && extraBlanks > 0 ? <box height={extraBlanks} /> : null}
            <text
              fg={shelfFocused ? "#ffffff" : "#8b98a9"}
              {...(shelfFocused ? { attributes: createTextAttributes({ bold: true }) } : {})}
            >
              {shelfFocused ? "▸ " : "  "}
              {shelf.title} · {shelf.cards.length}
              {headerHints}
            </text>
            {gapsOn ? <box height={1} /> : null}
            <box flexDirection="row">
              {cards.map((card, cIdx) => {
                const i = cardStart + cIdx;
                const focused = shelfFocused && i === cursor;
                const textFg = focused ? "#ffffff" : "#8b98a9";
                const filled =
                  card.progressPct !== null
                    ? Math.max(0, Math.min(dims.w, Math.round((dims.w * card.progressPct) / 100)))
                    : 0;
                return (
                  <box key={`${card.titleId}-${card.playableId ?? "next"}`} width={dims.w + 1} paddingRight={1}>
                    {props.images ? (
                      <Poster
                        service={props.images}
                        url={card.poster}
                        width={dims.w}
                        height={dims.h}
                        protocol={props.protocol ?? null}
                        label={card.badge ?? card.kind}
                      />
                    ) : (
                      <box width={dims.w} height={dims.h} justifyContent="center" alignItems="center">
                        <text>{card.badge ?? card.kind}</text>
                      </box>
                    )}
                    <text
                      fg={textFg}
                      {...(focused ? { attributes: createTextAttributes({ bold: true }) } : {})}
                    >
                      {focused ? "▶ " : ""}
                      {truncate(card.titleName, dims.w - (focused ? 2 : 0))}
                    </text>
                    <text fg={textFg}>
                      {truncate(
                        `${card.badge ? `[${card.badge}] ` : ""}${card.progressPct !== null ? `${card.progressPct}%` : card.kind}`,
                        dims.w,
                      )}
                    </text>
                    {card.progressPct !== null ? (
                      <text fg="#3fb68b">
                        {"█".repeat(filled)}
                        {"░".repeat(Math.max(0, dims.w - filled))}
                      </text>
                    ) : null}
                  </box>
                );
              })}
              {cardStart + cards.length < shelf.cards.length ? <text fg="#8b98a9">›</text> : null}
            </box>
          </box>
        );
      })}
      </box>
      {toast ? <text>{toast}</text> : null}
    </box>
  );
}

export function SearchScreen(props: {
  service: SearchService;
  focused: boolean;
  onOpen: (titleId: number) => void;
  onPlayNext?: (titleId: number) => void;
  images?: ImageService;
  protocol?: ImageProtocolMode;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TitleRow[]>([]);
  const [selected, setSelected] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const generation = useRef(0);

  useKeyboard((key) => {
    if (props.inputLocked) return;
    if (key.name === "up") setSelected((s) => Math.max(0, s - 1));
    else if (key.name === "down") setSelected((s) => Math.min(Math.max(0, results.length - 1), s + 1));
    else if (key.name === "p" && key.ctrl) {
      const row = results[selected];
      if (row) props.onPlayNext?.(row.id);
    }
  });
  const { height: searchHeight } = useTerminalDimensions();
  const visibleResults = Math.max(3, searchHeight - 8);
  const { slice: resultSlice, start: resultStart } = windowedSlice(results, selected, visibleResults);

  const runSearch = useMemo(
    () =>
      debounce((value: string) => {
        const gen = ++generation.current;
        void props.service
          .search(value)
          .then((rows) => {
            if (generation.current !== gen) return; // stale response
            setResults(rows);
            setSelected(0);
            const errors = props.service.lastErrors();
            setWarning(errors.length > 0 ? `Some providers failed: ${errors.map((e) => e.providerId).join(", ")}` : null);
          })
          .catch((cause: unknown) => {
            if (generation.current !== gen) return;
            setWarning(`Search failed: ${cause instanceof Error ? cause.message : String(cause)}`);
          });
      }, 300),
    [props.service],
  );

  const preview = results[selected] ?? null;
  return (
    <box flexDirection="row" padding={1}>
      <box flexDirection="column" flexGrow={1}>
        <box flexDirection="row">
          <text>Search: </text>
          <input
            focused={props.focused}
            placeholder="type a title…"
            value={query}
            style={{ flexGrow: 1 }}
            onInput={(value: string) => {
              setQuery(value);
              runSearch(value);
            }}
            onSubmit={() => {
              const row = results[selected];
              if (row) props.onOpen(row.id);
            }}
          />
        </box>
        {warning ? <text>{warning}</text> : null}
        {query.trim() === "" ? (
          <text>Start typing — results appear as you type. Enter opens a detail page.</text>
        ) : results.length === 0 ? (
          <text>No results.</text>
        ) : (
          <>
            {resultStart > 0 ? <text>▲ {resultStart} more above</text> : null}
            {resultSlice.map((row, idx) => {
              const i = resultStart + idx;
              return (
                <text key={row.id}>
                  {i === selected ? "▶ " : "  "}
                  {row.name}
                  {row.year ? ` (${row.year})` : ""}
                  {row.genres.length > 0 ? ` · ${row.genres.join(", ")}` : ""}
                </text>
              );
            })}
            {resultStart + resultSlice.length < results.length ? (
              <text>▼ {results.length - (resultStart + resultSlice.length)} more below</text>
            ) : null}
          </>
        )}
      </box>
      {preview && props.images ? (
        <box flexDirection="column" width={22} paddingLeft={2}>
          <Poster service={props.images} url={preview.poster} width={18} height={12} protocol={props.protocol ?? null} label={preview.kind} />
          <text>{truncate(preview.name, 20)}</text>
          <text>
            {preview.kind}
            {preview.year ? ` · ${preview.year}` : ""}
          </text>
          {preview.genres.length > 0 ? <text>{truncate(preview.genres.join(", "), 20)}</text> : null}
        </box>
      ) : null}
    </box>
  );
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

/** Queue screen (spec §3.8): Downloading / Waiting (queued+paused) / Completed sections, windowed so long queues never clip. */
export function QueueScreen(props: {
  service: DownloadService;
  onPlay: (titleId: number, playableId: number) => void;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [rows, setRows] = useState<DownloadListRow[]>(() => props.service.list());
  const [live, setLive] = useState<Map<number, DownloadLiveProgress>>(new Map());
  const [cursor, setCursor] = useState(0);
  const { height } = useTerminalDimensions();

  useEffect(() => props.service.subscribe((r, l) => {
    setRows(r);
    setLive(l);
  }), [props.service]);

  const downloading = rows.filter((r) => r.status === "downloading");
  const waiting = rows.filter((r) => r.status === "queued" || r.status === "paused");
  const completed = rows.filter((r) => r.status === "done" || r.status === "failed" || r.status === "cancelled");
  const flat = [...downloading, ...waiting, ...completed];
  const effCursor = flat.length === 0 ? -1 : Math.min(cursor, flat.length - 1);
  const focused = effCursor >= 0 ? flat[effCursor] : undefined;
  const flatIndexById = new Map(flat.map((r, i) => [r.id, i]));

  useKeyboard((key) => {
    if (props.inputLocked) return;
    const name = key.shift && (key.name === "k" || key.name === "j") ? key.name.toUpperCase() : key.name;
    if (name === "up" || name === "k") setCursor((c) => Math.max(0, c - 1));
    else if (name === "down" || name === "j") setCursor((c) => Math.min(Math.max(0, flat.length - 1), c + 1));
    else if (key.name === "space" && focused) {
      if (focused.status === "downloading") props.service.pause(focused.id);
      else if (focused.status === "paused" || focused.status === "queued") void props.service.resume(focused.id);
    } else if (name === "x" && focused) void props.service.cancel(focused.id);
    else if (name === "r" && focused) void props.service.retry(focused.id);
    else if (name === "K" && focused) props.service.move(focused.id, -1);
    else if (name === "J" && focused) props.service.move(focused.id, 1);
    else if (name === "c") props.service.clearDone();
    else if ((name === "p" || name === "enter" || name === "return") && focused?.status === "done") {
      props.onPlay(focused.titleId, focused.playableId);
    }
  });

  if (rows.length === 0) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Download queue empty.</text>
        <text>Press d on an episode to queue it.</text>
      </box>
    );
  }

  // Each row is 2 lines; reserve lines for App chrome (header+footer ≈2, padding ≈2)
  // and up to 3 section headers + scroll indicators.
  const visibleRows = Math.max(1, Math.floor(Math.max(6, height - 9) / 2));
  const { slice: windowSlice, start: windowStart } = windowedSlice(flat, Math.max(0, effCursor), visibleRows);
  const visibleIds = new Set(windowSlice.map((r) => r.id));

  const rowLine = (row: DownloadListRow) => {
    const i = flatIndexById.get(row.id) ?? -1;
    const lv = live.get(row.id);
    let detail = "";
    if (row.status === "downloading") {
      detail = lv
        ? `${pctBar(lv.pct ?? 0)} ${lv.pct ?? 0}% · ${fmtBytes(lv.bytesDone)}/${fmtBytes(lv.bytesTotal)}${lv.speed ? ` · ${lv.speed}` : ""}${lv.eta ? ` · ETA ${lv.eta}` : ""}`
        : "downloading…";
    } else if (row.status === "paused") detail = "⏸ paused";
    else if (row.status === "queued") detail = "queued";
    else if (row.status === "done") detail = `✓ ${row.path ? basename(row.path) : "done"} · p to play`;
    else if (row.status === "failed") detail = `✗ ${row.error ?? "failed"} · r retry`;
    else detail = "✗ cancelled · r retry";
    return (
      <box key={row.id} flexDirection="column">
        <text>
          {i === effCursor ? "▶ " : "  "}
          {row.titleName} EP{row.epLabel}
        </text>
        <text>  {detail}</text>
      </box>
    );
  };

  const section = (label: string, sectionRows: DownloadListRow[]) => {
    const visible = sectionRows.filter((r) => visibleIds.has(r.id));
    if (visible.length === 0) return null;
    return (
      <>
        <text>{label}</text>
        {visible.map(rowLine)}
      </>
    );
  };

  return (
    <box flexDirection="column" padding={1}>
      {windowStart > 0 ? <text>▲ {windowStart} above</text> : null}
      {section("Downloading", downloading)}
      {section(`Waiting (${waiting.length})`, waiting)}
      {section(`Completed (${completed.length})`, completed)}
      {windowStart + windowSlice.length < flat.length ? (
        <text>▼ {flat.length - (windowStart + windowSlice.length)} below</text>
      ) : null}
    </box>
  );
}

const WATCHED_VALUES = [80, 85, 90, 95, 100];

export type SettingsRowKey = "autoplayNext" | "watchedAtPct" | "imageMode" | "showBanner";
export const SETTINGS_ROWS: { key: SettingsRowKey; label: string }[] = [
  { key: "autoplayNext", label: "Autoplay next" },
  { key: "watchedAtPct", label: "Mark watched at" },
  { key: "imageMode", label: "Image mode" },
  { key: "showBanner", label: "Show banner" },
];

const IMAGE_MODES: Settings["imageMode"][] = ["auto", "kitty", "sixel", "iterm2", "blocks", "off"];

/** Pure cycling logic for one settings row; dir = +1 (right/enter) | -1 (left). */
export function cycleSetting(current: Settings, key: SettingsRowKey, dir: 1 | -1): Partial<Settings> {
  switch (key) {
    case "autoplayNext":
      return { autoplayNext: !current.autoplayNext };
    case "watchedAtPct": {
      const idx = Math.max(0, WATCHED_VALUES.indexOf(current.watchedAtPct));
      const next = WATCHED_VALUES[(idx + dir + WATCHED_VALUES.length) % WATCHED_VALUES.length]!;
      return { watchedAtPct: next };
    }
    case "imageMode": {
      const idx = Math.max(0, IMAGE_MODES.indexOf(current.imageMode));
      const next = IMAGE_MODES[(idx + dir + IMAGE_MODES.length) % IMAGE_MODES.length]!;
      return { imageMode: next };
    }
    case "showBanner":
      return { showBanner: !current.showBanner };
  }
}

function formatRow(key: SettingsRowKey, settings: Settings): string {
  switch (key) {
    case "autoplayNext":
      return settings.autoplayNext ? "on" : "off";
    case "watchedAtPct":
      return `${settings.watchedAtPct}%`;
    case "imageMode":
      return settings.imageMode;
    case "showBanner":
      return settings.showBanner ? "on" : "off";
  }
}

export function SettingsScreen(props: {
  settings: SettingsRepo;
  shelves?: ShelfLayoutRepo;
  images?: ImageService;
  feedCache?: FeedCacheRepo;
  onChanged?: (s: Settings) => void;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [values, setValues] = useState<Settings>(() => props.settings.get());
  const [layout, setLayout] = useState<ShelfLayoutRow[]>(() => props.shelves?.getLayout() ?? []);
  const [cacheSize, setCacheSize] = useState(() => props.images?.cacheSizeBytes() ?? 0);
  const [cacheStatus, setCacheStatus] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);

  const shelfRows = layout.map((s) => ({ key: `shelf:${s.shelfId}`, label: SHELF_LABELS[s.shelfId] ?? s.shelfId }));
  const rows: { key: string; label: string }[] = [
    ...SETTINGS_ROWS.map((r) => ({ key: r.key as string, label: r.label })),
    ...shelfRows,
    ...(props.images ? [{ key: "__clearCache", label: "Clear image cache" }] : []),
    ...(props.feedCache ? [{ key: "__clearFeedCache", label: "Clear feed cache" }] : []),
  ];

  const formatAny = (key: string): string => {
    if (key === "__clearCache") return `${(cacheSize / 1_000_000).toFixed(1)} MB`;
    if (key === "__clearFeedCache") return "";
    if (key.startsWith("shelf:")) {
      const row = layout.find((s) => s.shelfId === key.slice("shelf:".length));
      return row?.enabled ? "on" : "off";
    }
    return formatRow(key as SettingsRowKey, values);
  };

  const apply = (dir: 1 | -1) => {
    const row = rows[selected];
    if (!row) return;
    if (row.key === "__clearCache") {
      props.images?.clearCache();
      setCacheSize(0);
      setCacheStatus("Image cache cleared");
      return;
    }
    if (row.key === "__clearFeedCache") {
      const n = props.feedCache?.clear() ?? 0;
      setCacheStatus(`Feed cache cleared (${n} entries)`);
      return;
    }
    if (row.key.startsWith("shelf:")) {
      const shelfId = row.key.slice("shelf:".length);
      const current = layout.find((s) => s.shelfId === shelfId);
      props.shelves?.setEnabled(shelfId, !(current?.enabled ?? true));
      setLayout(props.shelves?.getLayout() ?? layout);
    } else {
      const next = props.settings.set(cycleSetting(values, row.key as SettingsRowKey, dir));
      setValues(next);
      props.onChanged?.(next);
    }
  };

  useKeyboard((key) => {
    if (props.inputLocked) return;
    const name = key.shift && (key.name === "k" || key.name === "j") ? key.name.toUpperCase() : key.name;
    if ((name === "K" || name === "J") && props.shelves) {
      const row = rows[selected];
      if (row?.key.startsWith("shelf:")) {
        const shelfId = row.key.slice("shelf:".length);
        props.shelves.move(shelfId, name === "J" ? 1 : -1);
        const nextLayout = props.shelves.getLayout();
        setLayout(nextLayout);
        const shelfIdx = nextLayout.findIndex((s) => s.shelfId === shelfId);
        const firstShelfRow = rows.findIndex((r) => r.key.startsWith("shelf:"));
        if (shelfIdx >= 0 && firstShelfRow >= 0) setSelected(firstShelfRow + shelfIdx);
      }
      return;
    }
    if (name === "down" || name === "j") {
      setSelected((s) => (s + 1) % rows.length);
    } else if (name === "up" || name === "k") {
      setSelected((s) => (s + rows.length - 1) % rows.length);
    } else if (key.name === "right" || key.name === "l" || key.name === "enter" || key.name === "return" || key.name === "space") {
      apply(1);
    } else if (key.name === "left" || key.name === "h") {
      apply(-1);
    }
  });

  return (
    <box flexDirection="column" padding={1}>
      <text>Settings — ↑↓ choose · ←→/enter change · K/J reorder shelves (saved immediately)</text>
      {rows.map((row, i) => (
        <text key={row.key}>
          {i === selected ? "▶ " : "  "}
          {row.label}
          {"  "}
          {formatAny(row.key)}
        </text>
      ))}
      <text>Images: {values.imageMode} · Download dir: {values.downloadDir}</text>
      {cacheStatus ? <text>{cacheStatus}</text> : null}
    </box>
  );
}

/** Details + episode list: DB-first render, background refresh when stale. Poster + banner (b toggles). */
export function DetailsScreen(props: {
  service: DetailsService;
  titleId: number;
  onPlay?: (playableId: number) => void;
  downloads?: DownloadService;
  images?: ImageService;
  protocol?: ImageProtocolMode;
  showBanner?: boolean;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [view, setView] = useState<DetailsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(new Set());
  const [toast, setToast] = useState<string | null>(null);
  const [bannerOn, setBannerOn] = useState(props.showBanner ?? true);

  useEffect(() => {
    let cancelled = false;
    setBannerOn(props.showBanner ?? true);
    void (async () => {
      try {
        const first = await props.service.getDetails(props.titleId);
        if (cancelled) return;
        setView(first);
        setCursor(0);
        setSelectedIds(new Set());
        if (first.stale) {
          await props.service.refresh(props.titleId).catch(() => {});
          if (cancelled) return;
          setView(await props.service.getDetails(props.titleId));
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.service, props.titleId]);

  // Live download-status icons: refresh the view when the queue changes
  // (enqueue/progress/completion) so ○ ↓ ⇣ ✓ never go stale on screen.
  const downloadsService = props.downloads;
  useEffect(() => {
    if (!downloadsService) return;
    let cancelled = false;
    return downloadsService.subscribe(() => {
      if (cancelled) return;
      void props.service
        .getDetails(props.titleId)
        .then((v) => {
          if (!cancelled) setView(v);
        })
        .catch(() => {});
    });
  }, [downloadsService, props.service, props.titleId]);

  const count = view?.playables.length ?? 0;
  const { width, height } = useTerminalDimensions();
  const visibleRows = Math.max(3, height - 8);
  useKeyboard((key) => {
    if (props.inputLocked) return;
    const name = key.shift && (key.name === "g" || key.name === "d") ? key.name.toUpperCase() : key.name;
    if (name === "up" || name === "k") setCursor((c) => Math.max(0, c - 1));
    else if (name === "down" || name === "j") setCursor((c) => Math.min(Math.max(0, count - 1), c + 1));
    else if (name === "g") setCursor(0);
    else if (name === "G") setCursor(Math.max(0, count - 1));
    else if (key.name === "space") {
      const ep = view?.playables[cursor];
      if (ep) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(ep.id)) next.delete(ep.id);
          else next.add(ep.id);
          return next;
        });
      }
    }
    else if (key.name === "enter" || key.name === "return") {
      const ep = view?.playables[cursor];
      if (ep) props.onPlay?.(ep.id);
    }
    else if (name === "d") {
      const ep = view?.playables[cursor];
      if (ep && props.downloads) {
        void props.downloads
          .enqueue(props.titleId, ep.id)
          .then(() => setToast(`Queued EP${ep.label}`))
          .catch(() => setToast("Failed to queue download"));
      } else {
        setToast("Downloads unavailable");
      }
    }
    else if (name === "D") {
      const ids = selectedIds.size > 0 ? [...selectedIds] : view?.playables[cursor] ? [view.playables[cursor]!.id] : [];
      if (ids.length > 0 && props.downloads) {
        void props.downloads
          .enqueueMany(props.titleId, ids)
          .then((queued) => setToast(`Queued ${queued.length} episode(s)`))
          .catch(() => setToast("Failed to queue downloads"));
      }
    }
    else if (key.name === "b") setBannerOn((v) => !v);
    else if (key.name === "r") {
      setToast("Refreshing…");
      void (async () => {
        await props.service.refresh(props.titleId).catch(() => {});
        try {
          setView(await props.service.getDetails(props.titleId));
        } catch {
          // keep current view; error surfaces via lastError below
        }
        const err = props.service.lastError();
        setToast(err ? `Refresh failed: ${err.message}` : "Refreshed.");
      })();
    }
  });

  if (error && !view) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Couldn't load this title: {error}</text>
      </box>
    );
  }
  if (!view) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Loading…</text>
      </box>
    );
  }

  const { title, playables } = view;
  const refreshError = props.service.lastError();
  const hasPoster = Boolean(props.images && title.poster);
  // Banner collapses on short terminals (spec §6: under ~30 rows) so episodes never clip.
  const bannerShown = bannerOn && hasPoster && height >= 30;
  const effectiveVisible = Math.max(1, visibleRows - (hasPoster ? 13 : 0) - (bannerShown ? 7 : 0));
  const { slice, start } = windowedSlice(playables, cursor, effectiveVisible);
  return (
    <box flexDirection="column" padding={1}>
      {bannerShown ? (
        <Poster service={props.images!} url={title.poster} width={Math.max(10, width - 4)} height={6} protocol={props.protocol ?? null} label={title.kind} />
      ) : null}
      <box flexDirection="row">
        {hasPoster ? (
          <Poster service={props.images!} url={title.poster} width={18} height={12} protocol={props.protocol ?? null} label={title.kind} />
        ) : null}
        <box flexDirection="column" paddingLeft={hasPoster ? 2 : 0}>
          <text>{title.name}</text>
          <text>
            {title.kind} · {playables.length} episodes
            {title.genres.length > 0 ? ` · ${title.genres.join(", ")}` : ""}
          </text>
          {title.synopsis ? <text>{truncate(title.synopsis, 70)}</text> : null}
        </box>
      </box>
      {refreshError ? <text>Couldn't refresh: {refreshError.message} — showing cached episodes.</text> : null}
      {playables.length === 0 ? (
        <text>No episodes found yet.</text>
      ) : (
        <>
          {start > 0 ? <text>▲ {start} more above</text> : null}
          {slice.map((ep, idx) => {
            const i = start + idx;
            const dlStatus = view.downloadStatusByPlayableId[ep.id];
            const icon =
              dlStatus === "done" ? "⇣"
              : dlStatus === "queued" || dlStatus === "downloading" || dlStatus === "paused" ? "↓"
              : view.watchedIds.includes(ep.id) ? "✓"
              : "○";
            return (
              <text key={ep.id}>
                {i === cursor ? "▶ " : "  "}
                {selectedIds.has(ep.id) ? "▣ " : "▯ "}
                {ep.label} {icon}
              </text>
            );
          })}
          {start + slice.length < playables.length ? (
            <text>▼ {playables.length - (start + slice.length)} more below</text>
          ) : null}
        </>
      )}
      {toast ? <text>{toast}</text> : null}
    </box>
  );
}
