/** What becomes of the clips that lie across the frame something is put in at. */
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  clipEnd,
  clipsOnTrack,
  freezeFrame,
  insertedInto,
  makeClip,
  makeTrack,
  openGap,
  sourceTimeAt,
} from '../src';
import type { Clip, ClipType, Edit, ID, Project } from '../src';
import { fixture, overlaps } from './helpers';

/** A clip as `name, track, start, end`, and what it is linked by. */
type Row = [name: string, trackId: ID, start: number, end: number, link?: string];

const TRACKS = { v1: 'video', v2: 'video', v3: 'video', a1: 'audio', a2: 'audio', a3: 'audio' } as const;
const typeOf = (name: string, trackId: ID): ClipType => {
  if (name === 'title') return 'text';
  if (name === 'still') return 'image';
  if (name === 'layer') return 'adjustment';
  return trackId[0] === 'a' ? 'audio' : 'video';
};

function film(...rows: Row[]): Project {
  const orders = { video: 0, audio: 0 };
  return applyEdits(fixture().p, [
    ...Object.entries(TRACKS).map(([id, kind]): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack(kind, 10 + orders[kind]++), id },
    })),
    ...rows.map(([id, trackId, start, end, link]): Edit => {
      const init = { id, name: id, assetId: 'asset1', start, duration: end - start, sourceIn: start / 30 };
      return {
        op: 'addClip',
        clip: makeClip(typeOf(id, trackId), trackId, { ...init, linkId: link ?? null }),
      };
    }),
  ]);
}

const row = (p: Project, trackId: ID): string[] =>
  clipsOnTrack(p, trackId).map((c) => `${c.name} ${c.start}-${clipEnd(c)}`);

/** Room for 60 frames at `frame`, for something on `onto`, on all of the tracks but those `without`. */
function open(p: Project, frame: number, onto: ID[], without: ID[] = []): Project {
  const tracks = Object.keys(TRACKS).filter((id) => !without.includes(id));
  const after = applyEdits(p, openGap(p, tracks, frame, 60, onto));
  expect(overlaps(after)).toEqual([]);
  const frames = (q: Project) => Object.values(q.clips).reduce((sum, c) => sum + c.duration, 0);
  expect(frames(after)).toBe(frames(p));
  return after;
}

/** Two shots with their sound, cut at frame 120. */
const shots: Row[] = [
  ['one', 'v1', 0, 120, '1'],
  ['one-s', 'a1', 0, 120, '1'],
  ['two', 'v1', 120, 240, '2'],
  ['two-s', 'a1', 120, 240, '2'],
];

describe('room for something that is put in', () => {
  it('leaves everything whole that lies across a cut and is linked to nothing that is cut or moves', () => {
    const p = film(
      ...shots,
      ['title', 'v2', 100, 160],
      ['layer', 'v3', 0, 240],
      ['music', 'a2', 0, 240],
      ['noise', 'a3', 110, 130],
    );
    const after = open(p, 120, ['v1']);
    for (const id of ['title', 'layer', 'music', 'noise']) expect(after.clips[id]).toBe(p.clips[id]);
    expect(row(after, 'v1')).toEqual(['one 0-120', 'two 180-300']);
    expect(row(after, 'a1')).toEqual(['one-s 0-120', 'two-s 180-300']);
  });

  it('moves what comes after a clip that stayed, which can only get further away from it', () => {
    const p = film(...shots, ['music', 'a2', 0, 200], ['next', 'a2', 200, 300], ['still', 'v2', 200, 300]);
    const after = open(p, 60, ['v1']);
    expect(row(after, 'a2')).toEqual(['music 0-200', 'next 260-360']);
    expect(row(after, 'v2')).toEqual(['still 260-360']);
  });

  it('cuts a pair that is in the way, both halves at the same frame and in sync', () => {
    const p = film(...shots, ['music', 'a2', 0, 240]);
    const after = open(p, 60, ['v1']);
    expect(row(after, 'v1')).toEqual(['one 0-60', 'one 120-180', 'two 180-300']);
    expect(row(after, 'a1')).toEqual(['one-s 0-60', 'one-s 120-180', 'two-s 180-300']);
    expect(row(after, 'a2')).toEqual(['music 0-240']);
    const [, picture] = clipsOnTrack(after, 'v1');
    const [, sound] = clipsOnTrack(after, 'a1');
    expect(picture.linkId).toBe(sound.linkId);
    expect(picture.linkId).not.toBe('1');
    expect(sourceTimeAt(picture, 0, after)).toBeCloseTo(sourceTimeAt(sound, 0, after), 6);
  });

  it('cuts what lies on the track that is laid down on, whatever it is', () => {
    const p = film(...shots, ['title', 'v2', 100, 160], ['music', 'a2', 0, 240]);
    const after = open(p, 120, ['v2', 'a2']);
    expect(row(after, 'v2')).toEqual(['title 100-120', 'title 180-220']);
    expect(row(after, 'a2')).toEqual(['music 0-120', 'music 180-300']);
  });

  it('leaves a pair whole that lies across with both halves on other tracks', () => {
    const p = film(...shots, ['over', 'v2', 90, 150, '3'], ['over-s', 'a2', 90, 150, '3']);
    const after = open(p, 120, ['v1']);
    expect(after.clips.over).toBe(p.clips.over);
    expect(after.clips['over-s']).toBe(p.clips['over-s']);
    // One half of it is in the way: then both are cut.
    const parted = open(p, 120, ['v2']);
    expect(row(parted, 'v2')).toEqual(['over 90-120', 'over 180-210']);
    expect(row(parted, 'a2')).toEqual(['over-s 90-120', 'over-s 180-210']);
  });

  it('takes a sound along that begins before its picture, and leaves one that runs on after its own', () => {
    const [one, , two] = shots;
    const early = open(film(one, ['one-s', 'a1', 0, 100, '1'], two, ['two-s', 'a1', 100, 240, '2']), 120, [
      'v1',
    ]);
    expect(row(early, 'a1')).toEqual(['one-s 0-100', 'two-s 100-120', 'two-s 180-300']);
    expect(early.clips['two-s'].linkId).toBeNull();
    const late = open(film(one, ['one-s', 'a1', 0, 140, '1'], two, ['two-s', 'a1', 140, 240, '2']), 120, [
      'v1',
    ]);
    // Its picture is before the cut and does not move, so neither does the sound.
    expect(row(late, 'a1')).toEqual(['one-s 0-140', 'two-s 200-300']);
    expect(late.clips['one-s'].linkId).toBe('1');
  });

  it('cuts nothing on account of a partner on a track that does not take part', () => {
    const p = film(...shots, ['over', 'v2', 90, 150, '3'], ['over-s', 'a2', 130, 180, '3']);
    // The sound would move on, so the picture that lies across goes along with it.
    expect(row(open(p, 120, ['v1']), 'v2')).toEqual(['over 90-120', 'over 180-210']);
    // On a track that is left out it stays, and the picture with it.
    const after = open(p, 120, ['v1'], ['a2']);
    expect(after.clips.over).toBe(p.clips.over);
    expect(after.clips['over-s']).toBe(p.clips['over-s']);
  });

  it('says what it would cut and what moves on', () => {
    const p = film(...shots, ['music', 'a2', 0, 240]);
    const names = (list: Clip[]) => list.map((c) => c.name).sort();
    const { cut, behind } = insertedInto(p, Object.keys(TRACKS), 60, ['v1']);
    expect([names(cut), names(behind)]).toEqual([
      ['one', 'one-s'],
      ['two', 'two-s'],
    ]);
  });

  it('is made the same way for a frame that is held', () => {
    const p = film(...shots, ['title', 'v2', 0, 240], ['music', 'a2', 0, 240]);
    const r = freezeFrame(p, 'one', 60, 30);
    const after = applyEdits(p, r.edits);
    expect(row(after, 'v1')).toEqual(['one 0-60', 'one 60-90', 'one 90-150', 'two 150-270']);
    expect(row(after, 'a1')).toEqual(['one-s 0-60', 'one-s 90-150', 'two-s 150-270']);
    expect(after.clips.title).toBe(p.clips.title);
    expect(after.clips.music).toBe(p.clips.music);
  });
});
