/** Two people on one project with compound clips, and what each of them has, written out to read. */
import { expect } from 'vitest';
import {
  MAIN,
  type ProjectStore,
  clipEnd,
  instanceState,
  makeCompound,
  overlappingPairs,
  roundedTogether,
  secondsToFrame,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, ID, MadeCompound } from '../src';
import { NOW, done, sequenceOfEach } from './compound-store-helpers';
import { agree, fork, scene, sync } from './store-sequences-helpers';

export const TAKEN = { changed: true, dropped: 0 };
export const NOTHING_LEFT = { changed: false, dropped: 1 };

/** What the tests call the things whose ids are made up: a sequence, or a clip. */
export type Names = Map<ID, string>;

/**
 * What a store holds, written out to read: for each sequence its tracks, picture then sound, with
 * the clips on each in order and the frames they are on, and last the clips that are shown nowhere.
 *
 * A compound clip is called after its sequence, `X.pic` and `X.snd`, with the frame of the sequence
 * it begins on, and with what is wrong with it when it shows nothing. A clip with a made-up id is
 * called after the clip it is a piece or a copy of, with a stroke: `v1b'`.
 */
export function drawn(s: ProjectStore, names: Names): Record<string, string[]> {
  const p = s.root();
  const sequenceName = (id: ID): string => names.get(id) ?? id;
  const label = (c: Clip): string => {
    const known = names.get(c.id);
    if (known) return known;
    if (c.seqId != null) return `${sequenceName(c.seqId)}.${c.type === 'video' ? 'pic' : 'snd'}`;
    return c.name && c.name !== c.id ? `${c.name}'` : c.id;
  };
  const place = (c: Clip): string => {
    const state = instanceState(p, c);
    const inside = c.seqId != null ? ` @${secondsToFrame(c.sourceIn, p.settings)}` : '';
    return `${label(c)} ${c.start}-${clipEnd(c)}${inside}${state === 'ok' ? '' : ` (${state})`}`;
  };
  const inOrder = (clips: Clip[]): string[] =>
    clips.sort((a, b) => a.start - b.start || (label(a) < label(b) ? -1 : 1)).map(place);
  const out: Record<string, string[]> = {};
  for (const [id, q] of Object.entries(p.sequences)) {
    const lanes = tracksOf(viewOf(p, id));
    const rows: string[] = [];
    for (const [letter, tracks] of [
      ['V', lanes.video],
      ['A', lanes.audio],
    ] as const) {
      tracks.forEach((t, i) => {
        const on = inOrder(Object.values(q.clips).filter((c) => c.trackId === t.id));
        rows.push(lane(`${letter}${i + 1}`, ...on));
      });
    }
    out[id === MAIN ? 'main' : sequenceName(id)] = rows;
  }
  const lost = inOrder(s.hiddenClips());
  if (lost.length) out.hidden = lost;
  return out;
}

/** A track as `drawn` writes it. Whatever is not a clip is left out. */
export const lane = (name: string, ...clips: (string | false)[]): string =>
  `${name}: ${clips.filter(Boolean).join(', ')}`.trimEnd();

/**
 * The frames of the timeline over which a compound clip shows nothing, because its sequence has no
 * clip of its kind there: where the editor draws hatching.
 */
export function bare(s: ProjectStore, id: ID): string[] {
  const found = Object.values(s.root().sequences).find((q) => Object.hasOwn(q.clips, id));
  const c = found?.clips[id] as Clip;
  const inside = Object.values(s.root().sequences[c.seqId as ID]?.clips ?? {});
  const from = secondsToFrame(c.sourceIn, s.root().settings);
  const covered = (frame: number): boolean =>
    inside.some(
      (x) => (x.type === 'audio') === (c.type === 'audio') && x.start <= frame && frame < clipEnd(x),
    );
  const out: string[] = [];
  let open: number | null = null;
  for (let i = 0; i <= c.duration; i++) {
    const empty = i < c.duration && !covered(from + i);
    if (empty && open === null) open = i;
    if (!empty && open !== null) {
      out.push(`${c.start + open}-${c.start + i}`);
      open = null;
    }
  }
  return out;
}

/** Two people on the same project (see `scene`), the first written under `first`. */
export function pair(first: number, second: number): { a: ProjectStore; b: ProjectStore; names: Names } {
  const { s: a } = scene(first);
  return { a, b: fork(a, second), names: new Map() };
}

/** `s` makes a compound clip of the clips `ids` of the timeline it looks at, called `label` here. */
export function make(s: ProjectStore, ids: ID[], label: string, names: Names, undoable = true): MadeCompound {
  const r = done(makeCompound(s.get(), ids, { now: NOW }));
  s.commit(r.edits, { undoable });
  names.set(r.seq, label);
  return r;
}

/** The picture (`video`) or the sound (`audio`) among the clips an operation made. */
export const half = (s: ProjectStore, created: ID[], type: Clip['type']): ID =>
  created.find((id) => s.root().clips[id]?.type === type) as ID;

/**
 * Everyone who is there moves apart the clips that fall to them, until nobody has one left to move.
 * Returns how many clips were moved. Nobody is left with two clips on the same frames of a track,
 * and no clip is in another sequence than it was, or shown where it was not, or the other way round.
 */
export function repair(all: ProjectStore[], a: ProjectStore, b: ProjectStore): number {
  const here = [a.doc.clientID, b.doc.clientID];
  const before = sequenceOfEach(a);
  let moved = 0;
  for (let pass = 0; ; pass++) {
    expect(pass).toBeLessThan(3);
    const n = a.resolveOverlaps(here) + b.resolveOverlaps(here);
    sync(...all);
    if (!n) break;
    moved += n;
  }
  agree(...all);
  expect(sequenceOfEach(a)).toEqual(before);
  const root = a.root();
  for (const seq of Object.keys(root.sequences)) {
    expect(overlappingPairs(viewOf(root, seq)).filter(([x, y]) => !roundedTogether(x, y))).toEqual([]);
  }
  return moved;
}

/**
 * One of them does something, everyone hears of it, and all have the same project, with no two
 * clips left on the same frames of a track. (Not called `then`: a module that exports a `then` is
 * taken for a promise when it is imported.)
 */
export function andThen<T>(all: ProjectStore[], a: ProjectStore, b: ProjectStore, work: () => T): T {
  const result = work();
  sync(...all);
  agree(...all);
  expect(repair(all, a, b)).toBe(0);
  return result;
}

export const ORDERS = [
  [10, 20],
  [20, 10],
];
