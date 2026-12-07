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
import { expandHome, validateDownloadDir, type DownloadDirValidation } from "../services/downloadDir";
import type { DirectoryPicker } from "../services/picker";
import type { HomeLoad, HomeService, Shelf, ShelfCard } from "../services/home";
import type { ImageProtocolMode, ImageService } from "../services/images";
import { Poster } from "./poster";
import { useExtraChromeRows } from "./chrome";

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

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Animated braille spinner (80ms/frame) for in-flight loads. */
function Spinner() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setI((v) => (v + 1) % SPINNER_FRAMES.length), 80);
    return () => clearInterval(iv);
  }, []);
  return <text fg="#8b98a9">{SPINNER_FRAMES[i]}</text>;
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

/**
 * Home (spec §3.1, 2026-12-07 list+preview redesign): grouped title list on the
 * left (3-row blocks: thumb + title/meta/progress), poster preview pane on the
 * right following focus. Single linear focus (↑↓ move, ←→ section jumps);
 * the list windows around the cursor so long lists never clip (Phase 2 bug).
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
  const [toast, setToast] = useState<string | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  const [seeded, setSeeded] = useState(false);
  const [prevLoad, setPrevLoad] = useState<HomeLoad | null>(null);
  const focusedTitleRef = useRef<number | null>(null);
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
  const items = shelves.flatMap((shelf) => shelf.cards.map((card) => ({ shelf, card })));

  // Focus lifecycle: seed once from the hero pick (CW → NE → any); on later loads
  // follow the previously focused title to its new index — never teleport to hero.
  if (load && load !== prevLoad) {
    setPrevLoad(load);
    if (!seeded) {
      setSeeded(true);
      if (items.length > 0) {
        let idx = 0;
        const hero = load.hero;
        if (hero) {
          const cwIdx = items.findIndex((i) => i.card.titleId === hero.titleId && i.shelf.id === "continue-watching");
          const neIdx = items.findIndex((i) => i.card.titleId === hero.titleId && i.shelf.id === "new-episodes");
          const anyIdx = items.findIndex((i) => i.card.titleId === hero.titleId);
          idx = cwIdx >= 0 ? cwIdx : neIdx >= 0 ? neIdx : anyIdx >= 0 ? anyIdx : 0;
        }
        setFocusIdx(idx);
      }
    } else if (focusedTitleRef.current !== null) {
      const idx = items.findIndex((i) => i.card.titleId === focusedTitleRef.current);
      if (idx >= 0) setFocusIdx(idx);
    }
  }

  // Keep focus valid when the list shrinks (e.g. watchlist toggle reload).
  useEffect(() => {
    setFocusIdx((i) => (items.length === 0 ? 0 : Math.min(i, items.length - 1)));
  }, [items.length]);

  const focused = items[focusIdx] ?? null;
  const clampIdx = (n: number) => Math.max(0, Math.min(items.length - 1, n));

  useEffect(() => {
    focusedTitleRef.current = focused?.card.titleId ?? null;
  }, [focused]);

  useKeyboard((key) => {
    if (props.inputLocked) return;
    if (!props.service || items.length === 0) return;
    const name = key.shift && key.name === "g" ? "G" : key.name;
    const clamp = (n: number) => Math.max(0, Math.min(items.length - 1, n));
    const sectionJump = (fromIdx: number, dir: 1 | -1): number => {
      const cur = items[fromIdx];
      if (!cur) return fromIdx;
      const shelfIdx = shelves.findIndex((s) => s.id === cur.shelf.id);
      const target = shelves[shelfIdx + dir];
      if (!target) return fromIdx;
      const t = items.findIndex((i) => i.shelf.id === target.id);
      return t >= 0 ? t : fromIdx;
    };
    if (name === "up" || name === "k") setFocusIdx((i) => clamp(i - 1));
    else if (name === "down" || name === "j") setFocusIdx((i) => clamp(i + 1));
    else if (name === "left" || name === "h") setFocusIdx((i) => sectionJump(i, -1));
    else if (name === "right" || name === "l") setFocusIdx((i) => sectionJump(i, 1));
    else if (name === "g") setFocusIdx(0);
    else if (name === "G") setFocusIdx(items.length - 1);
    else if (name === "pageup") setFocusIdx((i) => clamp(i - 10));
    else if (name === "pagedown") setFocusIdx((i) => clamp(i + 10));
    else if (name === "enter" || name === "return") {
      if (focused) props.onPlayCard?.(focused.card);
    } else if (name === "i") {
      if (focused) props.onOpenDetails?.(focused.card.titleId);
    } else if (name === "a" && focused) {
      const nowWatched = props.service.toggleWatchlist(focused.card.titleId);
      setToast(nowWatched ? "Added to watchlist" : "Removed from watchlist");
      void runLoad();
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
        <box flexDirection="row" gap={1}>
          <Spinner />
          <text>Loading home…</text>
        </box>
      </box>
    );
  }
  if (items.length === 0) {
    return (
      <box flexDirection="column" padding={1}>
        <text>Nothing here yet. Press / and search for something to watch.</text>
        {toast ? <text>{toast}</text> : null}
      </box>
    );
  }

  const showPreview = width >= 90 && focused !== null;
  const listW = width - 4 - (showPreview ? 44 : 0);

  type Row =
    | { kind: "header"; shelf: Shelf; h: number }
    | { kind: "item"; shelf: Shelf; card: ShelfCard; itemIdx: number; h: number };
  const rows: Row[] = [];
  let itemCounter = 0;
  shelves.forEach((shelf, shelfIdx) => {
    // Header block: [blank before (except first shelf)] + title + blank after.
    rows.push({ kind: "header", shelf, h: shelfIdx === 0 ? 2 : 3 });
    for (const card of shelf.cards) rows.push({ kind: "item", shelf, card, itemIdx: itemCounter++, h: 4 });
  });

  // Window rows around the focused row fitting the content height (App chrome = 7 rows:
  // two-row header with top padding + border, footer rule + hints).
  const extraChrome = useExtraChromeRows();
  const innerH = Math.max(1, height - 7 - extraChrome - (toast ? 1 : 0));
  const focusRowIdx = Math.max(
    0,
    rows.findIndex((r) => r.kind === "item" && r.itemIdx === focusIdx),
  );
  let lo = focusRowIdx;
  let hi = focusRowIdx + 1;
  let used = rows[focusRowIdx]?.h ?? 0;
  let grew = true;
  while (grew) {
    grew = false;
    // Expand upward first: context above the focus (earlier sections, esp. Continue
    // Watching on initial hero focus) wins the budget over content below.
    if (lo > 0 && used + rows[lo - 1]!.h <= innerH) {
      used += rows[lo - 1]!.h;
      lo--;
      grew = true;
    }
    if (hi < rows.length && used + rows[hi]!.h <= innerH) {
      used += rows[hi]!.h;
      hi++;
      grew = true;
    }
  }
  // If the window starts at a section's first item, always include its header
  // (dropping rows from the bottom if needed) — orphan items without their
  // section header are disorienting, especially right below the hero/top.
  if (lo > 0 && rows[lo]?.kind === "item" && rows[lo - 1]?.kind === "header") {
    lo--;
    used += rows[lo]!.h;
    while (used > innerH && hi - 1 > focusRowIdx) {
      hi--;
      used -= rows[hi]!.h;
    }
  }
  const visibleRows = rows.slice(lo, hi);

  const focusedCard = focused?.card ?? null;
  const previewFilled =
    focusedCard && focusedCard.progressPct !== null
      ? Math.max(0, Math.min(24, Math.round((24 * focusedCard.progressPct) / 100)))
      : 0;
  // Pane vertical budget against innerH (poster → title (≤2) → meta (≤4) →
  // NEW → synopsis (remainder) → progress → actions). The pane must never
  // exceed innerH or its last lines paint into the mini-player row below:
  // poster shrinks first, then synopsis lines; pane hidden if fixed rows
  // alone don't fit.
  const previewTitleLines = focusedCard ? wrapLines(focusedCard.titleName, 38, 2) : [];
  const previewMetaLines = focusedCard
    ? wrapLines(
        [
          focusedCard.badge ?? "",
          focusedCard.year ? String(focusedCard.year) : "",
          focusedCard.kind,
          focusedCard.genres.join(", "),
        ]
          .filter(Boolean)
          .join(" · "),
        38,
        4,
      )
    : [];
  const previewNonPosterRows =
    1 + // gap after poster
    previewTitleLines.length +
    previewMetaLines.length +
    (focusedCard?.hasNewer ? 1 : 0) +
    (focusedCard?.progressPct !== null && focusedCard ? 3 : 0) + // gap + bar + label
    2; // gap + actions hint
  const previewHasSynopsis = !!focusedCard?.synopsis?.trim();
  const previewPosterH = Math.max(
    1,
    Math.min(18, innerH - previewNonPosterRows - (previewHasSynopsis ? 4 : 0)),
  );
  const previewPosterW = Math.round((previewPosterH * 4) / 3);
  const previewSynLines = previewHasSynopsis
    ? Math.max(0, Math.min(3, innerH - previewNonPosterRows - previewPosterH - 1))
    : 0;
  const previewFits =
    previewPosterH + previewNonPosterRows + previewSynLines + (previewSynLines > 0 ? 1 : 0) <= innerH;

  return (
    <box flexDirection="row" paddingLeft={2} paddingRight={2}>
      <box
        flexDirection="column"
        flexGrow={1}
        onMouseScroll={(e) => {
          if (props.inputLocked || !e.scroll) return;
          // One item per wheel notch — real terminals aggregate trackpad deltas >1.
          const dir = e.scroll.direction === "down" ? 1 : e.scroll.direction === "up" ? -1 : 0;
          if (dir !== 0) setFocusIdx((i) => clampIdx(i + dir));
        }}
      >
        {visibleRows.map((row, i) => {
          if (row.kind === "header") {
            return (
              <box key={`h:${row.shelf.id}`} flexDirection="column">
                {i > 0 ? <box height={1} /> : null}
                <text fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
                  {row.shelf.title}
                </text>
                <box height={1} />
              </box>
            );
          }
          const { card, itemIdx } = row;
          const isFocused = itemIdx === focusIdx;
          const textW = Math.max(8, listW - 6);
          const barW = Math.min(24, textW);
          const filled =
            card.progressPct !== null
              ? Math.max(0, Math.min(barW, Math.round((barW * card.progressPct) / 100)))
              : 0;
          return (
            <box
              key={`${card.titleId}-${card.playableId ?? "next"}-${itemIdx}`}
              flexDirection="column"
              height={4}
              onMouseDown={(e) => {
                if (props.inputLocked || e.button !== 0) return;
                if (isFocused) props.onPlayCard?.(card);
                else setFocusIdx(itemIdx);
              }}
            >
            <box
              flexDirection="row"
              height={3}
              {...(isFocused ? { backgroundColor: "#1d3350" } : {})}
            >
              {props.images ? (
                <Poster
                  service={props.images}
                  url={card.poster}
                  width={4}
                  height={3}
                  protocol={props.protocol ?? null}
                  label={truncate(card.badge ?? card.kind, 4)}
                />
              ) : (
                <box width={4} height={3} backgroundColor="#22344d" justifyContent="center" alignItems="center">
                  <text fg="#9fc2e8">{truncate(card.badge ?? card.kind, 4)}</text>
                </box>
              )}
              <box flexDirection="column" flexGrow={1} paddingLeft={1} justifyContent="center">
                <text
                  fg={isFocused ? "#ffffff" : "#8b98a9"}
                  {...(isFocused ? { attributes: createTextAttributes({ bold: true }) } : {})}
                >
                  {isFocused ? "▶ " : ""}
                  {truncate(card.titleName, Math.max(8, textW - (isFocused ? 2 : 0)))}
                </text>
                <box flexDirection="row">
                  <text fg={isFocused ? "#cfe0f2" : "#7d8ca3"}>
                    {truncate(
                      `${card.badge ? `[${card.badge}] ` : ""}${card.progressPct !== null ? `${card.progressPct}%` : card.kind}`,
                      textW - (card.hasNewer ? 4 : 0),
                    )}
                  </text>
                  {card.hasNewer ? (
                    <text fg="#ffb454" attributes={createTextAttributes({ bold: true })}>
                      {" · NEW"}
                    </text>
                  ) : null}
                </box>
                {card.progressPct !== null ? (
                  <text fg="#3fb68b">
                    {"█".repeat(filled)}
                    {"░".repeat(Math.max(0, barW - filled))}
                  </text>
                ) : null}
              </box>
            </box>
            </box>
          );
        })}
        {toast ? <text>{toast}</text> : null}
      </box>
      {showPreview && focusedCard && previewFits ? (
        <box
          flexDirection="column"
          width={40}
          paddingLeft={2}
          onMouseDown={(e) => {
            if (!props.inputLocked && e.button === 0) props.onPlayCard?.(focusedCard);
          }}
        >
          {props.images ? (
            <Poster
              service={props.images}
              url={focusedCard.poster}
              width={previewPosterW}
              height={previewPosterH}
              protocol={props.protocol ?? null}
              label={focusedCard.badge ?? focusedCard.kind}
            />
          ) : (
            <box width={previewPosterW} height={previewPosterH} backgroundColor="#22344d" justifyContent="center" alignItems="center">
              <text fg="#9fc2e8">{focusedCard.badge ?? focusedCard.kind}</text>
            </box>
          )}
          <box height={1} />
          {previewTitleLines.map((line, i) => (
            <text key={i} fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
              {line}
            </text>
          ))}
          {previewMetaLines.map((line, i) => (
            <text key={i} fg="#9fb2c8">
              {line}
            </text>
          ))}
          {focusedCard.hasNewer ? (
            <text fg="#ffb454" attributes={createTextAttributes({ bold: true })}>
              ● NEW EPISODE AVAILABLE
            </text>
          ) : null}
          {previewSynLines > 0 && focusedCard.synopsis?.trim() ? <box height={1} /> : null}
          {previewSynLines > 0 && focusedCard.synopsis?.trim()
            ? wrapLines(focusedCard.synopsis.trim(), 38, previewSynLines).map((line, i) => (
                <text key={i} fg="#7d8ca3">
                  {line}
                </text>
              ))
            : null}
          {focusedCard.progressPct !== null ? (
            <>
              <box height={1} />
              <text fg="#3fb68b">
                {"█".repeat(previewFilled)}
                {"░".repeat(Math.max(0, 24 - previewFilled))}
              </text>
              <text fg="#9fb2c8">
                {focusedCard.progressPct}%{focusedCard.progressLabel ? ` · ${focusedCard.progressLabel}` : ""}
              </text>
            </>
          ) : null}
          <box height={1} />
          <text fg="#5b6a7a">enter play · i info · a watchlist</text>
        </box>
      ) : null}
    </box>
  );
}

export function SearchScreen(props: {
  service: SearchService;
  focused: boolean;
  /** Clicking the input box re-focuses it (after Esc/drawer blur). */
  onFocusInput?: () => void;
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
  const [searching, setSearching] = useState(false);
  const generation = useRef(0);
  const { width, height } = useTerminalDimensions();

  const clampSel = (n: number) => Math.max(0, Math.min(Math.max(0, results.length - 1), n));

  useKeyboard((key) => {
    if (props.inputLocked) return;
    const searchName = key.shift && key.name === "g" ? "G" : key.name;
    if (key.name === "up") setSelected((s) => clampSel(s - 1));
    else if (key.name === "down") setSelected((s) => clampSel(s + 1));
    else if (key.name === "pageup") setSelected((s) => clampSel(s - 10));
    else if (key.name === "pagedown") setSelected((s) => clampSel(s + 10));
    else if (searchName === "g") setSelected(0);
    else if (searchName === "G") setSelected(Math.max(0, results.length - 1));
    else if ((key.name === "enter" || key.name === "return") && !props.focused) {
      // Input unfocused (Esc/drawer blur): Enter still opens the selected row.
      const row = results[selected];
      if (row) props.onOpen(row.id);
    }
    else if (key.name === "p" && key.ctrl) {
      const row = results[selected];
      if (row) props.onPlayNext?.(row.id);
    }
  });

  const runSearch = useMemo(
    () =>
      debounce((value: string) => {
        const gen = ++generation.current;
        setSearching(true);
        void props.service
          .search(value)
          .then((rows) => {
            if (generation.current !== gen) return; // stale response
            setSearching(false);
            setResults(rows);
            setSelected(0);
            const errors = props.service.lastErrors();
            setWarning(errors.length > 0 ? `Some providers failed: ${errors.map((e) => e.providerId).join(", ")}` : null);
          })
          .catch((cause: unknown) => {
            if (generation.current !== gen) return;
            setSearching(false);
            setWarning(`Search failed: ${cause instanceof Error ? cause.message : String(cause)}`);
          });
      }, 300),
    [props.service],
  );

  const preview = results[selected] ?? null;
  const showPreview = width >= 90 && preview !== null;
  const listW = width - 4 - (showPreview ? 42 : 0);
  const textW = Math.max(8, listW - 6);
  // Content height: App chrome (7) + bordered input block (3) + spacer (1) + warning row when shown.
  const extraChrome = useExtraChromeRows();
  const listH = Math.max(4, height - 11 - extraChrome - (warning ? 1 : 0));
  const visibleCount = Math.max(1, Math.floor(listH / 4));
  const { slice: resultSlice, start: resultStart } = windowedSlice(results, selected, visibleCount);

  const previewTitleLines = preview ? wrapLines(preview.name, 38, 2) : [];
  const previewMetaText = preview
    ? [preview.year ? String(preview.year) : "", preview.kind, preview.genres.join(", ")]
        .filter(Boolean)
        .join(" · ")
    : "";
  const previewMetaLines = wrapLines(previewMetaText, 38, 3);
  // Same budget discipline as Home: pane rows must fit listH or it paints
  // into the mini-player row below (poster shrinks first, then synopsis).
  const previewNonPosterRows = 1 + previewTitleLines.length + previewMetaLines.length + 2;
  const previewHasSynopsis = !!preview?.synopsis?.trim();
  const previewPosterH = Math.max(
    1,
    Math.min(18, listH - previewNonPosterRows - (previewHasSynopsis ? 4 : 0)),
  );
  const previewPosterW = Math.round((previewPosterH * 4) / 3);
  const previewSynLines = previewHasSynopsis
    ? Math.max(0, Math.min(3, listH - previewNonPosterRows - previewPosterH - 1))
    : 0;
  const previewFits =
    previewPosterH + previewNonPosterRows + previewSynLines + (previewSynLines > 0 ? 1 : 0) <= listH;

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2}>
      <box
        flexDirection="row"
        border
        borderStyle="single"
        borderColor={props.focused ? "#4f8ff7" : "#2a3648"}
        paddingLeft={1}
        paddingRight={1}
        onMouseDown={(e) => {
          if (e.button === 0) props.onFocusInput?.();
        }}
      >
        <text>Search: </text>
        <input
          focused={props.focused}
          placeholder="type a title…"
          value={query}
          style={{ flexGrow: 1 }}
          onInput={(value: string) => {
            setQuery(value);
            setSearching(true);
            runSearch(value);
          }}
          onSubmit={() => {
            const row = results[selected];
            if (row) props.onOpen(row.id);
          }}
        />
        {searching ? (
          <>
            <Spinner />
            <text fg="#8b98a9"> searching…</text>
          </>
        ) : null}
      </box>
      {warning ? <text>{warning}</text> : null}
      <box height={1} />
      {query.trim() === "" ? (
        <text>Start typing — results appear as you type. Enter opens a detail page.</text>
      ) : results.length === 0 ? (
        searching ? null : <text>No results.</text>
      ) : (
        <box flexDirection="row">
          <box
            flexDirection="column"
            flexGrow={1}
            onMouseScroll={(e) => {
              if (props.inputLocked || !e.scroll) return;
              const dir = e.scroll.direction === "down" ? 1 : e.scroll.direction === "up" ? -1 : 0;
              if (dir !== 0) setSelected((s) => clampSel(s + dir));
            }}
          >
            {resultSlice.map((row, idx) => {
              const i = resultStart + idx;
              const isFocused = i === selected;
              return (
                <box
                  key={row.id}
                  flexDirection="column"
                  height={4}
                  onMouseDown={(e) => {
                    if (props.inputLocked || e.button !== 0) return;
                    if (isFocused) props.onOpen(row.id);
                    else setSelected(i);
                  }}
                >
                  <box
                    flexDirection="row"
                    height={3}
                    {...(isFocused ? { backgroundColor: "#1d3350" } : {})}
                  >
                    {props.images ? (
                      <Poster
                        service={props.images}
                        url={row.poster}
                        width={4}
                        height={3}
                        protocol={props.protocol ?? null}
                        label={truncate(row.kind, 4)}
                      />
                    ) : (
                      <box width={4} height={3} backgroundColor="#22344d" justifyContent="center" alignItems="center">
                        <text fg="#9fc2e8">{truncate(row.kind, 4)}</text>
                      </box>
                    )}
                    <box flexDirection="column" flexGrow={1} paddingLeft={1} justifyContent="center">
                      <text
                        fg={isFocused ? "#ffffff" : "#8b98a9"}
                        {...(isFocused ? { attributes: createTextAttributes({ bold: true }) } : {})}
                      >
                        {isFocused ? "▶ " : ""}
                        {truncate(row.name, Math.max(8, textW - (isFocused ? 2 : 0)))}
                      </text>
                      <text fg={isFocused ? "#cfe0f2" : "#7d8ca3"}>
                        {truncate(
                          [row.year ? String(row.year) : "", row.kind, row.genres.join(", ")]
                            .filter(Boolean)
                            .join(" · "),
                          textW,
                        )}
                      </text>
                    </box>
                  </box>
                </box>
              );
            })}
          </box>
          {showPreview && preview && previewFits ? (
            <box
              flexDirection="column"
              width={40}
              paddingLeft={2}
              onMouseDown={(e) => {
                if (!props.inputLocked && e.button === 0) props.onOpen(preview.id);
              }}
            >
              {props.images ? (
                <Poster
                  service={props.images}
                  url={preview.poster}
                  width={previewPosterW}
                  height={previewPosterH}
                  protocol={props.protocol ?? null}
                  label={preview.kind}
                />
              ) : (
                <box width={previewPosterW} height={previewPosterH} backgroundColor="#22344d" justifyContent="center" alignItems="center">
                  <text fg="#9fc2e8">{preview.kind}</text>
                </box>
              )}
              <box height={1} />
              {previewTitleLines.map((line, i) => (
                <text key={i} fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
                  {line}
                </text>
              ))}
              {previewMetaLines.map((line, i) => (
                <text key={i} fg="#9fb2c8">
                  {line}
                </text>
              ))}
              {previewSynLines > 0 && preview.synopsis?.trim() ? <box height={1} /> : null}
              {previewSynLines > 0 && preview.synopsis?.trim()
                ? wrapLines(preview.synopsis.trim(), 38, previewSynLines).map((line, i) => (
                    <text key={i} fg="#7d8ca3">
                      {line}
                    </text>
                  ))
                : null}
              <box height={1} />
              <text fg="#5b6a7a">enter open · ctrl+p play next</text>
            </box>
          ) : null}
        </box>
      )}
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
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const { width, height } = useTerminalDimensions();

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
    if (confirmId !== null) {
      if (key.name === "escape") {
        setConfirmId(null);
      } else if (key.name === "enter" || key.name === "return") {
        const target = rows.find((r) => r.id === confirmId);
        setConfirmId(null);
        if (target) {
          void (async () => {
            try {
              const outcome = await props.service.removeDownload(target.id);
              if (outcome.kind === "trashed") setStatus(`Moved ${target.titleName} EP${target.epLabel} to Trash`);
              else if (outcome.kind === "removed") setStatus(`Removed ${target.titleName} EP${target.epLabel} from queue`);
            } catch (cause) {
              setStatus(`Could not move file to Trash: ${cause instanceof Error ? cause.message : String(cause)}`);
            }
          })();
        }
      }
      return;
    }
    const name = key.shift && (key.name === "k" || key.name === "j" || key.name === "g") ? key.name.toUpperCase() : key.name;
    if (name === "up" || name === "k") {
      setCursor((c) => Math.max(0, c - 1));
      setStatus(null);
    } else if (name === "down" || name === "j") {
      setCursor((c) => Math.min(Math.max(0, flat.length - 1), c + 1));
      setStatus(null);
    } else if (name === "g") {
      setCursor(0);
    } else if (name === "G") {
      setCursor(Math.max(0, flat.length - 1));
    } else if (key.name === "pagedown") {
      setCursor((c) => Math.min(Math.max(0, flat.length - 1), c + 10));
    } else if (key.name === "pageup") {
      setCursor((c) => Math.max(0, c - 10));
    } else if (key.name === "delete" && focused) {
      setConfirmId(focused.id);
    } else if (key.name === "space" && focused) {
      if (focused.status === "downloading") props.service.pause(focused.id);
      else if (focused.status === "paused" || focused.status === "queued") void props.service.resume(focused.id);
    } else if (name === "x" && focused) void props.service.cancel(focused.id);
    else if (name === "r" && focused) void props.service.retry(focused.id);
    else if (name === "K" && focused) props.service.move(focused.id, -1);
    else if (name === "J" && focused) props.service.move(focused.id, 1);
    else if (name === "c") props.service.clearDone();
    else if ((name === "enter" || name === "return") && focused?.status === "done") {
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

  // Windowing is over visual lines (headers/spacers/rows) further below.

  const statusText = (row: DownloadListRow): string => {
    const lv = live.get(row.id);
    switch (row.status) {
      case "downloading":
        return lv ? `⇣${lv.pct ?? 0}% · ${fmtBytes(lv.bytesDone)}/${fmtBytes(lv.bytesTotal)}` : "downloading…";
      case "paused": {
        const pct = lv?.pct ?? (row.bytesTotal > 0 ? Math.round((row.bytesDone / row.bytesTotal) * 100) : null);
        return pct !== null ? `⏸ paused ${pct}%` : "⏸ paused";
      }
      case "queued":
        return "queued";
      case "done":
        return "✓ done · enter play";
      case "failed": {
        const suffix = " · r retry";
        const first = row.error?.split("\n")[0] ?? "failed";
        const maxStatus = Math.max(12, width - 13);
        const errBudget = Math.max(4, maxStatus - 2 - suffix.length);
        return `✗ ${truncate(first, errBudget)}${suffix}`;
      }
      default:
        return "✗ cancelled · r retry";
    }
  };

  const rowLine = (row: DownloadListRow) => {
    const i = flatIndexById.get(row.id) ?? -1;
    const isFocused = i === effCursor;
    const status = statusText(row);
    const label = `${row.titleName} EP${row.epLabel}`;
    const budget = Math.max(8, width - 2 - 2 - status.length - 1);
    const statusColor =
      row.status === "done"
        ? "#3fb68b"
        : row.status === "failed" || row.status === "cancelled"
          ? "#d9534f"
          : row.status === "paused"
            ? "#d9a13b"
            : "#9fc2e8";
    return (
      <box key={row.id} flexDirection="row" width={width - 2} {...(isFocused ? { backgroundColor: "#1d3350" } : {})}>
        <text fg={isFocused ? "#ffffff" : "#4f8ff7"}>{isFocused ? "▶ " : "  "}</text>
        <text wrapMode="none" fg={isFocused ? "#ffffff" : "#d6deeb"}>
          {truncate(label, budget)}
        </text>
        <box flexGrow={1} />
        <text wrapMode="none" fg={isFocused ? "#ffffff" : statusColor}>
          {status}
        </text>
      </box>
    );
  };

  const sections: { label: string; rows: DownloadListRow[] }[] = [
    { label: "Downloading", rows: downloading },
    { label: `Waiting (${waiting.length})`, rows: waiting },
    { label: `Completed (${completed.length})`, rows: completed },
  ];
  type QLine =
    | { kind: "spacer" }
    | { kind: "header"; label: string }
    | { kind: "row"; row: DownloadListRow };
  const lines: QLine[] = [];
  let renderedSections = 0;
  for (const s of sections) {
    if (s.rows.length === 0) continue;
    if (renderedSections++ > 0) lines.push({ kind: "spacer" });
    lines.push({ kind: "header", label: s.label });
    lines.push({ kind: "spacer" });
    s.rows.forEach((row) => {
      lines.push({ kind: "row", row });
    });
  }
  const focusLine = Math.max(
    0,
    lines.findIndex((l) => l.kind === "row" && flatIndexById.get(l.row.id) === effCursor),
  );
  const extraChrome = useExtraChromeRows();
  const visibleLines = Math.max(1, height - 13 - extraChrome);
  const { slice: lineSlice, start: lineStart } = windowedSlice(lines, focusLine, visibleLines);
  const lineEnd = lineStart + lineSlice.length;
  const confirmRow = confirmId !== null ? rows.find((r) => r.id === confirmId) : undefined;
  const promptTitle = !confirmRow
    ? ""
    : confirmRow.status === "done"
      ? `Move ${confirmRow.titleName} EP${confirmRow.epLabel} to Trash?`
      : confirmRow.status === "paused" || confirmRow.status === "downloading"
        ? `Cancel and remove ${confirmRow.titleName} EP${confirmRow.epLabel} from the queue?`
        : `Remove ${confirmRow.titleName} EP${confirmRow.epLabel} from the queue?`;
  const confirmW = Math.min(76, Math.max(20, width - 6));
  const confirmLabel = !confirmRow
    ? ""
    : confirmRow.status === "done"
      ? "Move to Trash"
      : confirmRow.status === "paused" || confirmRow.status === "downloading"
        ? "Cancel & remove"
        : "Remove from queue";

  return (
    <box flexDirection="column" padding={1}>
      {lineStart > 0 ? <text fg="#5b6a7a">▲ {lineStart} above</text> : null}
      {lineSlice.map((line, li) =>
        line.kind === "spacer" ? (
          <box key={`qsp-${lineStart + li}`} height={1} />
        ) : line.kind === "header" ? (
          <text key={`qh-${line.label}`} fg="#5b6a7a">
            {"  "}
            {line.label}
          </text>
        ) : (
          rowLine(line.row)
        ),
      )}
      {lineEnd < lines.length ? <text fg="#5b6a7a">▼ {lines.length - lineEnd} below</text> : null}
      {status ? <text>{status}</text> : null}
      {confirmRow ? (
        <box
          position="absolute"
          top={4}
          left={Math.max(1, Math.floor((width - confirmW) / 2))}
          width={confirmW}
          flexDirection="column"
          padding={1}
          border
          borderStyle="single"
          borderColor="#e5484d"
          backgroundColor="#1d1216"
        >
          <box flexDirection="row">
            <text fg="#ff6b6b">⚠ </text>
            <text fg="#ffffff" attributes={createTextAttributes({ bold: true })}>{promptTitle}</text>
          </box>
          {confirmRow.status === "done" && confirmRow.path ? (
            <text wrapMode="none" fg="#d6deeb">
              {truncate(confirmRow.path, confirmW - 4)}
            </text>
          ) : null}
          <box height={1} />
          <box flexDirection="row">
            <text fg="#ff6b6b" attributes={createTextAttributes({ bold: true })}>[enter]</text>
            <text fg="#ffd7d7"> {confirmLabel}</text>
            <text>{"   "}</text>
            <text fg="#7ab3ff" attributes={createTextAttributes({ bold: true })}>[esc]</text>
            <text fg="#ffffff"> Cancel</text>
          </box>
        </box>
      ) : null}
    </box>
  );
}

const WATCHED_VALUES = [80, 85, 90, 95, 100];
const PREFETCH_VALUES = [50, 60, 70, 80, 85, 90, 95];

export type SettingsRowKey = "autoplayNext" | "watchedAtPct" | "prefetchAtPct" | "imageMode" | "cacheLimitMb";
// Note: "showBanner" retired — Details no longer has a banner strip; the
// persisted Settings.showBanner field stays tolerated by sanitizeSettings.
export const SETTINGS_ROWS: { key: SettingsRowKey; label: string }[] = [
  { key: "autoplayNext", label: "Autoplay next" },
  { key: "watchedAtPct", label: "Mark watched at" },
  { key: "prefetchAtPct", label: "Prefetch next at" },
  { key: "imageMode", label: "Image mode" },
  { key: "cacheLimitMb", label: "Cache limit" },
];

export const CACHE_LIMIT_PRESETS_MB = [100, 250, 500, 1000, 2000];

/** Nearest-preset snap (ties to the lower preset), then one step with wrap. */
export function cycleCacheLimitMb(current: number, dir: 1 | -1): number {
  let idx = 0;
  let best = Infinity;
  CACHE_LIMIT_PRESETS_MB.forEach((preset, i) => {
    const distance = Math.abs(preset - current);
    if (distance < best) {
      best = distance;
      idx = i;
    }
  });
  return CACHE_LIMIT_PRESETS_MB[(idx + dir + CACHE_LIMIT_PRESETS_MB.length) % CACHE_LIMIT_PRESETS_MB.length]!;
}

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
    case "prefetchAtPct": {
      const idx = Math.max(0, PREFETCH_VALUES.indexOf(current.prefetchAtPct));
      const next = PREFETCH_VALUES[(idx + dir + PREFETCH_VALUES.length) % PREFETCH_VALUES.length]!;
      return { prefetchAtPct: next };
    }
    case "imageMode": {
      const idx = Math.max(0, IMAGE_MODES.indexOf(current.imageMode));
      const next = IMAGE_MODES[(idx + dir + IMAGE_MODES.length) % IMAGE_MODES.length]!;
      return { imageMode: next };
    }
    case "cacheLimitMb":
      return { cacheLimitMb: cycleCacheLimitMb(current.cacheLimitMb, dir) };
  }
}

function formatRow(key: SettingsRowKey, settings: Settings): string {
  switch (key) {
    case "autoplayNext":
      return settings.autoplayNext ? "on" : "off";
    case "watchedAtPct":
      return `${settings.watchedAtPct}%`;
    case "prefetchAtPct":
      return `${settings.prefetchAtPct}%`;
    case "imageMode":
      return settings.imageMode;
    case "cacheLimitMb":
      return `${settings.cacheLimitMb} MB`;
  }
}

export function SettingsScreen(props: {
  settings: SettingsRepo;
  shelves?: ShelfLayoutRepo;
  images?: ImageService;
  feedCache?: FeedCacheRepo;
  onChanged?: (s: Settings) => void;
  /** Native folder picker (macOS wiring in App); absent = text editor only. */
  pickDirectory?: DirectoryPicker | undefined;
  /** Fired synchronously when the path editor / native picker opens or closes; App swallows global keys meanwhile. */
  onEditorLockChange?: (locked: boolean) => void;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [values, setValues] = useState<Settings>(() => props.settings.get());
  const [layout, setLayout] = useState<ShelfLayoutRow[]>(() => props.shelves?.getLayout() ?? []);
  const [cacheSize, setCacheSize] = useState(() => props.images?.cacheSizeBytes() ?? 0);
  const [cacheStatus, setCacheStatus] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [editing, setEditingState] = useState<{ draft: string; cursor: number; error: string | null } | null>(null);
  const editingRef = useRef<typeof editing>(null);
  // Synchronous mirror so batched key events (and enter-validation) always see
  // the latest draft, even before React re-renders.
  const setEditing = (next: typeof editing | ((c: typeof editing) => typeof editing)) => {
    const value =
      typeof next === "function" ? (next as (c: typeof editing) => typeof editing)(editingRef.current) : next;
    editingRef.current = value;
    setEditingState(value);
  };
  const [pickerOpen, setPickerOpenState] = useState(false);
  const pickerOpenRef = useRef(false);
  const setPickerOpen = (v: boolean) => {
    pickerOpenRef.current = v;
    setPickerOpenState(v);
  };
  useEffect(() => () => props.onEditorLockChange?.(false), []);
  const { width, height } = useTerminalDimensions();
  const contentW = Math.min(Math.max(20, width - 2), 76);

  const shelfRows = layout.map((s) => ({ key: `shelf:${s.shelfId}`, label: SHELF_LABELS[s.shelfId] ?? s.shelfId }));
  const cycleRow = (key: SettingsRowKey) => ({
    key: key as string,
    label: SETTINGS_ROWS.find((r) => r.key === key)?.label ?? key,
  });
  const sections: { title: string; rows: { key: string; label: string }[] }[] = [
    { title: "PLAYBACK", rows: [cycleRow("autoplayNext"), cycleRow("watchedAtPct"), cycleRow("prefetchAtPct")] },
    {
      title: "IMAGES",
      rows: [cycleRow("imageMode"), ...(props.images ? [{ key: "__clearCache", label: "Clear image cache" }] : [])],
    },
    {
      title: "DOWNLOADS",
      rows: [{ key: "__downloadDir", label: "Download directory" }, cycleRow("cacheLimitMb")],
    },
    { title: "HOME SHELVES", rows: shelfRows },
    { title: "MAINTENANCE", rows: props.feedCache ? [{ key: "__clearFeedCache", label: "Clear feed cache" }] : [] },
  ].filter((s) => s.rows.length > 0);
  const rows: { key: string; label: string }[] = sections.flatMap((s) => s.rows);

  const formatAny = (key: string): string => {
    if (key === "__clearCache") return `${(cacheSize / 1_000_000).toFixed(1)} MB`;
    if (key === "__clearFeedCache") return "";
    if (key === "__downloadDir") {
      // Left-truncate long paths so the row never wraps (full path in the editor).
      const budget = Math.max(8, contentW - 2 - "Download directory".length - 1);
      const text = values.downloadDir;
      return text.length <= budget ? text : `…${text.slice(-(budget - 1))}`;
    }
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
    if (row.key === "__downloadDir") return; // path editor arrives in Task 4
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

  const openEditor = () => {
    setEditing({ draft: values.downloadDir, cursor: values.downloadDir.length, error: null });
    props.onEditorLockChange?.(true);
  };
  const persistDir = (path: string) => {
    const next = props.settings.set({ downloadDir: path });
    setValues(next);
    props.onChanged?.(next);
    setCacheStatus(`Download directory: ${path}`);
  };
  const trySaveDir = (candidate: string): DownloadDirValidation => {
    const result = validateDownloadDir(candidate);
    if (result.ok) persistDir(result.path);
    return result;
  };
  const openHybrid = async () => {
    if (!props.pickDirectory) {
      openEditor();
      return;
    }
    props.onEditorLockChange?.(true);
    setPickerOpen(true);
    try {
      const picked = await props.pickDirectory(expandHome(values.downloadDir));
      if (picked === null) return; // user cancelled the panel: nothing changes
      const result = trySaveDir(picked);
      if (!result.ok) setCacheStatus(result.error);
    } catch {
      openEditor(); // picker unavailable -> text overlay fallback (re-locks)
    } finally {
      setPickerOpen(false);
      if (!editingRef.current) props.onEditorLockChange?.(false);
    }
  };

  useKeyboard((key) => {
    if (props.inputLocked) return;
    if (pickerOpenRef.current) return; // native dialog owns the keyboard/mouse right now
    if (editingRef.current) {
      const cur = editingRef.current;
      if (key.name === "escape") {
        setEditing(null);
        props.onEditorLockChange?.(false);
      } else if (key.name === "enter" || key.name === "return") {
        const result = validateDownloadDir(cur.draft);
        if (result.ok) {
          persistDir(result.path);
          setEditing(null);
          props.onEditorLockChange?.(false);
        } else {
          setEditing({ ...cur, error: result.error });
        }
      } else if (key.name === "backspace") {
        setEditing((c) =>
          c
            ? { draft: c.draft.slice(0, Math.max(0, c.cursor - 1)) + c.draft.slice(c.cursor), cursor: Math.max(0, c.cursor - 1), error: null }
            : c,
        );
      } else if (key.name === "delete") {
        setEditing((c) =>
          c ? { draft: c.draft.slice(0, c.cursor) + c.draft.slice(c.cursor + 1), cursor: c.cursor, error: null } : c,
        );
      } else if (key.name === "left") {
        setEditing((c) => (c ? { ...c, cursor: Math.max(0, c.cursor - 1) } : c));
      } else if (key.name === "right") {
        setEditing((c) => (c ? { ...c, cursor: Math.min(c.draft.length, c.cursor + 1) } : c));
      } else if (key.name === "home") {
        setEditing((c) => (c ? { ...c, cursor: 0 } : c));
      } else if (key.name === "end") {
        setEditing((c) => (c ? { ...c, cursor: c.draft.length } : c));
      } else if (key.sequence && key.sequence.length === 1 && !key.ctrl && !(key as { meta?: boolean }).meta) {
        const ch = key.sequence;
        setEditing((c) =>
          c ? { draft: c.draft.slice(0, c.cursor) + ch + c.draft.slice(c.cursor), cursor: c.cursor + 1, error: null } : c,
        );
      }
      return;
    }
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
      setSelected((s) => Math.min(rows.length - 1, s + 1));
    } else if (name === "up" || name === "k") {
      setSelected((s) => Math.max(0, s - 1));
    } else if (key.name === "e" && rows[selected]?.key === "__downloadDir") {
      openEditor();
    } else if (key.name === "right" || key.name === "l" || key.name === "enter" || key.name === "return" || key.name === "space") {
      if (rows[selected]?.key === "__downloadDir") {
        // Spec §3: ←→ are no-ops on this row; enter/space open the hybrid editor.
        if (key.name === "enter" || key.name === "return" || key.name === "space") void openHybrid();
      } else {
        apply(1);
      }
    } else if (key.name === "left" || key.name === "h") {
      apply(-1);
    }
  });

  // Visual lines = section headers + rows; windowed at small heights so every
  // row stays reachable (QueueScreen windowedSlice pattern).
  const lines: (
    | { kind: "spacer" }
    | { kind: "header"; title: string }
    | { kind: "row"; key: string; label: string; value: string; index: number }
  )[] = [];
  let flatIndex = 0;
  for (let si = 0; si < sections.length; si++) {
    const section = sections[si]!;
    if (si > 0) lines.push({ kind: "spacer" });
    lines.push({ kind: "header", title: section.title });
    lines.push({ kind: "spacer" });
    for (const row of section.rows) {
      lines.push({ kind: "row", key: row.key, label: row.label, value: formatAny(row.key), index: flatIndex++ });
    }
  }
  const focusLine = Math.max(0, lines.findIndex((l) => l.kind === "row" && l.index === selected));
  const extraChrome = useExtraChromeRows();
  const contentBudget = Math.max(5, height - 10 - extraChrome);
  const overflow = lines.length > contentBudget;
  const { slice: lineSlice, start: lineStart } = windowedSlice(lines, focusLine, overflow ? Math.max(5, height - 12 - extraChrome) : lines.length);
  const lineEnd = lineStart + lineSlice.length;
  const overlayW = Math.min(76, Math.max(20, width - 6));

  return (
    <box flexDirection="column" padding={1}>
      {lineStart > 0 ? <text fg="#5b6a7a">▲ {lineStart} above</text> : null}
      {lineSlice.map((line, li) =>
        line.kind === "spacer" ? (
          <box key={`sp-${lineStart + li}`} height={1} />
        ) : line.kind === "header" ? (
          <text key={`h-${line.title}`} fg="#5b6a7a">
            {"  "}
            {line.title}
          </text>
        ) : (
          <box key={line.key} flexDirection="row" width={contentW} {...(line.index === selected ? { backgroundColor: "#1d3350" } : {})}>
            <text fg={line.index === selected ? "#ffffff" : "#4f8ff7"}>{line.index === selected ? "▶ " : "  "}</text>
            <text fg={line.index === selected ? "#ffffff" : "#d6deeb"}>{line.label}</text>
            <box flexGrow={1} />
            <text fg={line.index === selected ? "#ffffff" : "#9fc2e8"}>{line.value}</text>
          </box>
        ),
      )}
      {lineEnd < lines.length ? <text fg="#5b6a7a">▼ {lines.length - lineEnd} below</text> : null}
      {pickerOpen ? <text fg="#9fc2e8">Choose a folder in the dialog…</text> : null}
      {editing ? (
        <box
          position="absolute"
          top={4}
          left={Math.max(1, Math.floor((width - overlayW) / 2))}
          width={overlayW}
          flexDirection="column"
          padding={1}
          border
          borderStyle="single"
          borderColor="#4f8ff7"
          backgroundColor="#101c2b"
        >
          <text fg="#ffffff">Download directory</text>
          <box flexDirection="row">
            <text fg="#9fc2e8">› </text>
            <text>{editing.draft.slice(0, editing.cursor)}</text>
            <text fg="#9fc2e8">{editing.draft[editing.cursor] ?? "▌"}</text>
            <text>{editing.draft.slice(editing.cursor + 1)}</text>
          </box>
          <text fg="#9fb2c8">~ expands to your home directory · folder is created if missing</text>
          {editing.error ? <text fg="#d9534f">{editing.error}</text> : null}
          <text fg="#5b6a7a">enter save · esc cancel</text>
        </box>
      ) : null}
      {cacheStatus ? <text>{cacheStatus}</text> : null}
    </box>
  );
}

/** Details + episode chip grid: DB-first render, background refresh when stale. Poster-left panel, no banner. */
export function DetailsScreen(props: {
  service: DetailsService;
  titleId: number;
  onPlay?: (playableId: number) => void;
  onQueueEpisodes?: (titleId: number, playableIds: number[]) => number;
  downloads?: DownloadService;
  images?: ImageService;
  protocol?: ImageProtocolMode;
  /** True while a modal (quit prompt) owns the keyboard — screen keys are gated off. */
  inputLocked?: boolean;
}) {
  const [view, setView] = useState<DetailsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(new Set());
  const [toast, setToast] = useState<string | null>(null);
  const [dlRows, setDlRows] = useState<DownloadListRow[]>([]);
  const [dlLive, setDlLive] = useState<Map<number, DownloadLiveProgress>>(new Map());

  useEffect(() => {
    let cancelled = false;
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

  // Live download state: refresh the view (status text) and track per-episode
  // live progress so downloading chips can show "downloading 42%" (same subscription as Queue).
  const downloadsService = props.downloads;
  useEffect(() => {
    if (!downloadsService) return;
    let cancelled = false;
    return downloadsService.subscribe((rows, live) => {
      setDlRows(rows.filter((r) => r.titleId === props.titleId));
      setDlLive(live);
      if (cancelled) return;
      void props.service
        .getDetails(props.titleId)
        .then((v) => {
          if (!cancelled) setView(v);
        })
        .catch(() => {});
    });
  }, [downloadsService, props.service, props.titleId]);

  const playables = view?.playables ?? [];
  const count = playables.length;
  const { width, height } = useTerminalDimensions();
  // Border + horizontal padding leave chipW-4 text cells; 34 -> 30, enough for
  // the longest status line: "not watched · downloading 100%".
  const chipW = 34;
  const chipInnerW = chipW - 4;
  const perRow = Math.max(1, Math.floor((width - 3) / (chipW + 1)));
  const posterH = Math.min(12, Math.max(8, height - 18));
  const posterW = Math.round((posterH * 4) / 3);
  const panelH = posterH + 2;
  const refreshError = props.service.lastError();
  const extraChrome = useExtraChromeRows();
  const chipAreaH = Math.max(2, height - 7 - panelH - 1 - extraChrome - (refreshError ? 1 : 0) - (toast ? 1 : 0));
  const visibleChipRows = Math.max(1, Math.floor(chipAreaH / 5));
  const clampCursor = (n: number) => Math.max(0, Math.min(Math.max(0, count - 1), n));
  // Effective cursor (QueueScreen effCursor pattern): clamped per render so a
  // refresh that shrinks the episode list never leaves focus dangling.
  const effCursor = count === 0 ? 0 : Math.min(cursor, count - 1);
  const activeSelectedIds = [...selectedIds].filter((id) => playables.some((ep) => ep.id === id));

  useKeyboard((key) => {
    if (props.inputLocked) return;
    const name = key.shift && (key.name === "g" || key.name === "d") ? key.name.toUpperCase() : key.name;
    if (name === "right" || name === "l") setCursor((c) => clampCursor(c + 1));
    else if (name === "left" || name === "h") setCursor((c) => clampCursor(c - 1));
    else if (name === "down" || name === "j") setCursor((c) => clampCursor(c + perRow));
    else if (name === "up" || name === "k") setCursor((c) => clampCursor(c - perRow));
    else if (name === "g") setCursor(0);
    else if (name === "G") setCursor(Math.max(0, count - 1));
    else if (name === "pagedown") setCursor((c) => clampCursor(c + perRow * visibleChipRows));
    else if (name === "pageup") setCursor((c) => clampCursor(c - perRow * visibleChipRows));
    else if (key.name === "space") {
      const ep = playables[effCursor];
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
      const ep = playables[effCursor];
      if (ep) props.onPlay?.(ep.id);
    }
    else if (name === "d") {
      const ep = playables[effCursor];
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
      const ids = activeSelectedIds.length > 0 ? activeSelectedIds : playables[effCursor] ? [playables[effCursor]!.id] : [];
      if (ids.length > 0 && props.downloads) {
        void props.downloads
          .enqueueMany(props.titleId, ids)
          .then((queued) => setToast(`Queued ${queued.length} episode(s)`))
          .catch(() => setToast("Failed to queue downloads"));
      }
    }
    else if (name === "e") {
      const targets =
        activeSelectedIds.length > 0
          ? activeSelectedIds
          : playables[effCursor]
            ? [playables[effCursor]!.id]
            : [];
      if (targets.length > 0 && props.onQueueEpisodes) {
        try {
          const added = props.onQueueEpisodes(props.titleId, targets);
          setToast(added > 0 ? `Queued ${added} episode(s)` : "Already in queue");
        } catch {
          setToast("Failed to queue episodes");
        }
      }
    }
    else if (name === "w") {
      const targets =
        activeSelectedIds.length > 0
          ? activeSelectedIds
          : playables[effCursor]
            ? [playables[effCursor]!.id]
            : [];
      if (targets.length > 0) {
        try {
          const result = props.service.toggleWatched(props.titleId, targets);
          if (result.count > 0) {
            const firstLabel = playables.find((e) => e.id === targets[0])?.label ?? "";
            setToast(
              result.watched
                ? result.count === 1
                  ? `Marked EP${firstLabel} watched`
                  : `Marked ${result.count} episodes watched`
                : result.count === 1
                  ? `Unmarked EP${firstLabel}`
                  : `Unmarked ${result.count} episodes`,
            );
            void props.service
              .getDetails(props.titleId)
              .then((v) => setView(v))
              .catch(() => {});
          }
        } catch {
          setToast("Failed to update watched state");
        }
      }
    }
    else if (key.name === "r") {
      setToast("Refreshing…");
      void (async () => {
        await props.service.refresh(props.titleId).catch(() => {});
        try {
          setView(await props.service.getDetails(props.titleId));
        } catch {
          // keep current view; error surfaces via lastError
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
        <box flexDirection="row" gap={1}>
          <Spinner />
          <text>Loading…</text>
        </box>
      </box>
    );
  }

  const { title } = view;
  const watchedCount = view.watchedIds.length;
  const downloadedCount = Object.values(view.downloadStatusByPlayableId).filter((s) => s === "done").length;
  const pctByPlayable = new Map<number, number>();
  for (const r of dlRows) {
    const live = dlLive.get(r.id);
    // Only genuinely-downloading rows get a live %: pause() leaves the last
    // parsed progress in the live map, so a paused row would otherwise keep
    // showing "downloading N%" instead of "paused". Clamp keeps the 30-cell
    // status budget ("not watched · downloading 100%") intact.
    if (live && r.status === "downloading") {
      const raw = live.pct ?? (live.bytesTotal > 0 ? (live.bytesDone / live.bytesTotal) * 100 : 0);
      pctByPlayable.set(r.playableId, Math.min(100, Math.max(0, Math.round(raw))));
    }
  }

  const textW = Math.max(8, width - posterW - 9);
  const titleLines = wrapLines(title.name, textW, 2);
  const metaText = [title.year ? String(title.year) : "", title.kind, title.genres.join(", ")]
    .filter(Boolean)
    .join(" · ");
  const metaLines = wrapLines(metaText, textW, 2);
  const synLines = title.synopsis?.trim()
    ? Math.max(0, Math.min(3, posterH - titleLines.length - metaLines.length - 2))
    : 0;

  const chipTotalRows = Math.max(1, Math.ceil(count / perRow));
  const focusRow = count === 0 ? 0 : Math.floor(effCursor / perRow);
  const rowIndexes = Array.from({ length: chipTotalRows }, (_, i) => i);
  const { slice: rowSlice } = windowedSlice(rowIndexes, focusRow, visibleChipRows);

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2}>
      <box
        flexDirection="row"
        border
        borderStyle="single"
        borderColor="#2a3648"
        paddingRight={1}
        height={panelH}
      >
        {props.images && title.poster ? (
          <Poster
            service={props.images}
            url={title.poster}
            width={posterW}
            height={posterH}
            protocol={props.protocol ?? null}
            label={title.kind}
          />
        ) : (
          <box width={posterW} height={posterH} backgroundColor="#22344d" justifyContent="center" alignItems="center">
            <text fg="#9fc2e8">{truncate(title.kind, posterW)}</text>
          </box>
        )}
        <box flexDirection="column" flexGrow={1} paddingLeft={2} justifyContent="center">
          {titleLines.map((line, i) => (
            <text key={i} fg="#ffffff" attributes={createTextAttributes({ bold: true })}>
              {line}
            </text>
          ))}
          {metaLines.map((line, i) => (
            <text key={i} fg="#9fb2c8">
              {line}
            </text>
          ))}
          {synLines > 0 && title.synopsis?.trim() ? <box height={1} /> : null}
          {synLines > 0 && title.synopsis?.trim()
            ? wrapLines(title.synopsis.trim(), textW, synLines).map((line, i) => (
                <text key={i} fg="#7d8ca3">
                  {line}
                </text>
              ))
            : null}
          <text fg="#5b6a7a">
            {count} episodes · {watchedCount} watched · {downloadedCount} downloaded
            {activeSelectedIds.length > 0 ? ` · ${activeSelectedIds.length} selected` : ""}
          </text>
        </box>
      </box>
      {refreshError ? <text>Couldn't refresh: {refreshError.message} — showing cached episodes.</text> : null}
      <box height={1} />
      {playables.length === 0 ? (
        <text>No episodes found yet.</text>
      ) : (
        <box
          flexDirection="column"
          onMouseScroll={(e) => {
            if (props.inputLocked || !e.scroll) return;
            const dir = e.scroll.direction === "down" ? 1 : e.scroll.direction === "up" ? -1 : 0;
            if (dir !== 0) setCursor((c) => clampCursor(c + dir));
          }}
        >
          {rowSlice.map((rowIdx) => {
            const rowEps = playables.slice(rowIdx * perRow, (rowIdx + 1) * perRow);
            return (
              <box key={rowIdx} flexDirection="row" height={5} gap={1}>
                {rowEps.map((ep, localIdx) => {
                  const idx = rowIdx * perRow + localIdx;
                  const isFocused = idx === effCursor;
                  const isSelected = selectedIds.has(ep.id);
                  const watched = view.watchedIds.includes(ep.id);
                  const dlStatus = view.downloadStatusByPlayableId[ep.id];
                  const pct = pctByPlayable.get(ep.id);
                  // Split primary number vs title. Fractional-aware ("51.5"),
                  // tolerates an EP/Episode prefix. Numberless labels
                  // ("Special") render whole as the primary text with no title.
                  const epLabel = ep.label ?? "";
                  const leadRe = /^\s*(?:(?:episode|ep)\s*[-–—:.#]?\s*)?(\d+(?:\.\d+)?)\s*(?:[-–—:.]\s*)?/i;
                  const lead = epLabel.match(leadRe);
                  const numText =
                    ep.number != null
                      ? truncate(String(ep.number), 6)
                      : lead
                        ? truncate(lead[1]!, 6)
                        : truncate(epLabel, chipInnerW - 2);
                  const titlePart = ep.number != null || lead ? epLabel.replace(leadRe, "").trim() : "";
                  const statusParts: { text: string; color: string }[] = [
                    watched
                      ? { text: "watched", color: "#3fb68b" }
                      : { text: "not watched", color: "#5b6a7a" },
                  ];
                  if (dlStatus === "done") statusParts.push({ text: "downloaded", color: "#9fc2e8" });
                  else if (pct !== undefined) statusParts.push({ text: `downloading ${pct}%`, color: "#9fc2e8" });
                  else if (dlStatus === "downloading") statusParts.push({ text: "downloading", color: "#9fc2e8" });
                  else if (dlStatus === "queued" || dlStatus === "paused")
                    statusParts.push({ text: dlStatus, color: "#9fc2e8" });
                  const titleBudget = Math.max(0, chipInnerW - 3 - numText.length);
                  return (
                    <box
                      key={ep.id}
                      flexDirection="column"
                      width={chipW}
                      height={4}
                      border
                      borderStyle="single"
                      borderColor={isFocused ? "#4f8ff7" : isSelected ? "#ffb454" : "#22344d"}
                      paddingLeft={1}
                      paddingRight={1}
                      {...(isFocused ? { backgroundColor: "#1d3350" } : {})}
                      onMouseDown={(e) => {
                        if (props.inputLocked || e.button !== 0) return;
                        if (isFocused) props.onPlay?.(ep.id);
                        else setCursor(idx);
                      }}
                    >
                      <box flexDirection="row">
                        <text
                          wrapMode="none"
                          fg={isFocused ? "#ffffff" : isSelected ? "#ffb454" : "#d6deeb"}
                          {...(isFocused ? { attributes: createTextAttributes({ bold: true }) } : {})}
                        >
                          {isFocused ? "▶ " : "  "}
                          {numText}
                        </text>
                        {titlePart && titleBudget >= 3 ? (
                          <text wrapMode="none" fg="#8b98a9">
                            {" "}
                            {truncate(titlePart, titleBudget)}
                          </text>
                        ) : null}
                      </box>
                      <box flexDirection="row">
                        {statusParts.map((p, pi) => (
                          <text key={pi} wrapMode="none" fg={p.color}>
                            {pi > 0 ? " · " : ""}
                            {p.text}
                          </text>
                        ))}
                      </box>
                    </box>
                  );
                })}
              </box>
            );
          })}
        </box>
      )}
      {toast ? <text>{toast}</text> : null}
    </box>
  );
}
