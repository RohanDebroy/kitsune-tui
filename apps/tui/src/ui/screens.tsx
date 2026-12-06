import { useKeyboard } from "@opentui/react";
import { useMemo, useRef, useState } from "react";
import type { Settings, SettingsRepo, TitleRow } from "@tui-stream/storage";
import { debounce, type SearchService } from "../services/search";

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
      <text>Your watchlist is empty — press a on a title to add it.</text>
    </box>
  );
}

export function SearchScreen(props: { service: SearchService; focused: boolean }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TitleRow[]>([]);
  const [warning, setWarning] = useState<string | null>(null);
  const generation = useRef(0);

  const runSearch = useMemo(
    () =>
      debounce((value: string) => {
        const gen = ++generation.current;
        void props.service
          .search(value)
          .then((rows) => {
            if (generation.current !== gen) return; // stale response
            setResults(rows);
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
          onInput={(value: string) => {
            setQuery(value);
            runSearch(value);
          }}
        />
      </box>
      {warning ? <text>{warning}</text> : null}
      {query.trim() === "" ? (
        <text>Start typing — results appear as you type. Enter opens a detail page.</text>
      ) : results.length === 0 ? (
        <text>No results.</text>
      ) : (
        results.map((row, i) => (
          <text key={row.id}>
            {i === 0 ? "▶ " : "  "}
            {row.name}
            {row.year ? ` (${row.year})` : ""}
            {row.genres.length > 0 ? ` · ${row.genres.join(", ")}` : ""}
          </text>
        ))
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

/** Placeholder until Phase 2 wires real details/episodes (spec §8). */
export function DetailsPlaceholderScreen(props: { titleId: number }) {
  return (
    <box flexDirection="column" padding={1}>
      <text>Details for title {props.titleId} — episode lists arrive in Phase 2.</text>
    </box>
  );
}
