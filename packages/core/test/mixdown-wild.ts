/**
 * Documents no one edited by hand, for the tests of what a project sounds like: made at random, the
 * same every time for the same numbers.
 */
import { MAIN, clipEnd, emptyProject, makeClip, makeTrack } from '../src';
import type { Clip, ID, Project, Sequence, Track } from '../src';
import { MEDIA } from './compound-helpers';
import { int, pick, type Rnd } from './compound-random';

/** A record with its entries in another order, as another peer may hold it. */
export function shuffled<T>(rnd: Rnd, record: Record<ID, T>): Record<ID, T> {
  const entries = Object.entries(record);
  for (let i = entries.length - 1; i > 0; i--) {
    const j = int(rnd, i + 1);
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return Object.fromEntries(entries);
}

/**
 * Up to five sequences whose clips show one another as it falls out, rings included, at one of a
 * few places on a grid, so that many of them lie over one another and many carry on others. With
 * `keys`, ids that have '/' in them and are the keys of things inside other clips.
 */
export function wild(rnd: Rnd, fps: readonly [number, number], keys: boolean): Record<ID, Sequence> {
  const all = ['s1', 's2', 's3', 's4'].slice(0, 1 + int(rnd, 4));
  const out: Record<ID, Sequence> = {};
  let serial = 0;
  for (const seq of [MAIN, ...all]) {
    // Mostly one that lies further in, so that what is inside is reached, and now and then any.
    const deeper = all.filter((other) => seq === MAIN || other > seq);
    const shown = deeper.length && rnd() < 0.85 ? deeper : all;
    const tracks: Record<ID, Track> = {};
    for (let i = 0; i < 1 + int(rnd, 2); i++) {
      const id = keys && rnd() < 0.3 ? `${pick(rnd, ['a', 'b', 'c0'])}/t${i}-${seq}` : `t${i}-${seq}`;
      tracks[id] = { ...makeTrack('audio', i, undefined, seq), id, muted: rnd() < 0.08, solo: rnd() < 0.05 };
    }
    const clips: Record<ID, Clip> = {};
    let last = null as Clip | null;
    for (let i = 0; i < 2 + int(rnd, 9); i++) {
      const id =
        keys && rnd() < 0.4 ? pick(rnd, ['a', 'b', 'a/b', 'a/a', 'b/a', 'a/b/a', 'c1/a']) : `c${serial++}`;
      // Every other one begins where the one before it ends, on its track, and shows what that shows.
      const after: Clip | null = rnd() < 0.5 ? last : null;
      const start: number = after ? clipEnd(after) : 5 * int(rnd, 8);
      const sourceIn = ((start - pick(rnd, [0, 0, 0, 0, 5])) * fps[1]) / fps[0];
      clips[id] = makeClip('audio', after?.trackId ?? pick(rnd, Object.keys(tracks)), {
        id,
        start,
        duration: seq === MAIN ? pick(rnd, [5, 10, 20, 30]) : pick(rnd, [5, 5, 10, 10, 15, 1]),
        enabled: rnd() > 0.08,
        audioMuted: rnd() < 0.08,
        ...(rnd() < (seq === MAIN ? 0.85 : 0.5)
          ? {
              seqId: after?.seqId ?? pick(rnd, rnd() < 0.1 ? [MAIN, 'nowhere'] : shown),
              assetId: null,
              sourceIn: sourceIn + (rnd() < 0.1 ? 0.004 : 0),
              speed: rnd() < 0.04 ? 2 : 1,
            }
          : { assetId: MEDIA.id, sourceIn: int(rnd, 90) / 30 }),
      });
      last = clips[id];
    }
    out[seq] = { id: seq, name: seq, createdAt: 0, tracks, clips, markers: {} };
  }
  return out;
}

export function wildProject(
  sequences: Record<ID, Sequence>,
  [fpsNum, fpsDen]: readonly [number, number],
): Project {
  const { tracks, clips, markers } = sequences[MAIN];
  return {
    ...emptyProject({ fpsNum, fpsDen }),
    assets: { [MEDIA.id]: MEDIA },
    tracks,
    clips,
    markers,
    sequences,
  };
}
