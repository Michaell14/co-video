import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ASSET_DEFAULTS,
  BASE_SCHEMA,
  type Asset,
  type Beats,
  ProjectStore,
  barsFrom,
  beatsInBar,
  countedBeats,
  doubleBeats,
  fileSchema,
  halfBeats,
  readBeats,
  tempoOf,
} from '../src';

/** So many beats at a tempo, the first of a bar every `inBar`, from the beat `one` on. */
const song = (bpm: number, count: number, { from = 370, inBar = 4, one = 0 } = {}): Beats => ({
  at: Array.from({ length: count }, (_, k) => Math.round(from + (k * 60_000) / bpm)),
  ones: Array.from({ length: count }, (_, k) => k).filter((k) => k >= one && (k - one) % inBar === 0),
});
const steps = ({ at }: Beats): number[] => at.slice(1).map((ms, k) => ms - at[k]);

describe('the beats of a song', () => {
  it('tells how fast they go', () => {
    expect(tempoOf(song(121.7, 300)).bpm).toBeCloseTo(121.7, 1);
    expect(tempoOf(song(121.7, 300)).steady).toBe(true);
    const quicker = song(90, 40);
    const two = { at: [...quicker.at, ...song(120, 40, { from: quicker.at[39] + 500 }).at], ones: [] };
    expect(tempoOf(two).steady).toBe(false);
    expect(tempoOf({ at: [], ones: [] })).toEqual({ bpm: 0, steady: false });
  });

  it('makes twice as many, and half of them again are the ones there were', () => {
    const slow = song(75, 64);
    const quick = doubleBeats(slow);
    expect(tempoOf(quick).bpm).toBeCloseTo(150, 0);
    expect(quick.ones.map((k) => quick.at[k])).toEqual(slow.ones.map((k) => slow.at[k]));
    expect(halfBeats(quick)).toEqual(slow);
  });

  it('keeps the beats that begin a bar when it makes half as many, and the other half when asked', () => {
    // The first beat that was found is the last of a bar.
    const quick = song(160, 65, { one: 1 });
    const slow = halfBeats(quick);
    expect(tempoOf(slow).bpm).toBeCloseTo(80, 0);
    expect(slow.at).toEqual(quick.at.filter((_, k) => k % 2 === 1));
    expect(slow.ones.map((k) => slow.at[k])).toEqual(quick.ones.map((k) => quick.at[k]));
    const other = halfBeats(quick, true);
    expect(other.at).toEqual(quick.at.filter((_, k) => k % 2 === 0));
    expect(other.ones).toEqual([]);
  });

  it('puts no beat into a pause, and counts anew after it', () => {
    const before = song(120, 17);
    const rest = song(120, 16, { from: before.at[16] + 5230 });
    const both = { at: [...before.at, ...rest.at], ones: [] };
    expect(Math.max(...steps(doubleBeats(both)))).toBe(5230);
    expect(halfBeats(both).at).toContain(rest.at[0]);
    expect(halfBeats(both).at).toHaveLength(9 + 8);
    const bars = barsFrom(both, before.at[2] + 30);
    expect(bars.ones).toEqual([2, 6, 10, 14, 17, 21, 25, 29]);
  });

  it('begins the bars where somebody says', () => {
    const { ones } = barsFrom(song(100, 20), 370 + 600 * 6 - 40, 3);
    expect(ones).toEqual([0, 3, 6, 9, 12, 15, 18]);
    expect(beatsInBar({ at: [], ones })).toBe(3);
    expect(beatsInBar({ at: [], ones: [] })).toBe(4);
  });

  it('counts every second and fourth beat from the beginning of the bars', () => {
    const where = (list: boolean[]): number[] => list.flatMap((on, k) => (on ? [k] : []));
    const beats = song(120, 20, { one: 3 });
    expect(where(countedBeats(beats, 1))).toHaveLength(20);
    expect(where(countedBeats(beats, 2))).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
    expect(where(countedBeats(beats, 4))).toEqual([3, 7, 11, 15, 19]);
    expect(where(countedBeats(beats, 8))).toEqual([3, 11, 19]);
    expect(where(countedBeats({ ...beats, ones: [] }, 4))).toEqual([0, 4, 8, 12, 16]);
    // A bar with two beats too many does not put all that follow out of place.
    expect(where(countedBeats({ ...beats, ones: [0, 4, 10, 14, 18] }, 4))).toEqual([0, 4, 8, 10, 14, 18]);
    expect(where(countedBeats(song(180, 12, { inBar: 3 }), 4))).toEqual([0, 3, 6, 9]);
  });
});

describe('beats in a project', () => {
  const beats = song(120.3, 480);
  const file = (more: Partial<Asset> = {}): Asset => ({
    ...ASSET_DEFAULTS,
    id: 'song',
    name: 'song.mp3',
    kind: 'audio',
    duration: 240,
    hasAudio: true,
    ...more,
  });
  const bytes = (s: ProjectStore): number => Y.encodeStateAsUpdate(s.doc).length;

  it('are there for everybody, cost 3 kB for four minutes, and keep no older build out', () => {
    const s = new ProjectStore(new Y.Doc());
    s.commit([{ op: 'addAsset', asset: file() }]);
    const without = bytes(s);
    s.commit([{ op: 'updateAsset', id: 'song', patch: { beats } }]);
    expect(s.get().assets.song.beats).toEqual(beats);
    expect(bytes(s) - without).toBeLessThan(3000);
    expect(fileSchema(s.get())).toBe(BASE_SCHEMA);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(s.doc));
    expect(new ProjectStore(other).get().assets.song.beats).toEqual(beats);
    s.undo();
    expect(s.get().assets.song).not.toHaveProperty('beats');
  });

  it('are none when they are taken away, or when somebody wrote what they cannot be', () => {
    const s = new ProjectStore(new Y.Doc());
    s.commit([{ op: 'addAsset', asset: file({ beats }) }]);
    s.commit([{ op: 'updateAsset', id: 'song', patch: { beats: { at: [], ones: [] } } }]);
    expect(s.get().assets.song).not.toHaveProperty('beats');
    for (const odd of [
      7,
      [],
      {},
      { at: 'x' },
      { at: [5, 5] },
      { at: [500, 100] },
      { at: [0.5, 700] },
      { at: [-1] },
    ])
      expect(readBeats(odd), JSON.stringify(odd)).toBeNull();
    expect(readBeats({ at: [0, 500, 1000], ones: [2, 1, 9, 'x'] })).toEqual({
      at: [0, 500, 1000],
      ones: [2],
    });
  });
});
