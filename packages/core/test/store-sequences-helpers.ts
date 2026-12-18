import { expect } from 'vitest';
import * as Y from 'yjs';
import { MAIN, ProjectStore, clipEnd, framesToSeconds, makeClip, makeTrack, tracksOf } from '../src';
import type { Clip, Edit, ID, Project, Track } from '../src';

/** A store on a document of its own, written under `client`, that starts with what `from` holds. */
export function open(client: number, from?: Uint8Array): ProjectStore {
  const doc = new Y.Doc();
  doc.clientID = client;
  if (from) Y.applyUpdate(doc, from, 'remote');
  return new ProjectStore(doc);
}

/** A store on a document of its own that starts with everything `s` has. */
export const fork = (s: ProjectStore, client: number): ProjectStore =>
  open(client, Y.encodeStateAsUpdate(s.doc));

/** Hand every store what every other one has. */
export function sync(...stores: ProjectStore[]): void {
  for (const from of stores) {
    const all = Y.encodeStateAsUpdate(from.doc);
    for (const to of stores) if (to !== from) Y.applyUpdate(to.doc, all, 'remote');
  }
}

/** What `work` writes to the document of `s`, as one update that stands on what `s` had before. */
export function written(s: ProjectStore, work: () => void): Uint8Array {
  const before = Y.encodeStateVector(s.doc);
  work();
  return Y.encodeStateAsUpdate(s.doc, before);
}

/** The keys of a track's map on the main timeline, in the order they are written in. */
export const TRACK_KEYS = [
  'kind',
  'name',
  'order',
  'muted',
  'solo',
  'locked',
  'hidden',
  'height',
  'volume',
  'pan',
  'eq',
  'compressor',
];

export const mapOf = (s: ProjectStore, name: string): Y.Map<Y.Map<unknown>> =>
  s.doc.getMap(name) as Y.Map<Y.Map<unknown>>;

/** The keys of each entry of a map of the document, sorted, by the id of the entry. */
export function keysIn(s: ProjectStore, name: string): Record<ID, string[]> {
  const out: Record<ID, string[]> = {};
  mapOf(s, name).forEach((entry, id) => {
    out[id] = entry instanceof Y.Map ? Array.from(entry.keys()).sort() : [];
  });
  return out;
}

/** The tracks of a small timeline, by the names used below. */
export interface Scene {
  v1: Track;
  v2: Track;
  a1: Track;
  a2: Track;
}

/**
 * A project to make compound clips in. On V1 `v1a` (0 to 30) and `v1b` (30 to 60), each linked to
 * its sound on A1, `a1a` and `a1b`; on V2 `v2a` (100 to 130); a marker at 12.
 */
export function scene(client = 10): { s: ProjectStore } & Scene {
  const s = open(client);
  s.initIfEmpty();
  const [v1, v2] = tracksOf(s.get()).video;
  const [a1, a2] = tracksOf(s.get()).audio;
  const clip = (id: ID, type: Clip['type'], track: Track, start: number, linkId: ID | null): Edit => ({
    op: 'addClip',
    clip: makeClip(type, track.id, { id, start, duration: 30, linkId, name: id }),
  });
  s.commit(
    [
      clip('v1a', 'video', v1, 0, 'La'),
      clip('a1a', 'audio', a1, 0, 'La'),
      clip('v1b', 'video', v1, 30, 'Lb'),
      clip('a1b', 'audio', a1, 30, 'Lb'),
      clip('v2a', 'video', v2, 100, null),
      { op: 'setMarker', marker: { id: 'beat', frame: 12, name: 'Beat', color: '#ef4444', note: '' } },
    ],
    { undoable: false },
  );
  return { s, v1, v2, a1, a2 };
}

/** The tracks of the scene as another store on the same project has them. */
export function sceneOf(s: ProjectStore): Scene {
  const [v1, v2] = tracksOf(s.root()).video;
  const [a1, a2] = tracksOf(s.root()).audio;
  return { v1, v2, a1, a2 };
}

/** The id of the track that the compound clip `seq` has for the clips of the outer track `outer`. */
export const innerId = (seq: ID, outer: Track): ID => `${seq}.${outer.id}`;
/** The ids of the picture and of the sound of the first compound clip made of `seq`. */
export const pictureOf = (seq: ID): ID => `${seq}.picture`;
export const soundOf = (seq: ID): ID => `${seq}.sound`;

/**
 * The edits that make a compound clip of the clips `ids` of the sequence that `p` shows, written
 * out the way the operation is to put them together: the entry, a track inside for each track that
 * has one of the clips, each clip given its track inside and nothing else, and a picture and a
 * sound over the frames the clips covered, on the lowest tracks the clips were on.
 */
export function compound(p: Project, ids: ID[], seq: ID, name = `Compound ${seq}`): Edit[] {
  const chosen = ids.map((id) => p.clips[id]);
  const start = Math.min(...chosen.map((c) => c.start));
  const end = Math.max(...chosen.map(clipEnd));
  const outer = Array.from(new Set(chosen.map((c) => c.trackId))).map((id) => p.tracks[id]);
  const edits: Edit[] = [{ op: 'addSequence', sequence: { id: seq, name, createdAt: 1000 } }];
  for (const t of outer) {
    edits.push({
      op: 'addTrack',
      track: { ...makeTrack(t.kind, t.order, t.name, seq), id: innerId(seq, t) },
    });
  }
  for (const c of chosen) {
    edits.push({ op: 'updateClip', id: c.id, patch: { trackId: innerId(seq, p.tracks[c.trackId]) } });
  }
  const lowest = (kind: Track['kind']): Track | undefined =>
    outer.filter((t) => t.kind === kind).sort((a, b) => a.order - b.order)[0];
  const both = !!lowest('video') && !!lowest('audio');
  const half = (id: ID, type: 'video' | 'audio', track: Track): Edit => ({
    op: 'addClip',
    clip: makeClip(type, track.id, {
      id,
      seqId: seq,
      start,
      duration: end - start,
      sourceIn: framesToSeconds(start, p.settings),
      linkId: both ? `${seq}.link` : null,
    }),
  });
  const video = lowest('video');
  const audio = lowest('audio');
  if (video) edits.push(half(pictureOf(seq), 'video', video));
  if (audio) edits.push(half(soundOf(seq), 'audio', audio));
  return edits;
}

/** The ids of the clips of a sequence of the project a store has, sorted. */
export const clipsIn = (s: ProjectStore, seq: ID): ID[] =>
  Object.keys(s.get().sequences[seq]?.clips ?? {}).sort();

/** The ids of the clips a store has that are shown nowhere, sorted. */
export const hidden = (s: ProjectStore): ID[] =>
  s
    .hiddenClips()
    .map((c) => c.id)
    .sort();

/**
 * What every snapshot of a store has to be: a view of the sequence looked at whose records are
 * that sequence's own objects, every sequence with tracks of its own and clips on those tracks,
 * and no clip both shown and hidden.
 */
export function wellFormed(s: ProjectStore): void {
  const p = s.get();
  expect(p.seq).toBe(s.looking());
  expect(p.tracks).toBe(p.sequences[p.seq].tracks);
  expect(p.clips).toBe(p.sequences[p.seq].clips);
  expect(p.markers).toBe(p.sequences[p.seq].markers);
  expect(s.root().seq).toBe(MAIN);
  expect(s.root().sequences).toBe(p.sequences);
  expect(s.root().tracks).toBe(p.sequences[MAIN].tracks);
  const tracks = new Set<ID>();
  const clips = new Set<ID>();
  for (const [id, q] of Object.entries(p.sequences)) {
    expect(q.id).toBe(id);
    for (const [key, t] of Object.entries(q.tracks)) {
      expect(t.id).toBe(key);
      expect(t.seq).toBe(id);
      expect(tracks.has(key)).toBe(false);
      tracks.add(key);
    }
    for (const [key, c] of Object.entries(q.clips)) {
      expect(c.id).toBe(key);
      expect(Object.hasOwn(q.tracks, c.trackId)).toBe(true);
      expect(clips.has(key)).toBe(false);
      clips.add(key);
    }
    if (id !== MAIN) expect(q.markers).toEqual({});
  }
  for (const c of s.hiddenClips()) {
    expect(clips.has(c.id)).toBe(false);
    expect(tracks.has(c.trackId)).toBe(false);
  }
}

/** Every store has the same project and the same hidden clips, and each of them is well-formed. */
export function agree(...stores: ProjectStore[]): void {
  const [first, ...rest] = stores;
  wellFormed(first);
  for (const s of rest) {
    wellFormed(s);
    expect(s.root()).toEqual(first.root());
    expect(hidden(s)).toEqual(hidden(first));
    expect(s.doc.getMap('meta').get('schema')).toBe(first.doc.getMap('meta').get('schema'));
  }
  // A store that opens the document only now reads the same as the ones that followed every change.
  const late = new ProjectStore(first.doc);
  expect(late.root()).toEqual(first.root());
  expect(hidden(late)).toEqual(hidden(first));
  late.destroy();
}

/**
 * Two people each do something at the same moment, neither knowing of the other. Both stores have
 * the same document when this is called. Returns the two of them and three more that only listen:
 * one that hears of `a` first, one that hears of `b` first, and one that joins when all is over.
 */
export function race(
  a: ProjectStore,
  b: ProjectStore,
  byA: (s: ProjectStore) => void,
  byB: (s: ProjectStore) => void,
): ProjectStore[] {
  const aFirst = fork(a, 901);
  const bFirst = fork(a, 902);
  const fromA = written(a, () => byA(a));
  const fromB = written(b, () => byB(b));
  Y.applyUpdate(b.doc, fromA, 'remote');
  Y.applyUpdate(a.doc, fromB, 'remote');
  Y.applyUpdate(aFirst.doc, fromA, 'remote');
  Y.applyUpdate(aFirst.doc, fromB, 'remote');
  Y.applyUpdate(bFirst.doc, fromB, 'remote');
  Y.applyUpdate(bFirst.doc, fromA, 'remote');
  return [a, b, aFirst, bFirst, fork(a, 903)];
}
