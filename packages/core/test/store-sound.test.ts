/**
 * What the document holds of the sound: the settings of the whole project, how a track goes down
 * while somebody speaks, and the points of its volume line. What two people make of them at the same
 * moment, and that a project that uses none of it is written as it always was.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  DEFAULT_DUCK,
  DEFAULT_SETTINGS,
  ProjectStore,
  changeFrameRate,
  makeTrack,
  parseProjectFile,
  serializeProject,
  tracksOf,
} from '../src';
import type { ID, ProjectSettings, Track, TrackDuck, TrackKey } from '../src';
import {
  TRACK_KEYS,
  compound,
  fork,
  innerId,
  keysIn,
  mapOf,
  open,
  scene,
  sync,
} from './store-sequences-helpers';

const point = (t: number, v: number, e: TrackKey['e'] = 'linear'): TrackKey => ({ t, v, e });
const LINE = [point(0, 0), point(1.5, -12, 'easeInOut'), point(4, -3)];

/** Two people on one project with the scene. */
function pair(): { a: ProjectStore; b: ProjectStore; music: ID; voice: ID } {
  const { s: a, a1, a2 } = scene(10);
  return { a, b: fork(a, 20), music: a2.id, voice: a1.id };
}
const track = (s: ProjectStore, id: ID): Track => s.get().tracks[id];
const set = (s: ProjectStore, id: ID, patch: Partial<Track>): void =>
  s.commit([{ op: 'updateTrack', id, patch }]);
const duck = (s: ProjectStore, id: ID, patch: Partial<TrackDuck>): void =>
  set(s, id, { duck: { ...(track(s, id).duck ?? DEFAULT_DUCK), ...patch } });
const settings = (s: ProjectStore, patch: Partial<ProjectSettings>): void =>
  s.commit([{ op: 'settings', patch }]);

describe('the fields of the sound', () => {
  it('are what they are in every project from before while nobody has set them', () => {
    const s = open(1);
    s.initIfEmpty();
    expect(s.get().settings).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toMatchObject({ masterVolume: 0, limiter: true, ceiling: -1 });
    for (const t of [...Object.values(s.get().tracks), makeTrack('audio', 5)]) {
      expect(t).toMatchObject({ speech: false, duck: null, volumeKeys: null });
    }
  });

  it('are not written for a track that is added without them, on any timeline', () => {
    const { s, v1 } = scene();
    s.commit(compound(s.get(), ['v1a', 'v1b'], 'X'));
    s.commit([{ op: 'addTrack', track: { ...makeTrack('audio', 5), id: 'more' } }]);
    expect(keysIn(s, 'tracks').more).toEqual(TRACK_KEYS.slice().sort());
    expect(keysIn(s, 'seqTracks')[innerId('X', v1)]).toEqual([...TRACK_KEYS, 'seq'].sort());
    // Nor for saying again what holds already.
    set(s, 'more', { speech: false, duck: null, volumeKeys: null });
    expect(keysIn(s, 'tracks').more).toEqual(TRACK_KEYS.slice().sort());
  });

  it('stand beside one another when two people set them at the same moment', () => {
    const { a, b, music, voice } = pair();
    duck(a, music, { enabled: true });
    duck(b, music, { amount: -18 });
    set(a, voice, { speech: true });
    set(b, music, { speech: true });
    settings(a, { masterVolume: 4 });
    settings(b, { ceiling: -2, limiter: false, loudnessTarget: 'podcast' });
    sync(a, b);
    for (const s of [a, b]) {
      expect(track(s, music).duck).toEqual({ ...DEFAULT_DUCK, enabled: true, amount: -18 });
      expect([track(s, voice).speech, track(s, music).speech]).toEqual([true, true]);
      expect(s.get().settings).toMatchObject({
        masterVolume: 4,
        ceiling: -2,
        limiter: false,
        loudnessTarget: 'podcast',
      });
    }
    // Each takes back what is their own and nothing else.
    a.undo();
    sync(a, b);
    expect(b.get().settings).toMatchObject({ masterVolume: 0, ceiling: -2 });
    b.undo();
    b.undo();
    b.undo();
    sync(a, b);
    expect(track(a, music).duck).toEqual({ ...DEFAULT_DUCK, enabled: true });
  });

  it('has the points of one of two people who draw on one line at the same moment, and whole', () => {
    const { a, b, music } = pair();
    const mine = [point(0, -6)];
    set(a, music, { volumeKeys: LINE });
    set(b, music, { volumeKeys: mine, volume: -4 });
    sync(a, b);
    expect(track(a, music)).toEqual(track(b, music));
    expect([LINE, mine]).toContainEqual(track(a, music).volumeKeys);
    // The fader and the points are two things: both are written, whoever wins the line.
    expect(track(a, music).volume).toBe(-4);
  });

  it('keeps the points where they are when the frame rate changes and changes back', () => {
    const { a, music } = pair();
    set(a, music, { volumeKeys: LINE });
    a.commit(changeFrameRate(a.get(), 60, 1));
    expect(track(a, music).volumeKeys).toEqual(LINE);
    a.undo();
    expect(track(a, music).volumeKeys).toEqual(LINE);
  });
});

describe('points of a track that somebody else wrote', () => {
  /** What is read of `written` as the points of a track. */
  function read(written: unknown): TrackKey[] | null {
    const s = open(1);
    s.initIfEmpty();
    const { id } = tracksOf(s.get()).audio[0];
    mapOf(s, 'tracks').get(id)!.set('volumeKeys', written);
    return track(s, id).volumeKeys;
  }

  it('are brought into order and into their ranges, and of two at one time the later stays', () => {
    expect(read([point(4, 1), point(2, -90), point(-3, 99)])).toEqual([
      point(0, 24),
      point(2, -60),
      point(4, 1),
    ]);
    expect(read([point(1, -1), point(2, -2), point(1, -3), point(1, -4)])).toEqual([
      point(1, -4),
      point(2, -2),
    ]);
    expect(read([{ t: 1, v: 2, e: 'sudden', more: 1 }])).toEqual([point(1, 2)]);
    expect(read([{ t: 2e9, v: 0, e: 'hold' }])).toEqual([point(1e6, 0, 'hold')]);
  });

  it('are none where there is nothing to read', () => {
    for (const nothing of [
      [],
      null,
      'x',
      7,
      {},
      [null, 3, 'x', {}, { t: 1 }, { t: NaN, v: 1, e: 'linear' }],
    ]) {
      expect(read(nothing), JSON.stringify(nothing)).toBeNull();
    }
  });

  it('are no more than anybody draws', () => {
    const many = Array.from({ length: 10_050 }, (_, i) => point(i, 0));
    expect(read(many)).toHaveLength(10_000);
  });

  it('are the same list from one reading to the next while nothing had to be repaired', () => {
    const { a, music } = pair();
    set(a, music, { volumeKeys: LINE });
    const before = track(a, music).volumeKeys;
    set(a, music, { volume: -3 });
    expect(track(a, music).volumeKeys).toBe(before);
  });
});

describe('settings of the sound that somebody else wrote', () => {
  it('are brought into their ranges, and what is no value at all is the default', () => {
    const s = open(1);
    s.initIfEmpty();
    const { id } = tracksOf(s.get()).audio[0];
    const y = s.doc.getMap('settings');
    const t = mapOf(s, 'tracks').get(id)!;
    s.doc.transact(() => {
      y.set('masterVolume', 1e39);
      y.set('ceiling', 5);
      y.set('limiter', 'no');
      y.set('loudnessTarget', 7);
      t.set('speech', 1);
      t.set('duck', { enabled: true, amount: 6, down: 0, up: 1e9, more: 1 });
    });
    expect(s.get().settings).toMatchObject({
      masterVolume: 24,
      ceiling: 0,
      limiter: true,
      loudnessTarget: 'youtube',
    });
    expect(track(s, id).speech).toBe(false);
    expect(track(s, id).duck).toEqual({ enabled: true, amount: 0, down: 0.02, up: 10 });
  });
});

describe('a project file', () => {
  it('says nothing of the sound while nobody has set it, on any timeline', () => {
    const { s } = scene();
    s.commit(compound(s.get(), ['v1a', 'v1b'], 'X'));
    const file = JSON.parse(serializeProject(s.root())).project;
    const tracks = [...Object.values(file.tracks), ...Object.values(file.sequences.X.tracks)] as object[];
    expect(tracks.length).toBeGreaterThan(4);
    for (const t of tracks) expect(Object.keys(t).sort()).toEqual(['id', ...TRACK_KEYS].sort());
    for (const key of ['masterVolume', 'limiter', 'ceiling', 'loudnessTarget'])
      expect(file.settings).not.toHaveProperty(key);
    expect(parseProjectFile(serializeProject(s.root()))).toEqual(s.root());
  });

  it('gives back every one of them that is set, also from a document written over another', () => {
    const { s, a1, a2, v1 } = scene();
    s.commit(compound(s.get(), ['v1a', 'v1b'], 'X'));
    settings(s, { masterVolume: -3, limiter: false, ceiling: -2, loudnessTarget: 'podcast' });
    set(s, a1.id, { speech: true });
    set(s, a2.id, { volumeKeys: LINE });
    duck(s, a2.id, { enabled: true, up: 2 });
    set(s, innerId('X', v1), { speech: true, volumeKeys: LINE });
    const back = parseProjectFile(serializeProject(s.root()))!;
    expect(back).toEqual(s.root());
    const other = open(2);
    other.initIfEmpty();
    other.replaceAll(back);
    expect(other.root()).toEqual(s.root());
    expect(Y.encodeStateAsUpdate(other.doc).length).toBeGreaterThan(0);
  });
});
