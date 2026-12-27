import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  deleteClips,
  emptyProject,
  makeClip,
  makeTrack,
  trimClips,
  type Edit,
  type Project,
  type Track,
} from '@tandem/core';
import { gapAt, gapBefore, gapsLeft, joinsRow } from '../src/state/gaps';

const v1 = makeTrack('video', 0);
const v2 = makeTrack('video', 1);
const a1 = makeTrack('audio', 0);

/** Clips of a still, by the name they go by here, on their track. */
const on = (track: Track, spans: Record<string, [start: number, end: number]>): Edit[] =>
  Object.entries(spans).map(([id, [start, end]]) => ({
    op: 'addClip',
    clip: {
      ...makeClip(track.kind === 'audio' ? 'audio' : 'image', track.id, { start, duration: end - start }),
      id,
    },
  }));

const project = (...edits: Edit[][]): Project =>
  applyEdits(emptyProject(), [
    ...[v1, v2, a1].map((track): Edit => ({ op: 'addTrack', track })),
    ...edits.flat(),
  ]);

describe('a gap of a track', () => {
  const p = project(on(v1, { a: [30, 60], b: [60, 90], c: [150, 200] }), on(v2, { title: [0, 40] }));

  it('lies before a clip, from the one before it or from the start of the track', () => {
    expect(gapBefore(p, 'c')).toEqual({ trackId: v1.id, start: 90, end: 150, before: 'b', after: 'c' });
    expect(gapBefore(p, 'a')).toEqual({ trackId: v1.id, start: 0, end: 30, before: null, after: 'a' });
  });

  it('is not where clips touch, nor before a clip that is gone', () => {
    expect(gapBefore(p, 'b')).toBeNull();
    expect(gapBefore(p, 'title')).toBeNull();
    expect(gapBefore(p, 'deleted')).toBeNull();
    expect(gapBefore(p, null)).toBeNull();
  });

  it('is found by any frame of it, and not by those of the clips or past the last one', () => {
    for (const frame of [90, 120, 149]) expect(gapAt(p, v1.id, frame)?.after).toBe('c');
    expect(gapAt(p, v1.id, 0)?.after).toBe('a');
    for (const frame of [30, 60, 89, 150, 200, 500]) expect(gapAt(p, v1.id, frame)).toBeNull();
    expect(gapAt(p, a1.id, 10)).toBeNull();
  });

  it('is measured from the clip that reaches furthest where two share frames', () => {
    const shared = project(on(v1, { long: [0, 100], short: [10, 20], next: [120, 130] }));
    expect(gapBefore(shared, 'next')).toMatchObject({ start: 100, end: 120, before: 'long' });
  });
});

describe('the gaps an edit leaves', () => {
  const p = project(
    on(v1, { a: [0, 50], b: [50, 100], c: [100, 150], d: [180, 200] }),
    on(v2, { title: [20, 40], later: [60, 80] }),
    on(a1, { song: [0, 90], more: [90, 200] }),
  );
  const left = (edits: Edit[], from = p) => gapsLeft(from, applyEdits(from, edits)).map((g) => g.after);

  it('are where clips lay against each other: after a delete and after a trim', () => {
    expect(left(deleteClips(p, ['b']))).toEqual(['c']);
    expect(left(deleteClips(p, ['a']))).toEqual(['b']);
    expect(left(trimClips(p, ['b'], 'end', -10, false))).toEqual(['c']);
    expect(left(trimClips(p, ['b'], 'start', 10, false))).toEqual(['b']);
    expect(left(deleteClips(p, ['a', 'c']))).toEqual(['b', 'd']);
  });

  it('are not those that were there, also when they get longer, and none after the last clip', () => {
    expect(left(trimClips(p, ['c'], 'end', -10, false))).toEqual([]);
    expect(left(deleteClips(p, ['d']))).toEqual([]);
    // With the clip before it gone, it is another gap: what was left open on purpose was after that.
    expect(left(deleteClips(p, ['c']))).toEqual(['d']);
  });

  it('are those of the main picture track only', () => {
    expect(left(deleteClips(p, ['title']))).toEqual([]);
    expect(left(deleteClips(p, ['song']))).toEqual([]);
    // Pictures that are all on a track further up are the main ones.
    const above = project(on(v2, { a: [0, 50], b: [50, 100] }));
    expect(left(deleteClips(above, ['a']), above)).toEqual(['b']);
  });
});

describe('a clip that is taken somewhere else in its row', () => {
  const p = project(on(v1, { a: [0, 60], b: [60, 90], c: [90, 150] }), on(v2, { title: [0, 40] }));
  const moved = (patches: Record<string, { start?: number; trackId?: string }>): boolean => {
    const edits = Object.entries(patches).map(([id, patch]): Edit => ({ op: 'updateClip', id, patch }));
    return joinsRow(p, applyEdits(p, edits), new Set(Object.keys(patches)));
  };

  it('has changed places when it stands right behind another one', () => {
    expect(moved({ a: { start: 150 } })).toBe(true);
    expect(moved({ a: { start: 150 }, b: { start: 210 } })).toBe(true);
  });

  it('has as well when it was taken past another one, and does not touch it', () => {
    expect(moved({ a: { start: 170 } })).toBe(true);
    expect(moved({ b: { start: 160 } })).toBe(true);
  });

  it('has not when it was pulled away, or goes to another track', () => {
    expect(moved({ c: { start: 100 } })).toBe(false);
    expect(moved({ b: { start: 200 }, c: { start: 230 } })).toBe(false);
    expect(moved({ a: { start: 40, trackId: v2.id } })).toBe(false);
    expect(moved({ b: {} })).toBe(false);
  });
});
