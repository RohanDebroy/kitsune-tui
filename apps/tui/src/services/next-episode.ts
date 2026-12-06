import type { PlayableRow } from "@tui-stream/storage";

export interface NextPlayable {
  playable: PlayableRow;
  resumeSec: number;
}

/**
 * Spec §2 next-to-play, pure:
 * 1. unfinished episode → resume at saved position
 * 2. else first unwatched after the last watched (unnumbered specials after numbered)
 * 3. else (fully caught up) → latest playable in stored order
 * Input playables are in stored order (number asc, unnumbered last).
 */
export function chooseNextPlayable(
  playables: PlayableRow[],
  progress: { playableId: number; positionSec: number } | null,
  watchedIds: ReadonlySet<number>,
): NextPlayable | null {
  if (playables.length === 0) return null;

  if (progress) {
    const current = playables.find((p) => p.id === progress.playableId);
    if (current && !watchedIds.has(current.id)) {
      return { playable: current, resumeSec: progress.positionSec };
    }
  }

  let lastWatchedNumber: number | null = null;
  for (const p of playables) {
    if (watchedIds.has(p.id) && p.number !== null) {
      lastWatchedNumber = lastWatchedNumber === null ? p.number : Math.max(lastWatchedNumber, p.number);
    }
  }

  const unwatched = playables.filter((p) => !watchedIds.has(p.id));
  const numbered = unwatched.find(
    (p) => p.number !== null && (lastWatchedNumber === null || p.number > lastWatchedNumber),
  );
  if (numbered) return { playable: numbered, resumeSec: 0 };

  const unnumbered = unwatched.find((p) => p.number === null);
  if (unnumbered) return { playable: unnumbered, resumeSec: 0 };

  return { playable: playables[playables.length - 1]!, resumeSec: 0 };
}
