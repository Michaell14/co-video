import { expect } from 'vitest';
import {
  ASSET_DEFAULTS,
  MAIN,
  applyEdits,
  emptyProject,
  findClip,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  takeApart,
} from '../src';
import type {
  Asset,
  Clip,
  ClipType,
  Edit,
  ID,
  MadeCompound,
  Project,
  ProjectSettings,
  Refused,
  Sequence,
  TakenApart,
  Track,
  TrackKind,
} from '../src';

/** The moment the compound clips of these tests are made at. */
export const NOW = 1_700_000_000_000;

/** The frame rates the mapping is checked at, as [fpsNum, fpsDen]: 24, 25, 29.97, 30 and 60. */
export const RATES: readonly (readonly [number, number])[] = [
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [60, 1],
];

/** A track whose id says which it is. */
export const track = (id: ID, kind: TrackKind, order: number, init: Partial<Track> = {}): Track => ({
  ...makeTrack(kind, order),
  id,
  ...init,
});

/** Ten minutes of video with sound. */
export const MEDIA: Asset = {
  ...ASSET_DEFAULTS,
  id: 'asset1',
  name: 'take.mp4',
  kind: 'video',
  duration: 600,
  width: 1920,
  height: 1080,
  fps: 30,
  hasVideo: true,
  hasAudio: true,
};

/**
 * A project at 30 frames a second with three picture tracks, `v1` below `v2` below `v3`, two sound
 * tracks, `a1` and `a2`, and one media file. `tracks` changes or adds tracks by id.
 */
export function stage(
  tracks: Record<ID, Partial<Track>> = {},
  settings: Partial<ProjectSettings> = {},
): Project {
  const base: Track[] = [
    track('v1', 'video', 0),
    track('v2', 'video', 1),
    track('v3', 'video', 2),
    track('a1', 'audio', 0),
    track('a2', 'audio', 1),
  ];
  const edits: Edit[] = [{ op: 'addAsset', asset: MEDIA }];
  for (const t of base) edits.push({ op: 'addTrack', track: { ...t, ...tracks[t.id] } });
  for (const [id, init] of Object.entries(tracks)) {
    if (!base.some((t) => t.id === id))
      edits.push({ op: 'addTrack', track: track(id, init.kind ?? 'video', init.order ?? 0, init) });
  }
  return applyEdits(emptyProject(settings), edits);
}

/** A clip whose id says which it is. Picture and sound clips show the media file. */
export function clip(
  id: ID,
  type: ClipType,
  trackId: ID,
  start: number,
  duration: number,
  init: Partial<Clip> = {},
): Clip {
  const media = type === 'video' || type === 'audio';
  return makeClip(type, trackId, { id, assetId: media ? MEDIA.id : null, start, duration, ...init });
}

/** `p` with these clips added. */
export const put = (p: Project, ...clips: Clip[]): Project =>
  applyEdits(
    p,
    clips.map((c): Edit => ({ op: 'addClip', clip: c })),
  );

/** The sentence an operation was refused with. Fails when it was not refused. */
export function refusal(r: object): string {
  if (!isRefused(r)) throw new Error('expected a refusal');
  expect(r.edits).toEqual([]);
  return r.refused;
}

/** The result of an operation that must not have been refused. */
export function done<T extends object>(r: T | Refused): T {
  if (isRefused(r)) throw new Error(`refused: ${r.refused}`);
  return r;
}

export interface Made extends MadeCompound {
  /** The project with the compound clip made. */
  q: Project;
  /** Its picture and its sound, where it has them. */
  pic: Clip | undefined;
  snd: Clip | undefined;
}

/** Make a compound clip of `ids` in `p`, which must go through. */
export function make(p: Project, ids: ID[], name?: string): Made {
  const r = done(makeCompound(p, ids, { now: NOW, name }));
  const q = applyEdits(p, r.edits);
  const halves = r.created.map((id) => q.clips[id]);
  return {
    ...r,
    q,
    pic: halves.find((c) => c.type === 'video'),
    snd: halves.find((c) => c.type === 'audio'),
  };
}

/** Take the compound clip `clipId` of `p` apart, which must go through. */
export function apart(p: Project, clipId: ID): TakenApart & { q: Project } {
  const r = done(takeApart(p, clipId));
  return { ...r, q: applyEdits(p, r.edits) };
}

/** The three records of a project and those of the sequence it shows are the same objects. */
export function wellFormed(p: Project): void {
  const shown = p.sequences[p.seq];
  expect(shown).toBeDefined();
  expect(p.tracks).toBe(shown.tracks);
  expect(p.clips).toBe(shown.clips);
  expect(p.markers).toBe(shown.markers);
  for (const [id, s] of Object.entries(p.sequences)) {
    expect(s.id).toBe(id);
    for (const t of Object.values(s.tracks)) expect(t.seq).toBe(id);
    // Every clip is in the sequence of its track, and nowhere else.
    for (const c of Object.values(s.clips)) {
      expect(Object.hasOwn(s.tracks, c.trackId), `${c.id} on ${c.trackId} in ${id}`).toBe(true);
      expect(findClip(p, c.id)?.clip).toBe(c);
    }
  }
}

/** The edits of one kind in a list. */
export const editsOf = <K extends Edit['op']>(edits: Edit[], op: K): Extract<Edit, { op: K }>[] =>
  edits.filter((e): e is Extract<Edit, { op: K }> => e.op === op);

/**
 * A project put together by hand, sequence by sequence, as no operation would make it: `holds`
 * says for each sequence which sequences its clips show, a picture clip for each on one track.
 * Every sequence also has an ordinary clip, unless `bare` names it.
 */
export function graph(holds: Record<ID, readonly ID[]>, bare: readonly ID[] = []): Project {
  const sequences: Record<ID, Sequence> = {};
  for (const [id, shown] of Object.entries({ [MAIN]: [], ...holds })) {
    const t = { ...makeTrack('video', 0, undefined, id), id: `track:${id}` };
    const clips: Record<ID, Clip> = {};
    shown.forEach((seqId, i) => {
      const cid = `${id}>${seqId}`;
      clips[cid] = makeClip('video', t.id, { id: cid, seqId, start: i * 100, duration: 100 });
    });
    if (!bare.includes(id)) {
      const own = makeClip('video', t.id, {
        id: `own:${id}`,
        assetId: MEDIA.id,
        start: shown.length * 100,
        duration: 100,
      });
      clips[own.id] = own;
    }
    sequences[id] = { id, name: id, createdAt: 0, tracks: { [t.id]: t }, clips, markers: {} };
  }
  const main = sequences[MAIN];
  return {
    ...emptyProject(),
    assets: { [MEDIA.id]: MEDIA },
    tracks: main.tracks,
    clips: main.clips,
    markers: main.markers,
    sequences,
  };
}

/** `MAIN` holds 's1', which holds 's2', and so on down to `s<n>`. */
export function ladder(n: number): Project {
  const holds: Record<ID, ID[]> = { [MAIN]: n > 0 ? ['s1'] : [] };
  for (let i = 1; i <= n; i++) holds[`s${i}`] = i < n ? [`s${i + 1}`] : [];
  return graph(holds);
}

/** Numbers from 0 up to 1 that are the same on every run. */
export function random(seed: number): () => number {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
