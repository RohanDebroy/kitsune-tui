import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Settings, SettingsRepo, TitleRow } from "@tui-stream/storage";
import { debounce, type SearchService } from "../services/search";
import { type DetailsService, type DetailsView } from "../services/details";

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

/** Phase 1 Home: empty states only — hero/shelves arrive in Phase 4 (spec §8). */
export function HomeScreen() {
  return (
    <box flexDirection="column" padding={1}>
      <text>Continue Watching</text>
      <text>Nothing here yet. Press / and search for something to watch.</text>
      <text> </text>
      <text>New Episodes</text>
      <text>No new episodes yet.</text>
      <text> </text>
      <text>My Watchlist</text>
      <text>Your watchlist is empty — titles you follow will appear here (shelves arrive in Phase 4).</text>
    </box>
  );
}

export function SearchScreen(props: {
  service: SearchService;
  focused: boolean;
  onOpen: (titleId: number) => void;
  onPlayNext?: (titleId: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TitleRow[]>([]);
  const [selected, setSelected] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const generation = useRef(0);

  useKeyboard((key) => {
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

  return (
    <box flexDirection="column" padding={1}>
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
  );
}

export function QueueScreen() {
  return (
    <box flexDirection="column" padding={1}>
      <text>Download queue empty.</text>
      <text>Queue an episode from its detail page with d (downloads arrive in Phase 6).</text>
    </box>
  );
}

const WATCHED_VALUES = [80, 85, 90, 95, 100];
const POSTER_SIZES: Settings["posterSize"][] = ["small", "medium", "large"];

export type SettingsRowKey = "autoplayNext" | "watchedAtPct" | "posterSize";
export const SETTINGS_ROWS: { key: SettingsRowKey; label: string }[] = [
  { key: "autoplayNext", label: "Autoplay next" },
  { key: "watchedAtPct", label: "Mark watched at" },
  { key: "posterSize", label: "Poster size" },
];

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
    case "posterSize": {
      const idx = Math.max(0, POSTER_SIZES.indexOf(current.posterSize));
      const next = POSTER_SIZES[(idx + dir + POSTER_SIZES.length) % POSTER_SIZES.length]!;
      return { posterSize: next };
    }
  }
}

function formatRow(key: SettingsRowKey, settings: Settings): string {
  switch (key) {
    case "autoplayNext":
      return settings.autoplayNext ? "on" : "off";
    case "watchedAtPct":
      return `${settings.watchedAtPct}%`;
    case "posterSize":
      return settings.posterSize;
  }
}

export function SettingsScreen(props: { settings: SettingsRepo }) {
  const [values, setValues] = useState<Settings>(() => props.settings.get());
  const [selected, setSelected] = useState(0);

  useKeyboard((key) => {
    if (key.name === "down" || key.name === "j") {
      setSelected((s) => (s + 1) % SETTINGS_ROWS.length);
    } else if (key.name === "up" || key.name === "k") {
      setSelected((s) => (s + SETTINGS_ROWS.length - 1) % SETTINGS_ROWS.length);
    } else if (key.name === "right" || key.name === "l" || key.name === "enter" || key.name === "return" || key.name === "space") {
      const row = SETTINGS_ROWS[selected]!;
      setValues(props.settings.set(cycleSetting(values, row.key, 1)));
    } else if (key.name === "left" || key.name === "h") {
      const row = SETTINGS_ROWS[selected]!;
      setValues(props.settings.set(cycleSetting(values, row.key, -1)));
    }
  });

  return (
    <box flexDirection="column" padding={1}>
      <text>Settings — ↑↓ choose · ←→/enter change (saved immediately)</text>
      {SETTINGS_ROWS.map((row, i) => (
        <text key={row.key}>
          {i === selected ? "▶ " : "  "}
          {row.label}
          {"  "}
          {formatRow(row.key, values)}
        </text>
      ))}
      <text>Images: {values.imageMode} · Download dir: {values.downloadDir}</text>
    </box>
  );
}

/** Details + episode list (Phase 2): DB-first render, background refresh when stale. Play/download land in Phases 3/6. */
export function DetailsScreen(props: { service: DetailsService; titleId: number; onPlay?: (playableId: number) => void }) {
  const [view, setView] = useState<DetailsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const first = await props.service.getDetails(props.titleId);
        if (cancelled) return;
        setView(first);
        setCursor(0);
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

  const count = view?.playables.length ?? 0;
  const { height } = useTerminalDimensions();
  const visibleRows = Math.max(3, height - 8);
  useKeyboard((key) => {
    const name = key.shift && key.name === "g" ? "G" : key.name;
    if (name === "up" || name === "k") setCursor((c) => Math.max(0, c - 1));
    else if (name === "down" || name === "j") setCursor((c) => Math.min(Math.max(0, count - 1), c + 1));
    else if (name === "g") setCursor(0);
    else if (name === "G") setCursor(Math.max(0, count - 1));
    else if (key.name === "enter" || key.name === "return") {
      const ep = view?.playables[cursor];
      if (ep) props.onPlay?.(ep.id);
    }
    else if (key.name === "d") setToast("Downloads arrive in Phase 6.");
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
  const { slice, start } = windowedSlice(playables, cursor, visibleRows);
  return (
    <box flexDirection="column" padding={1}>
      <text>{title.name}</text>
      <text>
        {title.kind} · {playables.length} episodes
        {title.genres.length > 0 ? ` · ${title.genres.join(", ")}` : ""}
      </text>
      {refreshError ? <text>Couldn't refresh: {refreshError.message} — showing cached episodes.</text> : null}
      {playables.length === 0 ? (
        <text>No episodes found yet.</text>
      ) : (
        <>
          {start > 0 ? <text>▲ {start} more above</text> : null}
          {slice.map((ep, idx) => {
            const i = start + idx;
            return (
              <text key={ep.id}>
                {i === cursor ? "▶ " : "  "}
                {ep.label} ○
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
