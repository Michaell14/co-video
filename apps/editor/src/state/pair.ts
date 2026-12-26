/**
 * Two pictures side by side in the viewer, for as long as a cut is being trimmed: whoever moves a cut
 * wants to see what is on both sides of it. The playhead stays where it is meanwhile, and so do the
 * others who look at it.
 *
 * Which pictures they are is worked out here, from the project as the drag or the key would leave it.
 * They show the clips alone, without what lies above them. How they are drawn is the player's part
 * (`Player.showPair`).
 */
import { adjacentNext, adjacentPrev, clipEnd, type Clip, type ID, type Project } from '@tandem/core';
import type { PairPicture } from '@tandem/engine';
import { currentSession } from '../session/hooks';
import { useUI } from './ui';

export interface Pair {
  /** Left and right. Null is a side where there is nothing: it stays black. */
  pictures: readonly [PairPicture | null, PairPicture | null];
  titles: readonly [string, string];
}

/** For how long after the last key the two pictures stay. */
const GLANCE_MS = 1500;

/** Whether a clip can be looked at alone. An adjustment layer is only what it makes of those below it. */
const seen = (c: Clip | null | undefined): c is Clip => !!c && c.type !== 'audio' && c.type !== 'adjustment';

/**
 * A project that shows `clip` and nothing else, as it is in itself: also one that is switched off or on
 * a hidden track, and without the fades and transitions that would cover the frame at its edge. The
 * clip has an id of its own for each side. A decoder belongs to the id of a clip, and the two sides,
 * and the playhead behind them, are at different places of one file.
 */
function alone(p: Project, clip: Clip, side: 0 | 1): Project {
  const id = `${clip.id}|${side + 1}`;
  const track = { ...p.tracks[clip.trackId], hidden: false };
  const tracks = { [track.id]: track };
  const clips = {
    [id]: { ...clip, id, enabled: true, transIn: null, transOut: null, fadeIn: 0, fadeOut: 0 },
  };
  const open = { ...p.sequences[p.seq], tracks, clips };
  return { ...p, tracks, clips, sequences: { ...p.sequences, [p.seq]: open } };
}

const first = (p: Project, clip: Clip | null, side: 0 | 1): PairPicture | null =>
  seen(clip) ? { project: alone(p, clip, side), frame: clip.start } : null;
const last = (p: Project, clip: Clip | null, side: 0 | 1): PairPicture | null =>
  seen(clip) ? { project: alone(p, clip, side), frame: clipEnd(clip) - 1 } : null;

const pairOf = (pictures: Pair['pictures'], titles: Pair['titles']): Pair | null =>
  pictures[0] || pictures[1] ? { pictures, titles } : null;

/** The two sides of a cut that is rolled: the first of `cuts` that has a picture. */
export function cutPair(p: Project, cuts: readonly (readonly [ID, ID])[]): Pair | null {
  for (const [left, right] of cuts) {
    const pictures = [last(p, p.clips[left], 0), first(p, p.clips[right], 1)] as const;
    const pair = pairOf(pictures, ['Before the cut', 'After the cut']);
    if (pair) return pair;
  }
  return null;
}

/** Where a clip that is slipped begins and ends: the first of `ids` that has a file and a picture. */
export function endsPair(p: Project, ids: readonly ID[]): Pair | null {
  const clip = ids.map((id) => p.clips[id]).find((c) => c?.type === 'video' && !c.freeze);
  if (!clip) return null;
  return pairOf([first(p, clip, 0), last(p, clip, 1)], ['First frame', 'Last frame']);
}

/**
 * What stands before and after a clip that is slid. Its own first and last frame stay what they are, so
 * they would say nothing. Clips of `ids` that touch it go along with it, and what is shown is outside
 * all of them. Beside a gap that side is black, as the timeline is there.
 */
export function neighboursPair(p: Project, ids: readonly ID[]): Pair | null {
  const own = new Set(ids);
  const clip = ids.map((id) => p.clips[id]).find(seen);
  if (!clip) return null;
  let before = adjacentPrev(p, clip);
  while (before && own.has(before.id)) before = adjacentPrev(p, before);
  let after = adjacentNext(p, clip);
  while (after && own.has(after.id)) after = adjacentNext(p, after);
  return pairOf([last(p, before, 0), first(p, after, 1)], ['Before the clip', 'After the clip']);
}

/** What takes away the pictures a key has brought up, while they are there. */
let glance: { stop: () => void } | null = null;

/**
 * Show `pair` in the viewer, or the timeline again with null. While a file is open in the source monitor
 * that is what the viewer shows, and nobody would see them.
 */
export function showPair(pair: Pair | null): void {
  glance?.stop();
  glance = null;
  const { pair: titles, sourceAsset, set } = useUI.getState();
  const shown = sourceAsset ? null : pair;
  currentSession()?.player?.showPair(shown?.pictures ?? null);
  if (shown?.titles.join() !== titles?.join()) set({ pair: shown?.titles ?? null });
}

/**
 * Show `pair` for a moment, after a key has slipped or slid a clip. It goes sooner when the playhead
 * moves or the project changes, because then the timeline is what one wants to see.
 */
export function glanceAtPair(pair: Pair | null): void {
  showPair(pair);
  const s = currentSession();
  if (!pair || !s?.player) return;
  const over = (): void => {
    if (glance === mine) showPair(null);
  };
  const timer = setTimeout(over, GLANCE_MS);
  const offs = [
    s.player.onFrame(over),
    // The next press of the key changes the project too, and brings up pictures of its own at once:
    // those are not to be taken away and put back.
    s.store.subscribe(() => queueMicrotask(over)),
  ];
  const mine = {
    stop: () => {
      clearTimeout(timer);
      for (const off of offs) off();
    },
  };
  glance = mine;
}
