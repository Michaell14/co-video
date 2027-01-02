/** Who speaks where nobody has said so: what listening adds to the guess. */
import { describe, expect, it } from 'vitest';
import { duckPress, nobodyOn, speechGuess, spokenShare } from '../src';
import type { Asset, ID, Project, Spans, Track } from '../src';
import { MEDIA, clip, put, stage } from './compound-helpers';

const asset = (id: ID): Asset => ({ ...MEDIA, id, name: `${id}.wav` }) as Asset;

/** Shots with the sound of a street on `a1`, a voice that was recorded apart on `a2`, a song on `a3`. */
function film(set: Record<ID, Partial<Track>> = {}): Project {
  const p = put(
    stage({ a3: { kind: 'audio', order: 2 }, ...set }),
    clip('pic', 'video', 'v1', 0, 300, { linkId: 'pair' }),
    clip('street', 'audio', 'a1', 0, 300, { linkId: 'pair', assetId: 'street' }),
    clip('memo', 'audio', 'a2', 0, 300, { assetId: 'memo' }),
    clip('song', 'audio', 'a3', 0, 300, { assetId: 'song' }),
  );
  return { ...p, assets: { ...p.assets, street: asset('street'), memo: asset('memo'), song: asset('song') } };
}
const heard = (spans: Record<ID, Spans>) => ({ known: (id: ID) => spans[id] ?? null });
/** The voice stops for breath, and the song goes on from its beginning to its end. */
const ALL = heard({
  street: [],
  memo: [
    [1, 4],
    [6, 9],
  ],
  song: [[0, 10]],
});

describe('who speaks, where the sound of the shots was taken for the voice', () => {
  it('is the one somebody is heard on, and not the song', () => {
    expect(speechGuess(film(), 'a3')).toEqual(['a1']);
    expect(speechGuess(film(), 'a3', ALL)).toEqual(['a2']);
    expect(speechGuess(film(), '', ALL)).toEqual(['a2']);
    // Also where the music goes down already, however little of a voice is heard in it.
    const soft = heard({ street: [], memo: [[1, 9]], song: [[2, 3]] });
    expect(speechGuess(film(), '', soft)).toEqual(['a2']);
  });

  it('stays what it was while it is not known, where somebody is heard there, and where it was said', () => {
    expect(speechGuess(film(), '', heard({ memo: [[1, 4]] }))).toEqual(['a1']);
    expect(speechGuess(film(), '', heard({ street: [[1, 3]], memo: [[1, 4]] }))).toEqual(['a1']);
    expect(speechGuess(film({ a1: { speech: true } }), '', ALL)).toEqual(['a1']);
    expect(speechGuess(film(), '', heard({ street: [], memo: [], song: [] }))).toEqual(['a1']);
  });

  it('decides what the press does on the music and on the voice', () => {
    expect(duckPress(film(), 'a3', ALL)).toEqual({ duck: ['a3'], speech: ['a2'] });
    expect(duckPress(film(), 'a2', ALL)).toEqual({ duck: ['a1', 'a3'], speech: ['a2'] });
  });

  it('counts only what is heard of a file on the timeline', () => {
    const p = film();
    const late = heard({ street: [], memo: [[11, 20]], song: [] });
    expect(spokenShare(p, 'a2', late)).toBe(0);
    expect(nobodyOn(p, ['a1', 'a2'], late)).toBe(true);
    expect(spokenShare(p, 'a2', heard({}))).toBeNull();
    expect(nobodyOn(p, ['a2'], heard({}))).toBe(false);
  });
});
