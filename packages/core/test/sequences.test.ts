import { describe, expect, it } from 'vitest';
import {
  COMPOUND_COLOR,
  DEFAULT_SETTINGS,
  MAIN,
  MAX_NEST,
  above,
  addAssetToTimeline,
  addGenerator,
  addTrack,
  applyEdits,
  below,
  clipsOnTrack,
  derivedId,
  emptyProject,
  everyClip,
  everySequence,
  findClip,
  framesToSeconds,
  innerFrameAt,
  instanceState,
  instancesOf,
  isCompound,
  makeClip,
  makeTrack,
  mediaExtent,
  nestRefusal,
  newId,
  pasteClips,
  projectOf,
  reaches,
  rollEdit,
  rootOf,
  secondsToFrame,
  separateClips,
  sequenceEnd,
  sequenceOf,
  sequenceSpan,
  slipClips,
  sourceTimeAt,
  timelineStart,
  trackFor,
  tracksOf,
  trimClips,
  trimRange,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project, Sequence, Track } from '../src';
import { FRAME_RATES, atRate, fixture, random, type Fixture } from './helpers';

const A = 'seqA';

/** The three records of a project and those of the sequence it shows are the same objects. */
function wellFormed(p: Project): void {
  const shown = p.sequences[p.seq];
  expect(shown).toBeDefined();
  expect(shown.id).toBe(p.seq);
  expect(p.tracks).toBe(shown.tracks);
  expect(p.clips).toBe(shown.clips);
  expect(p.markers).toBe(shown.markers);
  expect(p.sequences[MAIN]).toBeDefined();
  for (const [id, s] of Object.entries(p.sequences)) {
    expect(s.id).toBe(id);
    for (const t of Object.values(s.tracks)) expect(t.seq).toBe(id);
  }
}

/** Every object in `value`, frozen: an edit that wrote to what it was given would throw. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) frozen(v);
  }
  return value;
}

interface Nested extends Fixture {
  /** The tracks of the compound clip's sequence. */
  av: Track;
  aa: Track;
  /** The two halves of the compound clip on the main timeline. */
  pic: Clip;
  snd: Clip;
}

/**
 * `fixture()` with one compound clip, made the way the edits of an operation would make it. Its
 * sequence has a picture track with two shots, 100 to 160 and 160 to 220, and a sound track with
 * the sound of the first. Its halves lie on V1 and A1 over the same frames, 100 to 220, and an
 * ordinary clip lies on V2.
 */
function nested(base: Fixture = fixture()): Nested {
  const av = { ...makeTrack('video', 0, undefined, A), id: 'av' };
  const aa = { ...makeTrack('audio', 0, undefined, A), id: 'aa' };
  const half = {
    seqId: A,
    start: 100,
    duration: 120,
    sourceIn: framesToSeconds(100, base.p.settings),
    linkId: 'halves',
  };
  const pic = makeClip('video', base.v1.id, { id: 'pic', ...half });
  const snd = makeClip('audio', base.a1.id, { id: 'snd', ...half });
  const take = { assetId: 'asset1', start: 100, duration: 60, linkId: 'take' };
  const p = applyEdits(base.p, [
    { op: 'addSequence', sequence: { id: A, name: 'Compound 1', createdAt: 1000 } },
    { op: 'addTrack', track: av },
    { op: 'addTrack', track: aa },
    { op: 'addClip', clip: makeClip('video', av.id, { id: 'shot1', ...take }) },
    { op: 'addClip', clip: makeClip('audio', aa.id, { id: 'sound1', ...take }) },
    {
      op: 'addClip',
      clip: makeClip('video', av.id, {
        id: 'shot2',
        assetId: 'asset1',
        start: 160,
        duration: 60,
        sourceIn: 5,
      }),
    },
    { op: 'addClip', clip: pic },
    { op: 'addClip', clip: snd },
    {
      op: 'addClip',
      clip: makeClip('video', base.v2.id, { id: 'plain', assetId: 'asset1', start: 0, duration: 50 }),
    },
  ]);
  return { ...base, p, av, aa, pic, snd };
}

/**
 * A project put together by hand, sequence by sequence, as no operation would make it: `holds`
 * says for each sequence which sequences its clips show, one clip for each on one track. Every
 * sequence also has an ordinary clip, unless `bare` names it.
 */
function graph(holds: Record<ID, readonly ID[]>, bare: readonly ID[] = []): Project {
  const sequences: Record<ID, Sequence> = {};
  for (const [id, shown] of Object.entries({ [MAIN]: [], ...holds })) {
    const track = { ...makeTrack('video', 0, undefined, id), id: `track:${id}` };
    const clips: Record<ID, Clip> = {};
    shown.forEach((seqId, i) => {
      // The second clip of a sequence that shows the same one is `a>b#2`.
      const nth = shown.slice(0, i).filter((s) => s === seqId).length + 1;
      const cid = nth > 1 ? `${id}>${seqId}#${nth}` : `${id}>${seqId}`;
      clips[cid] = makeClip('video', track.id, { id: cid, seqId, start: i * 100, duration: 100 });
    });
    if (!bare.includes(id)) {
      const own = makeClip('video', track.id, { id: `own:${id}`, start: shown.length * 100, duration: 100 });
      clips[own.id] = own;
    }
    sequences[id] = { id, name: id, createdAt: 0, tracks: { [track.id]: track }, clips, markers: {} };
  }
  const main = sequences[MAIN];
  return { ...emptyProject(), tracks: main.tracks, clips: main.clips, markers: main.markers, sequences };
}

/** `MAIN` holds 's1', which holds 's2', and so on down to `s<n>`. */
function ladder(n: number): Project {
  const holds: Record<ID, ID[]> = { [MAIN]: ['s1'] };
  for (let i = 1; i <= n; i++) holds[`s${i}`] = i < n ? [`s${i + 1}`] : [];
  return graph(holds);
}

describe('a project and its sequences', () => {
  it('is, when new, a view of its main timeline with nothing in it', () => {
    for (const p of [emptyProject(), projectOf({})]) {
      wellFormed(p);
      expect(p.seq).toBe(MAIN);
      expect(Object.keys(p.sequences)).toEqual([MAIN]);
      expect(p.tracks).toEqual({});
      expect(p.clips).toEqual({});
      expect(p.markers).toEqual({});
      expect(p.settings).toEqual(DEFAULT_SETTINGS);
    }
    expect(emptyProject({ width: 640 }).settings).toEqual({ ...DEFAULT_SETTINGS, width: 640 });
    // Two projects share nothing that an edit could write to.
    expect(emptyProject().tracks).not.toBe(emptyProject().tracks);
    expect(emptyProject().settings).not.toBe(DEFAULT_SETTINGS);
    expect(projectOf({}).settings).not.toBe(DEFAULT_SETTINGS);
  });

  it('is made of flat records as a view of the main timeline that has them', () => {
    const f = fixture();
    const clip = makeClip('video', f.v1.id, { start: 0, duration: 10 });
    const marker = { id: 'm', frame: 3, name: '', color: '#ef4444', note: '' };
    const parts = {
      settings: { ...DEFAULT_SETTINGS, name: 'Parts' },
      assets: f.p.assets,
      folders: { f1: { id: 'f1', name: 'Day 1', parentId: null } },
      tracks: f.p.tracks,
      clips: { [clip.id]: clip },
      markers: { m: marker },
    };
    const p = projectOf(parts);
    wellFormed(p);
    expect(p.seq).toBe(MAIN);
    for (const key of ['settings', 'assets', 'folders', 'tracks', 'clips', 'markers'] as const) {
      expect(p[key]).toBe(parts[key]);
    }
    expect(Object.keys(p).sort()).toEqual(
      ['assets', 'clips', 'folders', 'markers', 'seq', 'sequences', 'settings', 'tracks'].sort(),
    );
  });

  it('has the constants the feature goes by', () => {
    expect(MAIN).toBe('main');
    expect(MAX_NEST).toBe(4);
    expect(COMPOUND_COLOR).toBe('#84cc16');
  });

  it('makes a track for the main timeline unless told which sequence it is for', () => {
    expect(makeTrack('video', 0).seq).toBe(MAIN);
    expect(makeTrack('audio', 2, 'Music').seq).toBe(MAIN);
    expect(makeTrack('audio', 2, 'Music', A)).toMatchObject({
      seq: A,
      name: 'Music',
      order: 2,
      kind: 'audio',
    });
    expect(makeClip('video', 't').seqId).toBeNull();
  });

  it('is seen from any of its sequences, and is the same view each time', () => {
    const { p, av, aa } = nested();
    wellFormed(p);
    expect(viewOf(p, MAIN)).toBe(p);
    expect(rootOf(p)).toBe(p);

    const inner = viewOf(p, A);
    expect(viewOf(p, A)).toBe(inner);
    wellFormed(inner);
    expect(inner.seq).toBe(A);
    expect(inner.sequences).toBe(p.sequences);
    expect(inner.tracks).toBe(p.sequences[A].tracks);
    expect(inner.clips).toBe(p.sequences[A].clips);
    expect(Object.keys(inner.tracks).sort()).toEqual([aa.id, av.id]);
    expect(Object.keys(inner.clips).sort()).toEqual(['shot1', 'shot2', 'sound1']);
    expect(inner.settings).toBe(p.settings);
    expect(inner.assets).toBe(p.assets);
    expect(inner.folders).toBe(p.folders);
    // What works on a project works on the view: these are the sequence's own tracks and clips.
    expect(tracksOf(inner).video.map((t) => t.id)).toEqual([av.id]);
    expect(clipsOnTrack(inner, av.id).map((c) => c.id)).toEqual(['shot1', 'shot2']);
    expect(sequenceEnd(inner)).toBe(220);

    // And the way back leads to the very project the view was taken of.
    expect(viewOf(inner, MAIN)).toBe(p);
    expect(rootOf(inner)).toBe(p);
    expect(viewOf(inner, A)).toBe(inner);
  });

  it('shows nothing where it is asked for a sequence it does not have', () => {
    const { p } = nested();
    const none = viewOf(p, 'gone');
    expect(viewOf(p, 'gone')).toBe(none);
    expect(none.seq).toBe('gone');
    expect(none.tracks).toEqual({});
    expect(none.clips).toEqual({});
    expect(none.markers).toEqual({});
    expect(none.sequences).toBe(p.sequences);
    expect(sequenceOf(p, 'gone')).toBeNull();
    expect(sequenceOf(none, 'gone')).toBeNull();
    // The rest of the project is still to be had from there.
    expect(rootOf(none).clips).toBe(p.clips);
    expect(everyClip(none)).toEqual(everyClip(p));
    // An id that every object answers to is no sequence either.
    for (const id of ['constructor', 'toString', '__proto__']) {
      expect(sequenceOf(p, id)).toBeNull();
      expect(viewOf(p, id).clips).toEqual({});
      expect(sequenceSpan(p, id)).toBeNull();
    }
  });

  it('keeps the markers on the main timeline, and none inside a compound clip', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    expect(inner.markers).toEqual({});
    expect(Object.isFrozen(inner.markers)).toBe(true);
    expect(Object.isFrozen(viewOf(p, 'gone').markers)).toBe(true);
  });

  it('gives a sequence new objects only when something in that sequence changed', () => {
    const { p, av } = nested();
    const inner = viewOf(p, A);

    // An edit on the main timeline leaves the compound clip's sequence the object it was.
    const outside = applyEdits(p, [{ op: 'updateClip', id: 'plain', patch: { start: 7 } }]);
    wellFormed(outside);
    expect(outside.sequences[A]).toBe(p.sequences[A]);
    expect(viewOf(outside, A).clips).toBe(inner.clips);
    expect(viewOf(outside, A).tracks).toBe(inner.tracks);
    expect(outside.clips).not.toBe(p.clips);
    expect(outside.tracks).toBe(p.tracks);
    // So what is kept for a record of clips is kept across the edit.
    expect(clipsOnTrack(viewOf(outside, A), av.id)).toBe(clipsOnTrack(inner, av.id));
    expect(sequenceSpan(outside, A)).toBe(sequenceSpan(p, A));

    // An edit inside leaves the main timeline the object it was.
    const inside = applyEdits(inner, [{ op: 'updateClip', id: 'shot2', patch: { duration: 30 } }]);
    wellFormed(inside);
    expect(inside.seq).toBe(A);
    expect(inside.sequences[MAIN]).toBe(p.sequences[MAIN]);
    expect(rootOf(inside).clips).toBe(p.clips);
    expect(rootOf(inside).tracks).toBe(p.tracks);
    expect(inside.clips).not.toBe(inner.clips);
    expect(inside.tracks).toBe(inner.tracks);
    expect(inside.clips.shot1).toBe(inner.clips.shot1);

    // Settings and media are the project's, whichever sequence is shown.
    const renamed = applyEdits(inner, [{ op: 'settings', patch: { name: 'Renamed' } }]);
    expect(renamed.sequences).toBe(p.sequences);
    expect(rootOf(renamed).settings.name).toBe('Renamed');
  });

  it('lists every clip of every sequence, the same from any view', () => {
    const { p } = nested();
    const ids = (q: Project) => everyClip(q).map((c) => c.id);
    expect(ids(p).sort()).toEqual(['pic', 'plain', 'shot1', 'shot2', 'snd', 'sound1']);
    expect(ids(viewOf(p, A))).toEqual(ids(p));
    expect(ids(viewOf(p, 'gone'))).toEqual(ids(p));
    expect(everyClip(emptyProject())).toEqual([]);
  });

  it('finds a clip in whichever sequence has it', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    for (const q of [p, inner]) {
      expect(findClip(q, 'pic')).toEqual({ clip: p.clips.pic, seq: MAIN });
      expect(findClip(q, 'shot2')).toEqual({ clip: inner.clips.shot2, seq: A });
      expect(findClip(q, 'shot2')?.clip).toBe(inner.clips.shot2);
      expect(findClip(q, 'nowhere')).toBeNull();
      expect(findClip(q, 'constructor')).toBeNull();
    }
    // Where two sequences have a clip by one id, the one that is shown comes first.
    const twice = graph({ [MAIN]: [], x: [] });
    const both: Project = {
      ...twice,
      sequences: {
        ...twice.sequences,
        x: { ...twice.sequences.x, clips: { 'own:main': { ...twice.clips['own:main'], start: 900 } } },
      },
    };
    expect(findClip(both, 'own:main')).toEqual({ clip: both.clips['own:main'], seq: MAIN });
    expect(findClip(viewOf(both, 'x'), 'own:main')?.seq).toBe('x');
    expect(findClip(viewOf(both, 'x'), 'own:main')?.clip.start).toBe(900);
  });

  it('knows a compound clip by the sequence it shows', () => {
    const { p } = nested();
    expect(isCompound(p.clips.pic)).toBe(true);
    expect(isCompound(p.clips.snd)).toBe(true);
    expect(isCompound(p.clips.plain)).toBe(false);
    expect(isCompound(makeClip('text', 't'))).toBe(false);
  });

  it('takes a clip without the field, as every clip was before there were compound clips, for an ordinary one', () => {
    const f = fixture();
    const whole = makeClip('video', f.v1.id, {
      id: 'take',
      assetId: 'asset1',
      start: 1000,
      duration: 300,
      sourceIn: 10,
    });
    const { seqId: _, ...fields } = whole;
    const bare = fields as Clip;
    expect(Object.hasOwn(bare, 'seqId')).toBe(false);
    const p = applyEdits(f.p, [{ op: 'addClip', clip: bare }]);
    expect(isCompound(bare)).toBe(false);
    expect(instanceState(p, bare)).toBe('ok');
    expect(below(p, MAIN)).toBe(0);
    expect(nestRefusal(p, A)).toBeNull();
    expect(everyClip(p)).toEqual([bare]);
    // Its file still says how far it can be trimmed and slipped: ten seconds in, forty out.
    expect(mediaExtent(p, bare)).toEqual({ start: 0, end: 60 });
    expect(mediaExtent(p, bare)).toEqual(mediaExtent(p, whole));
    expect(trimRange(p, [bare.id], 'start', false).min).toBe(-300);
    expect(trimRange(p, [bare.id], 'end', false).max).toBe(1200);
    expect(slipClips(p, [bare.id], -100000)).toEqual([
      { op: 'updateClip', id: bare.id, patch: { sourceIn: 0 } },
    ]);
  });
});

describe('a copy of a project with records changed by hand', () => {
  // What a drag preview is, and many a step of an operation: `{ ...p, clips }`. The sequences it
  // carries still have the old records of the sequence it shows.

  it('counts by its own records for the sequence it shows, on the main timeline', () => {
    const { p } = nested();
    const moved = { ...p.clips.pic, start: 400 };
    const added = makeClip('video', p.clips.plain.trackId, {
      id: 'added',
      seqId: A,
      start: 600,
      duration: 50,
    });
    const { plain: _, ...rest } = p.clips;
    const q: Project = { ...p, clips: { ...rest, pic: moved, added } };
    expect(q.sequences[MAIN].clips).toBe(p.clips);

    expect(sequenceOf(q, MAIN)?.clips).toBe(q.clips);
    expect(sequenceOf(q, MAIN)?.tracks).toBe(q.tracks);
    expect(sequenceOf(q, A)).toBe(p.sequences[A]);
    expect(everySequence(q)).toBe(everySequence(q));
    expect(everySequence(p)).toBe(p.sequences);
    expect(
      everyClip(q)
        .map((c) => c.id)
        .sort(),
    ).toEqual(['added', 'pic', 'shot1', 'shot2', 'snd', 'sound1']);
    expect(findClip(q, 'pic')?.clip).toBe(moved);
    expect(findClip(q, 'plain')).toBeNull();
    expect(sequenceSpan(q, MAIN)).toEqual({ start: 100, end: 650 });
    expect(
      instancesOf(q, A)
        .map((i) => i.clip.id)
        .sort(),
    ).toEqual(['added', 'pic', 'snd']);
    expect(viewOf(q, MAIN)).toBe(q);

    // From inside the compound clip the main timeline is the changed one too.
    const inner = viewOf(q, A);
    expect(inner.clips).toBe(p.sequences[A].clips);
    expect(rootOf(inner).clips).toBe(q.clips);
    expect(findClip(inner, 'pic')?.clip).toBe(moved);
    expect(everyClip(inner)).toEqual(everyClip(q));
    wellFormed(inner);
    wellFormed(rootOf(inner));
  });

  it('counts by its own records for the sequence it shows, inside a compound clip', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    const { shot2: _, ...kept } = inner.clips;
    const q: Project = { ...inner, clips: kept };
    expect(q.sequences[A].clips).toBe(inner.clips);

    expect(sequenceOf(q, A)?.clips).toBe(kept);
    expect(sequenceSpan(q, A)).toEqual({ start: 100, end: 160 });
    expect(sequenceSpan(p, A)).toEqual({ start: 100, end: 220 });
    expect(findClip(q, 'shot2')).toBeNull();
    expect(everyClip(q).map((c) => c.id)).not.toContain('shot2');
    expect(sequenceOf(q, MAIN)).toBe(p.sequences[MAIN]);

    // The main timeline as seen from the copy shows the compound clip with the changed contents:
    // what it can be trimmed out to is what the copy has.
    const root = rootOf(q);
    expect(root.clips).toBe(p.clips);
    expect(viewOf(root, A).clips).toBe(kept);
    expect(mediaExtent(root, p.clips.pic)).toEqual({ start: 100 / 30, end: 160 / 30 });
    expect(mediaExtent(p, p.clips.pic)).toEqual({ start: 100 / 30, end: 220 / 30 });
    expect(instanceState(root, p.clips.pic)).toBe('ok');
    expect(instanceState(rootOf({ ...inner, clips: {} }), p.clips.pic)).toBe('empty');
  });

  it('counts by its own tracks too', () => {
    const { p } = nested();
    const extra = makeTrack('video', 5);
    const q: Project = { ...p, tracks: { ...p.tracks, [extra.id]: extra } };
    expect(sequenceOf(q, MAIN)?.tracks).toBe(q.tracks);
    expect(rootOf(viewOf(q, A)).tracks).toBe(q.tracks);
    expect(trackFor(q, 'video', 9).seq).toBe(MAIN);
    expect(trackFor({ ...viewOf(p, A), clips: {} }, 'video', 9).seq).toBe(A);
  });

  it('has a main timeline even where the sequences it was given leave it out', () => {
    const { p } = nested();
    const q: Project = { ...p, sequences: { [A]: p.sequences[A] } };
    expect(sequenceOf(q, MAIN)?.clips).toBe(p.clips);
    expect(rootOf(viewOf(q, A)).clips).toBe(p.clips);
    expect(everyClip(q)).toHaveLength(6);
    const inner: Project = { ...viewOf(p, A), sequences: { [A]: p.sequences[A] } };
    expect(sequenceOf(inner, MAIN)).toMatchObject({ id: MAIN, tracks: {}, clips: {}, markers: {} });
    expect(rootOf(inner).clips).toEqual({});
  });
});

describe('what the sequences of a project hold of one another', () => {
  it('measures a sequence from where its first clip starts to where its last one ends', () => {
    const { p } = nested();
    expect(sequenceSpan(p, A)).toEqual({ start: 100, end: 220 });
    expect(sequenceSpan(p, MAIN)).toEqual({ start: 0, end: 220 });
    expect(sequenceSpan(viewOf(p, A), MAIN)).toEqual({ start: 0, end: 220 });
    expect(sequenceSpan(p, 'gone')).toBeNull();
    // The main timeline begins on its first frame, the inside of a compound clip with its contents.
    expect(timelineStart(p)).toBe(0);
    expect(timelineStart(viewOf(p, A))).toBe(100);
    expect(timelineStart(viewOf(p, 'gone'))).toBe(0);
    expect(sequenceSpan(emptyProject(), MAIN)).toBeNull();
    const emptied = applyEdits(
      p,
      ['shot1', 'shot2', 'sound1'].map((id): Edit => ({ op: 'removeClip', id })),
    );
    expect(sequenceSpan(emptied, A)).toBeNull();
    // Worked out once for a record of clips.
    expect(sequenceSpan(p, A)).toBe(sequenceSpan(viewOf(p, A), A));
  });

  it('lists the clips that show a sequence, wherever they are', () => {
    const p = graph({ [MAIN]: ['a', 'b'], a: ['b', 'b'], b: [], c: ['a'] });
    const at = (seq: ID) =>
      instancesOf(p, seq)
        .map((i) => `${i.seq}:${i.clip.id}`)
        .sort();
    expect(at('b')).toEqual(['a:a>b', 'a:a>b#2', 'main:main>b']);
    expect(at('a')).toEqual(['c:c>a', 'main:main>a']);
    expect(at('c')).toEqual([]);
    expect(at(MAIN)).toEqual([]);
    expect(at('gone')).toEqual([]);
    expect(instancesOf(viewOf(p, 'b'), 'a')).toEqual(instancesOf(p, 'a'));
    // A clip that shows a sequence which is gone is still a clip that shows it.
    const lost = graph({ [MAIN]: ['gone'] });
    expect(instancesOf(lost, 'gone').map((i) => i.clip.id)).toEqual(['main>gone']);
  });

  it('says whether one sequence has another somewhere inside it', () => {
    const p = graph({ [MAIN]: ['a'], a: ['b'], b: ['c'], c: [], d: ['c'] });
    expect(reaches(p, MAIN, 'a')).toBe(true);
    expect(reaches(p, MAIN, 'c')).toBe(true);
    expect(reaches(p, 'a', 'c')).toBe(true);
    expect(reaches(p, 'd', 'c')).toBe(true);
    expect(reaches(p, 'c', 'a')).toBe(false);
    expect(reaches(p, 'a', MAIN)).toBe(false);
    expect(reaches(p, MAIN, 'd')).toBe(false);
    expect(reaches(p, 'a', 'a')).toBe(false);
    expect(reaches(p, 'gone', 'a')).toBe(false);
    expect(reaches(p, 'a', 'gone')).toBe(false);
    expect(reaches(viewOf(p, 'c'), MAIN, 'c')).toBe(true);
  });

  it('counts how deep a sequence goes and how deep it lies', () => {
    const p = graph({ [MAIN]: ['a', 'd'], a: ['b'], b: ['c'], c: [], d: ['c'], unused: ['a'] });
    expect(below(p, 'c')).toBe(0);
    expect(below(p, 'b')).toBe(1);
    expect(below(p, 'a')).toBe(2);
    expect(below(p, 'd')).toBe(1);
    expect(below(p, MAIN)).toBe(3);
    expect(below(p, 'unused')).toBe(3);
    expect(below(p, 'gone')).toBe(0);

    expect(above(p, MAIN)).toBe(0);
    expect(above(p, 'unused')).toBe(0);
    expect(above(p, 'd')).toBe(1);
    // `a` is shown on the main timeline and in a sequence that nothing shows: one deep either way.
    expect(above(p, 'a')).toBe(1);
    expect(above(p, 'b')).toBe(2);
    // The longest way up counts: through `b` and `a`, not through `d`.
    expect(above(p, 'c')).toBe(3);
    expect(above(p, 'gone')).toBe(0);
    for (const seq of ['a', 'c']) expect(above(viewOf(p, seq), 'c')).toBe(3);

    // A clip that shows a sequence which is gone is one compound clip deep all the same.
    const lost = graph({ [MAIN]: ['a'], a: ['gone'] });
    expect(below(lost, 'a')).toBe(1);
    expect(below(lost, MAIN)).toBe(2);
    expect(above(lost, 'gone')).toBe(2);
  });

  it('stops counting one past the deepest that compound clips can be nested', () => {
    const p = ladder(12);
    expect(below(p, MAIN)).toBe(MAX_NEST + 1);
    expect(below(p, 's1')).toBe(MAX_NEST + 1);
    expect(below(p, 's8')).toBe(4);
    expect(below(p, 's12')).toBe(0);
    expect(above(p, 's12')).toBe(MAX_NEST + 1);
    expect(above(p, 's3')).toBe(3);
    expect(above(p, 's1')).toBe(1);
  });

  it('answers for a project thousands of compound clips deep, which nothing but a hand could make', () => {
    // No walk goes a step further into itself for every sequence it goes down.
    const n = 6000;
    const p = ladder(n);
    expect(below(p, MAIN)).toBe(MAX_NEST + 1);
    expect(below(p, `s${n - 2}`)).toBe(2);
    expect(above(p, `s${n}`)).toBe(MAX_NEST + 1);
    expect(above(p, 's2')).toBe(2);
    expect(reaches(p, MAIN, `s${n}`)).toBe(true);
    expect(reaches(p, `s${n}`, 's1')).toBe(false);
    expect(nestRefusal(viewOf(p, 's900'), 's400')).toBe('A compound clip cannot be placed inside itself.');
    expect(nestRefusal(viewOf(p, 's2'), `s${n - 2}`)).toBe('Compound clips can be nested 4 deep at most.');
    expect(nestRefusal(viewOf(p, 's2'), `s${n - 1}`)).toBeNull();
    expect(instancesOf(p, 's4000').map((i) => i.seq)).toEqual(['s3999']);
    expect(findClip(p, `own:s${n}`)?.seq).toBe(`s${n}`);
    expect(everyClip(p)).toHaveLength(2 * n + 1);
    expect(instanceState(p, p.clips['main>s1'])).toBe('ok');
  });

  it('counts a wide project without walking every way through it', () => {
    // Every sequence shows the next two: 2^30 ways from the top to the bottom.
    const holds: Record<ID, ID[]> = { [MAIN]: ['w0'] };
    for (let i = 0; i < 30; i++) holds[`w${i}`] = [`w${i + 1}`, `w${i + 2}`];
    holds.w30 = [];
    holds.w31 = [];
    const p = graph(holds);
    expect(below(p, MAIN)).toBe(MAX_NEST + 1);
    expect(below(p, 'w28')).toBe(2);
    expect(above(p, 'w31')).toBe(MAX_NEST + 1);
    expect(above(p, 'w1')).toBe(2);
    expect(reaches(p, MAIN, 'w31')).toBe(true);
    expect(reaches(p, 'w31', 'w0')).toBe(false);
  });

  describe('when two sequences hold each other', () => {
    // Two people can each put one into the other at the same moment. No operation makes this.
    const loop = () => graph({ [MAIN]: ['a'], a: ['b'], b: ['a'] });

    it('still answers every question, and in finite time', () => {
      const p = loop();
      expect(reaches(p, 'a', 'b')).toBe(true);
      expect(reaches(p, 'b', 'a')).toBe(true);
      expect(reaches(p, 'a', 'a')).toBe(true);
      expect(reaches(p, 'a', MAIN)).toBe(false);
      expect(reaches(p, MAIN, 'b')).toBe(true);
      // A chain ends where it would go through a sequence a second time.
      expect(below(p, 'a')).toBe(1);
      expect(below(p, 'b')).toBe(1);
      expect(below(p, MAIN)).toBe(2);
      expect(above(p, 'a')).toBe(1);
      expect(above(p, 'b')).toBe(2);
      expect(above(p, MAIN)).toBe(0);
      expect(everyClip(p)).toHaveLength(6);
      expect(instancesOf(p, 'a').map((i) => i.seq)).toEqual([MAIN, 'b']);
      expect(sequenceSpan(p, 'a')).toEqual({ start: 0, end: 200 });
      expect(mediaExtent(p, p.clips['main>a'])).toEqual({ start: 0, end: 200 / 30 });
      for (const seq of [MAIN, 'a', 'b']) wellFormed(viewOf(p, seq));
    });

    it('answers for a sequence that shows itself, and for many loops through one another', () => {
      const self = graph({ [MAIN]: ['a'], a: ['a'] });
      expect(reaches(self, 'a', 'a')).toBe(true);
      expect(below(self, 'a')).toBe(0);
      expect(below(self, MAIN)).toBe(1);
      expect(above(self, 'a')).toBe(1);

      // Twelve sequences, each showing every one of them.
      const ids = Array.from({ length: 12 }, (_, i) => `k${i}`);
      const holds: Record<ID, ID[]> = { [MAIN]: ['k0'] };
      for (const id of ids) holds[id] = ids;
      const knot = graph(holds);
      expect(below(knot, MAIN)).toBe(MAX_NEST + 1);
      expect(below(knot, 'k3')).toBe(MAX_NEST + 1);
      expect(above(knot, 'k3')).toBe(MAX_NEST + 1);
      expect(reaches(knot, 'k11', 'k0')).toBe(true);
      expect(reaches(knot, 'k11', MAIN)).toBe(false);
      expect(nestRefusal(viewOf(knot, 'k1'), 'k2')).toBe('A compound clip cannot be placed inside itself.');
    });

    it('gives up counting, and says too deep, where loops are too many to walk', () => {
      // Three layers of forty sequences, each sequence showing every one of the next layer, and
      // the last layer showing the first sequence of all again: 64,000 chains that each end in a
      // loop after three steps. A small loop beside it is still counted.
      const layer = (n: number) => Array.from({ length: 40 }, (_, i) => `l${n}-${i}`);
      const holds: Record<ID, ID[]> = { [MAIN]: ['top', 'a'], top: layer(1), a: ['b'], b: ['a'] };
      for (const id of layer(1)) holds[id] = layer(2);
      for (const id of layer(2)) holds[id] = layer(3);
      for (const id of layer(3)) holds[id] = ['top'];
      const p = graph(holds);
      expect(below(p, 'top')).toBe(MAX_NEST + 1);
      expect(above(p, 'top')).toBe(MAX_NEST + 1);
      expect(nestRefusal(viewOf(p, 'a'), 'top')).toBe('Compound clips can be nested 4 deep at most.');
      expect(below(p, 'a')).toBe(1);
      expect(above(p, 'b')).toBe(2);
      expect(reaches(p, 'l3-39', 'l1-0')).toBe(true);
      // Without the way back there is no loop, and the same project is counted exactly.
      for (const id of layer(3)) holds[id] = [];
      const open = graph(holds);
      expect(below(open, 'top')).toBe(3);
      expect(above(open, 'l3-39')).toBe(4);
    });

    it('lets neither of the two into the other, and draws a loop nowhere', () => {
      const p = loop();
      expect(nestRefusal(viewOf(p, 'a'), 'b')).toBe('A compound clip cannot be placed inside itself.');
      expect(nestRefusal(viewOf(p, 'b'), 'a')).toBe('A compound clip cannot be placed inside itself.');
      const inA = viewOf(p, 'a').clips['a>b'];
      const inB = viewOf(p, 'b').clips['b>a'];
      // Drawn from the main timeline: into `a`, into `b`, and there the clip that shows `a` again.
      expect(instanceState(p, p.clips['main>a'])).toBe('ok');
      expect(instanceState(p, inA, [MAIN, 'a'])).toBe('ok');
      expect(instanceState(p, inB, [MAIN, 'a', 'b'])).toBe('loop');
      // Drawn from `b`, opened by itself: into `a`, and there the clip that shows `b` again.
      expect(instanceState(viewOf(p, 'b'), inB)).toBe('ok');
      expect(instanceState(viewOf(p, 'b'), inA, ['b', 'a'])).toBe('loop');
      // The answer is the document's, not the view's.
      expect(instanceState(viewOf(p, 'a'), inB, [MAIN, 'a', 'b'])).toBe('loop');
    });
  });

  it('says in a sentence why a compound clip may not be placed where it would be', () => {
    const LOOP = 'A compound clip cannot be placed inside itself.';
    const DEEP = 'Compound clips can be nested 4 deep at most.';
    const p = graph({
      [MAIN]: ['a'],
      a: ['b'],
      b: ['c'],
      c: ['d'],
      d: [],
      flat: [],
      two: ['one'],
      one: [],
      four: ['three'],
      three: ['two'],
    });
    // Into itself, or into what it has inside it.
    expect(nestRefusal(viewOf(p, 'a'), 'a')).toBe(LOOP);
    expect(nestRefusal(viewOf(p, 'c'), 'a')).toBe(LOOP);
    expect(nestRefusal(viewOf(p, 'd'), 'b')).toBe(LOOP);
    // The main timeline goes into nothing.
    expect(nestRefusal(p, MAIN)).toBe(LOOP);
    expect(nestRefusal(viewOf(p, 'flat'), MAIN)).toBe(LOOP);

    // On the main timeline: itself and three levels inside it are four.
    expect(nestRefusal(p, 'flat')).toBeNull();
    expect(nestRefusal(p, 'a')).toBeNull();
    expect(below(p, 'four')).toBe(3);
    expect(nestRefusal(p, 'four')).toBeNull();
    const five = applyEdits(p, [
      { op: 'addClip', clip: makeClip('video', 'track:one', { id: 'one>flat', seqId: 'flat' }) },
    ]);
    expect(below(five, 'four')).toBe(4);
    expect(nestRefusal(five, 'four')).toBe(DEEP);

    // Inside `d`, which lies four deep, nothing more goes; inside `c`, one flat one does.
    expect(above(p, 'd')).toBe(4);
    expect(nestRefusal(viewOf(p, 'd'), 'flat')).toBe(DEEP);
    expect(nestRefusal(viewOf(p, 'c'), 'flat')).toBeNull();
    expect(nestRefusal(viewOf(p, 'c'), 'two')).toBe(DEEP);
    expect(nestRefusal(viewOf(p, 'b'), 'two')).toBeNull();
    expect(nestRefusal(viewOf(p, 'b'), 'three')).toBe(DEEP);
    expect(nestRefusal(viewOf(p, 'a'), 'three')).toBeNull();
    // A sequence that nothing shows is where drawing would start: four deep from there as well.
    expect(nestRefusal(viewOf(p, 'flat'), 'four')).toBeNull();
    expect(nestRefusal(viewOf(five, 'two'), 'four')).toBe(LOOP);
    expect(nestRefusal(viewOf(five, 'c'), 'one')).toBe(DEEP);
  });

  it('says what stands between a compound clip and what it shows', () => {
    const p = ladder(6);
    const clip = (holder: ID, seq: ID) => viewOf(p, holder).clips[`${holder}>${seq}`];
    expect(instanceState(p, p.clips['own:main'])).toBe('ok');
    expect(instanceState(p, clip(MAIN, 's1'))).toBe('ok');
    expect(instanceState(p, clip(MAIN, 's1'), [MAIN])).toBe('ok');
    // The fourth sequence below the one being drawn is the last that is gone into.
    expect(instanceState(p, clip('s3', 's4'), [MAIN, 's1', 's2', 's3'])).toBe('ok');
    expect(instanceState(p, clip('s4', 's5'), [MAIN, 's1', 's2', 's3', 's4'])).toBe('deep');
    // Opened by itself, a sequence is where the count starts.
    expect(instanceState(viewOf(p, 's4'), clip('s4', 's5'))).toBe('ok');
    expect(instanceState(viewOf(p, 's2'), clip('s5', 's6'), ['s2', 's3', 's4', 's5'])).toBe('ok');
    expect(instanceState(viewOf(p, 's1'), clip('s5', 's6'), ['s1', 's2', 's3', 's4', 's5'])).toBe('deep');

    const odd = graph({ [MAIN]: ['gone', 'bare', MAIN], bare: [] }, ['bare']);
    expect(instanceState(odd, odd.clips['main>gone'])).toBe('missing');
    expect(instanceState(odd, odd.clips['main>bare'])).toBe('empty');
    expect(instanceState(odd, odd.clips['main>main'])).toBe('loop');
    // Missing is said first: a clip that shows nothing is not too deep.
    expect(instanceState(odd, odd.clips['main>gone'], ['a', 'b', 'c', 'd', 'e', 'f'])).toBe('missing');
    expect(instanceState(odd, odd.clips['main>bare'], ['a', 'b', 'c', 'd', 'e'])).toBe('deep');
  });

  it('gives a clip the stretch of media it can show', () => {
    const { p, asset } = nested();
    expect(mediaExtent(p, p.clips.plain)).toEqual({ start: 0, end: asset.duration });
    expect(mediaExtent(viewOf(p, A), viewOf(p, A).clips.shot2)).toEqual({ start: 0, end: 60 });
    // A compound clip: what its sequence covers as it is now, in seconds.
    expect(mediaExtent(p, p.clips.pic)).toEqual({ start: 100 / 30, end: 220 / 30 });
    expect(mediaExtent(p, p.clips.snd)).toEqual(mediaExtent(p, p.clips.pic));
    const longer = applyEdits(p, [{ op: 'updateClip', id: 'shot2', patch: { duration: 200 } }]);
    expect(mediaExtent(longer, longer.clips.pic)).toEqual({ start: 100 / 30, end: 360 / 30 });

    // Nothing to go by: no file, a file of unknown length, a sequence that is empty or gone.
    const none = [
      makeClip('text', 't'),
      makeClip('video', 't', { assetId: null }),
      makeClip('video', 't', { assetId: 'gone' }),
      makeClip('video', 't', { assetId: 'unknown' }),
      makeClip('video', 't', { seqId: 'gone' }),
      makeClip('video', 't', { seqId: 'bare' }),
    ];
    const q = applyEdits(p, [
      { op: 'addAsset', asset: { ...asset, id: 'unknown', duration: 0 } },
      { op: 'addSequence', sequence: { id: 'bare', name: 'Bare', createdAt: 0 } },
    ]);
    for (const c of none) expect(mediaExtent(q, c)).toBeUndefined();

    // At another frame rate the same frames are other seconds.
    const ntsc = nested(atRate([30000, 1001]));
    expect(mediaExtent(ntsc.p, ntsc.p.clips.pic)).toEqual({
      start: (100 * 1001) / 30000,
      end: (220 * 1001) / 30000,
    });
  });
});

describe('the frame of its sequence that a compound clip shows', () => {
  const half = (p: Project, init: Partial<Clip>): Clip =>
    makeClip('video', 't', { seqId: A, start: 1000, duration: 120, ...init, id: 'half' });

  it('is its first frame plus the frame of the clip, at normal speed', () => {
    const { p, pic, snd } = nested();
    for (let f = 0; f < pic.duration; f++) {
      expect(innerFrameAt(pic, f, p)).toBe(100 + f);
      expect(innerFrameAt(snd, f, p)).toBe(100 + f);
    }
    // Where the clip lies on its timeline makes no difference, where it begins in the sequence does.
    const moved = { ...pic, start: 5000, sourceIn: framesToSeconds(130, p.settings), duration: 40 };
    for (let f = 0; f < moved.duration; f++) expect(innerFrameAt(moved, f, p)).toBe(130 + f);
  });

  it('holds its first and its last frame outside its own frames', () => {
    const { p, pic } = nested();
    const trimmed = { ...pic, sourceIn: framesToSeconds(110, p.settings), duration: 50 };
    for (const f of [-1, -30, -1e6]) expect(innerFrameAt(trimmed, f, p)).toBe(110);
    for (const f of [50, 51, 80, 1e6]) expect(innerFrameAt(trimmed, f, p)).toBe(159);
    const backwards = { ...trimmed, reverse: true };
    for (const f of [-1, -30]) expect(innerFrameAt(backwards, f, p)).toBe(159);
    for (const f of [50, 80]) expect(innerFrameAt(backwards, f, p)).toBe(110);
  });

  it('is exact at every frame rate, far into a long sequence', () => {
    const rnd = random(11);
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      for (let r = 0; r < 300; r++) {
        const from = r < 3 ? [0, 1, 107892][r] : Math.floor(rnd() * 4e6);
        const clip = half(p, { sourceIn: framesToSeconds(from, p.settings), duration: 2000 });
        expect(secondsToFrame(clip.sourceIn, p.settings)).toBe(from);
        for (let k = 0; k < 40; k++) {
          const f = k < 2 ? [0, 1999][k] : Math.floor(rnd() * 2000);
          expect(innerFrameAt(clip, f, p)).toBe(from + f);
        }
      }
    }
  });

  it('counts whole frames from the nearest frame to where it begins, also between two frames', () => {
    // After a change of frame rate the second a clip begins at is no longer the start of a frame.
    const { p } = nested(atRate([30000, 1001]));
    const fps = 30000 / 1001;
    for (const [sourceIn, first] of [
      [100 / 30, 100],
      [101 / 30, 101],
      [(100.4 * 1001) / 30000, 100],
      [(100.6 * 1001) / 30000, 101],
      [7 / 24, Math.round((7 / 24) * fps)],
    ]) {
      const clip = half(p, { sourceIn, duration: 3000 });
      for (const f of [0, 1, 2, 29, 30, 1498, 1499, 2999]) expect(innerFrameAt(clip, f, p)).toBe(first + f);
      // Sound goes by the same frames: one whole number of frames between the clip and its sequence.
      expect(innerFrameAt({ ...clip, type: 'audio' }, 77, p)).toBe(first + 77);
    }
  });

  it('follows the speed of the clip', () => {
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      const sourceIn = framesToSeconds(100, p.settings);
      for (let f = 0; f < 600; f++) {
        expect(innerFrameAt(half(p, { sourceIn, speed: 2, duration: 600 }), f, p)).toBe(100 + 2 * f);
        expect(innerFrameAt(half(p, { sourceIn, speed: 4, duration: 600 }), f, p)).toBe(100 + 4 * f);
        // Slowed down, every frame of the sequence is held for as many frames of the clip.
        expect(innerFrameAt(half(p, { sourceIn, speed: 0.5, duration: 600 }), f, p)).toBe(
          100 + Math.floor(f / 2),
        );
        expect(innerFrameAt(half(p, { sourceIn, speed: 0.25, duration: 600 }), f, p)).toBe(
          100 + Math.floor(f / 4),
        );
        expect(innerFrameAt(half(p, { sourceIn, speed: 1.5, duration: 600 }), f, p)).toBe(
          100 + Math.floor((3 * f) / 2),
        );
      }
    }
  });

  it('runs backwards from its last frame when the clip is reversed', () => {
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      const sourceIn = framesToSeconds(100, p.settings);
      const back = half(p, { sourceIn, reverse: true });
      const fast = half(p, { sourceIn, reverse: true, speed: 2 });
      for (let f = 0; f < back.duration; f++) {
        expect(innerFrameAt(back, f, p)).toBe(100 + (back.duration - 1 - f));
        expect(innerFrameAt(fast, f, p)).toBe(100 + 2 * (fast.duration - 1 - f));
      }
      // The same frames as forwards, in the other order.
      const forwards = { ...back, reverse: false };
      for (let f = 0; f < back.duration; f++) {
        expect(innerFrameAt(back, f, p)).toBe(innerFrameAt(forwards, back.duration - 1 - f, p));
      }
    }
  });

  it('stays on one frame when the clip is a freeze frame', () => {
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      const still = half(p, { sourceIn: framesToSeconds(137, p.settings), freeze: true, speed: 3 });
      for (const f of [-5, 0, 1, 60, 119, 500]) expect(innerFrameAt(still, f, p)).toBe(137);
      // A ramp left in the data is not played either.
      const ramped = {
        ...still,
        ramp: [
          { m: 0, v: 1 },
          { m: 9, v: 4 },
        ],
      };
      for (const f of [0, 60, 119]) expect(innerFrameAt(ramped, f, p)).toBe(137);
    }
  });

  it('follows a speed ramp', () => {
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      const sourceIn = framesToSeconds(100, p.settings);
      // A ramp of one speed throughout is that speed.
      const even = half(p, {
        sourceIn,
        duration: 300,
        ramp: [
          { m: 0, v: 2 },
          { m: 50, v: 2 },
        ],
      });
      for (let f = 0; f < 300; f++) expect(innerFrameAt(even, f, p)).toBe(100 + 2 * f);

      // From normal speed up to four times as fast: the frames it shows never go back, are passed
      // ever faster, and are those of the second of media that the clip is at.
      const rising = half(p, {
        sourceIn,
        duration: 300,
        ramp: [
          { m: sourceIn, v: 1 },
          { m: sourceIn + 20, v: 4 },
        ],
      });
      expect(innerFrameAt(rising, 0, p)).toBe(100);
      let last = 100;
      for (let f = 1; f < 300; f++) {
        const n = innerFrameAt(rising, f, p);
        expect(n).toBeGreaterThanOrEqual(last + 1);
        const seconds = sourceTimeAt(rising, f, p) - sourceIn;
        expect(n).toBe(100 + Math.floor((seconds * p.settings.fpsNum) / p.settings.fpsDen + 1e-6));
        last = n;
      }
      expect(innerFrameAt(rising, 299, p) - innerFrameAt(rising, 269, p)).toBeGreaterThan(
        innerFrameAt(rising, 30, p) - innerFrameAt(rising, 0, p),
      );
      expect(last).toBeGreaterThan(100 + 299);
      expect(last).toBeLessThan(100 + 4 * 299);

      // Reversed, the same frames in the other order.
      const falling = { ...rising, reverse: true };
      for (let f = 0; f < 300; f++) {
        expect(innerFrameAt(falling, f, p)).toBe(innerFrameAt(rising, 299 - f, p));
      }
    }
  });

  it('shows the last frame of its sequence on its own last frame when it runs one frame past the end', () => {
    // The sequence covers 100 to 220. A clip that was moved by a frame when the frame rate
    // changed would show nothing on its last frame.
    const { p, pic } = nested();
    const late = { ...pic, sourceIn: framesToSeconds(101, p.settings) };
    expect(innerFrameAt(late, 0, p)).toBe(101);
    expect(innerFrameAt(late, 118, p)).toBe(219);
    expect(innerFrameAt(late, 119, p)).toBe(219);
    expect(innerFrameAt({ ...late, type: 'audio' }, 119, p)).toBe(219);
    // Held past its end for a transition, it holds that same frame.
    expect(innerFrameAt(late, 140, p)).toBe(219);

    // Only the last frame, and only one frame past the end: anything further out is empty.
    const later = { ...pic, sourceIn: framesToSeconds(102, p.settings) };
    expect(innerFrameAt(later, 118, p)).toBe(220);
    expect(innerFrameAt(later, 119, p)).toBe(221);
    const long = { ...pic, duration: 200 };
    expect(innerFrameAt(long, 119, p)).toBe(219);
    expect(innerFrameAt(long, 120, p)).toBe(220);
    expect(innerFrameAt(long, 199, p)).toBe(299);
    // A clip that ends where its sequence ends is not touched.
    expect(innerFrameAt(pic, 119, p)).toBe(219);
    // Played backwards it is the first frame of the clip that shows the end, and the rule is for
    // the last.
    const backwards = { ...late, reverse: true };
    expect(innerFrameAt(backwards, 0, p)).toBe(220);
    expect(innerFrameAt(backwards, 119, p)).toBe(101);
    // Twice as fast, a last frame that lands on the end shows the last frame as well.
    const fast = { ...pic, speed: 2, duration: 61 };
    expect(innerFrameAt(fast, 59, p)).toBe(218);
    expect(innerFrameAt(fast, 60, p)).toBe(219);

    // The sequence as it is now counts, also in a copy changed by hand.
    const inner = viewOf(p, A);
    const { shot2: _, ...kept } = inner.clips;
    const shorter = rootOf({ ...inner, clips: kept });
    expect(innerFrameAt({ ...pic, duration: 61 }, 60, shorter)).toBe(159);
    expect(innerFrameAt({ ...pic, duration: 61 }, 60, p)).toBe(160);

    // A sequence that is gone has no end to go by, and a clip that shows none has no sequence.
    expect(innerFrameAt({ ...late, seqId: 'gone' }, 119, p)).toBe(220);
    expect(innerFrameAt({ ...late, seqId: null }, 119, p)).toBe(220);
  });

  it('applies the rule of the last frame at 29.97 frames a second as well', () => {
    const { p, pic } = nested(atRate([30000, 1001]));
    expect(innerFrameAt(pic, 119, p)).toBe(219);
    const late = { ...pic, sourceIn: framesToSeconds(101, p.settings) };
    expect(innerFrameAt(late, 118, p)).toBe(219);
    expect(innerFrameAt(late, 119, p)).toBe(219);
    // Made at 30 frames a second, where frame 101 began at another second.
    const kept = { ...pic, sourceIn: 101 / 30 };
    expect(innerFrameAt(kept, 0, p)).toBe(101);
    expect(innerFrameAt(kept, 119, p)).toBe(219);
  });
});

describe('trimming and slipping a compound clip', () => {
  it('trims out to the ends of what it shows and no further', () => {
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      // It covers its sequence from end to end: there is nothing more to show on either side.
      expect(Math.abs(trimRange(p, ['pic'], 'start', false).min)).toBe(0);
      expect(Math.abs(trimRange(p, ['pic'], 'end', false).max)).toBe(0);
      expect(trimClips(p, ['pic'], 'start', -10)).toEqual([]);
      expect(trimClips(p, ['pic'], 'end', 10)).toEqual([]);

      // Trimmed in by thirty frames at the head and twenty at the tail, it has those to give back.
      let q = applyEdits(p, trimClips(p, ['pic'], 'start', 30));
      q = applyEdits(q, trimClips(q, ['pic'], 'end', -20));
      expect(q.clips.pic).toMatchObject({ start: 130, duration: 70 });
      expect(innerFrameAt(q.clips.pic, 0, q)).toBe(130);
      expect(innerFrameAt(q.clips.pic, 69, q)).toBe(199);
      expect(trimRange(q, ['pic'], 'start', false).min).toBe(-30);
      expect(trimRange(q, ['pic'], 'end', false).max).toBe(20);
      // Asked for far more, it stops where the sequence does.
      const head = applyEdits(q, trimClips(q, ['pic'], 'start', -500));
      const both = applyEdits(head, trimClips(head, ['pic'], 'end', 500));
      expect(both.clips.pic).toMatchObject({ start: 100, duration: 120 });
      expect(innerFrameAt(both.clips.pic, 0, both)).toBe(100);
      expect(innerFrameAt(both.clips.pic, 119, both)).toBe(219);
    }
  });

  it('goes by the contents as they are now', () => {
    const { p } = nested();
    // Someone adds a shot inside, after the last one and before the first.
    const longer = applyEdits(p, [
      { op: 'updateClip', id: 'shot2', patch: { duration: 100 } },
      { op: 'updateClip', id: 'shot1', patch: { start: 90, duration: 70 } },
    ]);
    expect(trimRange(longer, ['pic'], 'end', false).max).toBe(40);
    expect(trimRange(longer, ['pic'], 'start', false).min).toBe(-10);
    // Someone removes the last shot: the clip is left as it is, and has nothing to give at the tail.
    const shorter = applyEdits(p, [{ op: 'removeClip', id: 'shot2' }]);
    expect(shorter.clips.pic).toBe(p.clips.pic);
    expect(Math.abs(trimRange(shorter, ['pic'], 'end', false).max)).toBe(0);
    expect(trimRange(shorter, ['pic'], 'end', false).min).toBe(-119);
    // With nothing inside, or no sequence at all, nothing holds the clip.
    const emptied = applyEdits(
      p,
      ['shot1', 'shot2', 'sound1'].map((id): Edit => ({ op: 'removeClip', id })),
    );
    expect(trimRange(emptied, ['pic'], 'end', false).max).toBe(1e9);
    const gone = applyEdits(p, [{ op: 'removeSequence', id: A }]);
    expect(trimRange(gone, ['pic'], 'end', false).max).toBe(1e9);
  });

  it('counts the handles of a faster and of a reversed clip in its own frames', () => {
    const { p, pic } = nested();
    const at = (init: Partial<Clip>) =>
      applyEdits(p, [
        { op: 'updateClip', id: 'pic', patch: { ...init } },
        { op: 'removeClip', id: 'snd' },
      ]);
    // Twice as fast from frame 120 of the sequence: 30 frames of clip show 60 of the 100 left.
    const fast = at({ speed: 2, duration: 30, sourceIn: framesToSeconds(120, p.settings) });
    expect(trimRange(fast, ['pic'], 'start', false).min).toBe(-10);
    expect(trimRange(fast, ['pic'], 'end', false).max).toBe(20);
    // Reversed, head and tail change places.
    const back = at({ reverse: true, duration: 50, sourceIn: framesToSeconds(110, p.settings) });
    expect(trimRange(back, ['pic'], 'start', false).min).toBe(-60);
    expect(trimRange(back, ['pic'], 'end', false).max).toBe(10);
    expect(pic.duration).toBe(120);
  });

  it('slips between the two ends of what it shows', () => {
    for (const rate of FRAME_RATES) {
      const { p } = nested(atRate(rate));
      const q = applyEdits(p, [
        { op: 'updateClip', id: 'pic', patch: { sourceIn: framesToSeconds(130, p.settings), duration: 60 } },
      ]);
      const slip = (delta: number) => applyEdits(q, slipClips(q, ['pic'], delta)).clips.pic;
      expect(innerFrameAt(slip(10), 0, q)).toBe(140);
      expect(innerFrameAt(slip(-10), 0, q)).toBe(120);
      // To the start of the sequence, and not before it, though the file of an ordinary clip
      // would begin at zero.
      expect(innerFrameAt(slip(-1e6), 0, q)).toBe(100);
      expect(slip(-1e6).sourceIn).toBe(framesToSeconds(100, p.settings));
      // To where its last frame is the last of the sequence.
      expect(innerFrameAt(slip(1e6), 59, q)).toBe(219);
      expect(innerFrameAt(slip(1e6), 0, q)).toBe(160);
      const top = applyEdits(q, slipClips(q, ['pic'], 1e6));
      expect(slipClips(top, ['pic'], 1)).toEqual([]);
      const bottom = applyEdits(q, slipClips(q, ['pic'], -1e6));
      expect(slipClips(bottom, ['pic'], -1)).toEqual([]);
    }
  });

  it('rolls a cut between two compound clips as far as both have frames to show', () => {
    const { p } = nested();
    // Two clips of the one sequence, which covers 100 to 220, with a cut at frame 150 of the
    // timeline. The left one shows 160 to 210 and has ten frames more to show at its tail. The
    // right one shows 110 to 160 and has ten frames more at its head.
    const q = applyEdits(p, [
      { op: 'removeClip', id: 'snd' },
      { op: 'updateClip', id: 'pic', patch: { duration: 50, sourceIn: 160 / 30, linkId: null } },
      {
        op: 'addClip',
        clip: { ...p.clips.pic, id: 'pic2', start: 150, duration: 50, sourceIn: 110 / 30, linkId: null },
      },
    ]);
    const cut = (delta: number) => applyEdits(q, rollEdit(q, 'pic', 'pic2', delta)).clips.pic2.start;
    expect(cut(4)).toBe(154);
    expect(cut(-4)).toBe(146);
    expect(cut(1000)).toBe(160);
    expect(cut(-1000)).toBe(140);
  });
});

describe('a new track', () => {
  /** The compound clip's own sequence, with nowhere free for what the operations add. */
  const crowded = () => {
    const { p, asset } = nested();
    return { p, inner: viewOf(p, A), asset };
  };
  const added = (edits: Edit[]): Track[] =>
    edits.filter((e) => e.op === 'addTrack').map((e) => (e as Extract<Edit, { op: 'addTrack' }>).track);

  it('is made for the sequence that the project shows', () => {
    const { p, inner } = crowded();
    expect(trackFor(p, 'video', 3)).toMatchObject({ seq: MAIN, kind: 'video', order: 3, name: '' });
    expect(trackFor(inner, 'audio', 1, 'Music')).toMatchObject({
      seq: A,
      kind: 'audio',
      order: 1,
      name: 'Music',
    });
    expect(trackFor(viewOf(p, 'gone'), 'video', 0).seq).toBe('gone');
    expect(trackFor(inner, 'video', 0).id).not.toBe(trackFor(inner, 'video', 0).id);
  });

  it('belongs to the open compound clip, whichever operation makes it', () => {
    const { p, inner, asset } = crowded();
    // Clips copied on another timeline: their tracks are not here, so they need tracks of their kind.
    const copied = [
      makeClip('video', 'elsewhere', { assetId: 'asset1', start: 0, duration: 50 }),
      makeClip('audio', 'elsewhere', { assetId: 'asset1', start: 0, duration: 50 }),
    ];
    // Two clips on the same frames of the one picture track: one of them gives way.
    const shared = applyEdits(inner, [{ op: 'updateClip', id: 'shot2', patch: { start: 100 } }]);
    const made: Record<string, { from: Project; edits: Edit[]; kinds: string[] }> = {
      addTrack: { from: inner, edits: addTrack(inner, 'video').edits, kinds: ['video'] },
      'addTrack, sound': { from: inner, edits: addTrack(inner, 'audio').edits, kinds: ['audio'] },
      // Both tracks of the sequence are taken at frame 100: picture and sound each need a new one.
      addAssetToTimeline: {
        from: inner,
        edits: addAssetToTimeline(inner, asset, { frame: 100 }).edits,
        kinds: ['audio', 'video'],
      },
      // The top picture track is taken there too.
      addGenerator: {
        from: inner,
        edits: addGenerator(inner, 'text', { frame: 100, duration: 30 }).edits,
        kinds: ['video'],
      },
      pasteClips: { from: inner, edits: pasteClips(inner, copied, 100).edits, kinds: ['audio', 'video'] },
      separateClips: { from: shared, edits: separateClips(shared, ['shot2']), kinds: ['video'] },
    };
    for (const [name, { from, edits, kinds }] of Object.entries(made)) {
      const tracks = added(edits);
      expect(tracks.map((t) => t.kind).sort(), name).toEqual(kinds);
      for (const t of tracks) expect(t.seq, name).toBe(A);
      // Applied, they are tracks of that sequence, the new clips are on them, and the main
      // timeline is as it was.
      const out = applyEdits(from, edits);
      wellFormed(out);
      expect(out.seq, name).toBe(A);
      for (const t of tracks) expect(out.tracks[t.id], name).toBe(t);
      expect(out.sequences[MAIN], name).toBe(p.sequences[MAIN]);
      for (const e of edits) {
        const placed =
          e.op === 'addClip'
            ? e.clip
            : e.op === 'updateClip' && e.patch.trackId
              ? { id: e.id, trackId: e.patch.trackId }
              : null;
        if (!placed) continue;
        expect(Object.hasOwn(out.tracks, placed.trackId), name).toBe(true);
        expect(findClip(out, placed.id)?.seq, name).toBe(A);
      }
    }
  });

  it('belongs to the main timeline when that is what the project shows', () => {
    const { p, asset } = crowded();
    // V1 and A1 hold the compound clip at frame 100. With the clip on V2 moved there, nothing is free.
    const full = applyEdits(p, [{ op: 'updateClip', id: 'plain', patch: { start: 100 } }]);
    const copied = [
      makeClip('video', 'elsewhere', { assetId: 'asset1', start: 0, duration: 50 }),
      makeClip('audio', 'elsewhere', { assetId: 'asset1', start: 0, duration: 50 }),
    ];
    const shared = applyEdits(full, [
      {
        op: 'addClip',
        clip: makeClip('video', full.clips.pic.trackId, { id: 'over', start: 100, duration: 50 }),
      },
    ]);
    const made: [Edit[], number][] = [
      [addTrack(full, 'video').edits, 1],
      [addAssetToTimeline(full, asset, { frame: 100 }).edits, 2],
      [addGenerator(full, 'solid', { frame: 100, duration: 30 }).edits, 1],
      [pasteClips(full, copied, 100).edits, 2],
      [separateClips(shared, ['over']), 1],
    ];
    for (const [edits, count] of made) {
      expect(added(edits)).toHaveLength(count);
      for (const t of added(edits)) expect(t.seq).toBe(MAIN);
      const out = applyEdits(full, edits);
      for (const t of added(edits)) expect(out.tracks[t.id]).toBe(t);
      expect(out.sequences[A]).toBe(p.sequences[A]);
    }
  });
});

describe('edits applied to a project with compound clips', () => {
  it('adds, renames and removes a sequence', () => {
    const { p } = nested();
    const added = applyEdits(p, [
      { op: 'addSequence', sequence: { id: 'b', name: 'Compound 2', createdAt: 5 } },
    ]);
    wellFormed(added);
    expect(added.seq).toBe(MAIN);
    expect(added.sequences.b).toEqual({
      id: 'b',
      name: 'Compound 2',
      createdAt: 5,
      tracks: {},
      clips: {},
      markers: {},
    });
    expect(Object.isFrozen(added.sequences.b.markers)).toBe(true);
    expect(added.sequences[A]).toBe(p.sequences[A]);
    expect(added.sequences[MAIN]).toBe(p.sequences[MAIN]);
    expect(added.clips).toBe(p.clips);
    expect(Object.keys(p.sequences)).toEqual([MAIN, A]);
    // Two new sequences share no record that an edit could write to.
    const two = applyEdits(added, [{ op: 'addSequence', sequence: { id: 'c', name: 'C', createdAt: 6 } }]);
    expect(two.sequences.c.clips).not.toBe(two.sequences.b.clips);
    expect(two.sequences.c.tracks).not.toBe(two.sequences.b.tracks);

    const renamed = applyEdits(added, [{ op: 'updateSequence', id: A, patch: { name: 'Intro' } }]);
    wellFormed(renamed);
    expect(renamed.sequences[A]).toMatchObject({ id: A, name: 'Intro', createdAt: 1000 });
    expect(renamed.sequences[A].clips).toBe(p.sequences[A].clips);
    expect(renamed.sequences[A].tracks).toBe(p.sequences[A].tracks);
    expect(renamed.sequences.b).toBe(added.sequences.b);
    expect(applyEdits(added, [{ op: 'updateSequence', id: A, patch: {} }]).sequences[A]).toBe(p.sequences[A]);
    expect(applyEdits(added, [{ op: 'updateSequence', id: 'gone', patch: { name: 'x' } }]).sequences).toBe(
      added.sequences,
    );

    const removed = applyEdits(renamed, [{ op: 'removeSequence', id: A }]);
    wellFormed(removed);
    expect(Object.keys(removed.sequences)).toEqual([MAIN, 'b']);
    // Its tracks and clips went with it. The clips that showed it stay, and show nothing.
    expect(findClip(removed, 'shot1')).toBeNull();
    expect(removed.clips.pic).toBe(p.clips.pic);
    expect(instanceState(removed, removed.clips.pic)).toBe('missing');
    expect(applyEdits(removed, [{ op: 'removeSequence', id: 'gone' }]).sequences).toBe(removed.sequences);
  });

  it('leaves the main timeline out of what can be added, renamed or removed', () => {
    const { p } = nested();
    const out = applyEdits(p, [
      { op: 'addSequence', sequence: { id: MAIN, name: 'Other', createdAt: 9 } },
      { op: 'updateSequence', id: MAIN, patch: { name: 'Other' } },
      { op: 'removeSequence', id: MAIN },
    ]);
    expect(out.sequences).toBe(p.sequences);
    expect(out.clips).toBe(p.clips);
    wellFormed(out);
  });

  it('keeps what a sequence has when it is added a second time', () => {
    const { p } = nested();
    const again = applyEdits(p, [{ op: 'addSequence', sequence: { id: A, name: 'Again', createdAt: 77 } }]);
    wellFormed(again);
    expect(again.sequences[A]).toMatchObject({ name: 'Again', createdAt: 77 });
    expect(again.sequences[A].tracks).toBe(p.sequences[A].tracks);
    expect(again.sequences[A].clips).toBe(p.sequences[A].clips);
  });

  it('puts a new track into the sequence it names', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    const forMain = makeTrack('video', 7);
    const forA = makeTrack('video', 7, undefined, A);
    for (const from of [p, inner]) {
      const out = applyEdits(from, [
        { op: 'addTrack', track: forMain },
        { op: 'addTrack', track: forA },
      ]);
      wellFormed(out);
      expect(out.seq).toBe(from.seq);
      expect(out.sequences[MAIN].tracks[forMain.id]).toBe(forMain);
      expect(out.sequences[A].tracks[forA.id]).toBe(forA);
      expect(Object.hasOwn(out.sequences[MAIN].tracks, forA.id)).toBe(false);
      expect(Object.hasOwn(out.sequences[A].tracks, forMain.id)).toBe(false);
      // Clips were not touched: their records are the ones they were.
      expect(out.sequences[MAIN].clips).toBe(p.clips);
      expect(out.sequences[A].clips).toBe(inner.clips);
    }
    // A track for a sequence the project does not have is shown nowhere.
    const stray = makeTrack('video', 0, undefined, 'gone');
    const out = applyEdits(p, [{ op: 'addTrack', track: stray }]);
    expect(out.sequences).toBe(p.sequences);
    // A track that names no sequence, as a document from before there were any has them, is one
    // of the main timeline.
    const { seq: _, ...bare } = makeTrack('audio', 4);
    const old = applyEdits(inner, [{ op: 'addTrack', track: bare as Track }]);
    expect(old.sequences[MAIN].tracks[bare.id]).toEqual({ ...bare, seq: MAIN });
    expect(Object.hasOwn(old.tracks, bare.id)).toBe(false);
  });

  it('keeps an id for one track: the main timeline keeps its own, any other sequence gives it up', () => {
    const { p, v1, av } = nested();
    const b = applyEdits(p, [{ op: 'addSequence', sequence: { id: 'b', name: 'B', createdAt: 0 } }]);
    // A track of the main timeline stays there.
    const kept = applyEdits(b, [{ op: 'addTrack', track: { ...v1, seq: A, name: 'Taken' } }]);
    expect(kept.tracks[v1.id]).toBe(v1);
    expect(Object.hasOwn(kept.sequences[A].tracks, v1.id)).toBe(false);
    // A track of one compound clip added to another, or to the main timeline, is there and no longer here.
    const moved = applyEdits(b, [{ op: 'addTrack', track: { ...av, seq: 'b' } }]);
    expect(moved.sequences.b.tracks[av.id].seq).toBe('b');
    expect(Object.hasOwn(moved.sequences[A].tracks, av.id)).toBe(false);
    const toMain = applyEdits(b, [{ op: 'addTrack', track: { ...av, seq: MAIN } }]);
    expect(toMain.tracks[av.id].seq).toBe(MAIN);
    expect(Object.hasOwn(toMain.sequences[A].tracks, av.id)).toBe(false);
    // Added again where it is, it is replaced.
    const again = applyEdits(b, [{ op: 'addTrack', track: { ...av, name: 'Again' } }]);
    expect(again.sequences[A].tracks[av.id].name).toBe('Again');
    for (const q of [kept, moved, toMain, again]) wellFormed(q);
  });

  it('changes and removes a track in whichever sequence has it, and never moves one', () => {
    const { p, av, v2 } = nested();
    const inner = viewOf(p, A);
    for (const from of [p, inner]) {
      const out = applyEdits(from, [
        { op: 'updateTrack', id: av.id, patch: { name: 'Inside', locked: true, seq: MAIN } },
        { op: 'updateTrack', id: v2.id, patch: { name: 'Outside', seq: A } },
        { op: 'updateTrack', id: 'gone', patch: { name: 'Nowhere' } },
      ]);
      wellFormed(out);
      expect(out.sequences[A].tracks[av.id]).toEqual({ ...av, name: 'Inside', locked: true });
      expect(out.sequences[MAIN].tracks[v2.id]).toEqual({ ...v2, name: 'Outside' });
      expect(Object.keys(out.sequences[MAIN].tracks)).toEqual(Object.keys(p.tracks));
      expect(Object.keys(out.sequences[A].tracks)).toEqual(Object.keys(inner.tracks));

      const removed = applyEdits(from, [
        { op: 'removeTrack', id: av.id },
        { op: 'removeTrack', id: v2.id },
        { op: 'removeTrack', id: 'gone' },
      ]);
      wellFormed(removed);
      expect(Object.keys(removed.sequences[A].tracks)).toEqual(['aa']);
      expect(Object.hasOwn(removed.sequences[MAIN].tracks, v2.id)).toBe(false);
    }
    // Nothing to change: nothing is copied.
    const same = applyEdits(p, [
      { op: 'updateTrack', id: 'gone', patch: { name: 'Nowhere' } },
      { op: 'removeTrack', id: 'gone' },
    ]);
    expect(same.sequences).toBe(p.sequences);
    expect(same.tracks).toBe(p.tracks);
  });

  it('puts a new clip into the sequence of its track', () => {
    const { p, av, v2 } = nested();
    const inner = viewOf(p, A);
    const inside = makeClip('video', av.id, { id: 'inside', start: 300, duration: 10 });
    const outside = makeClip('video', v2.id, { id: 'outside', start: 300, duration: 10 });
    for (const from of [p, inner]) {
      const out = applyEdits(from, [
        { op: 'addClip', clip: inside },
        { op: 'addClip', clip: outside },
      ]);
      wellFormed(out);
      expect(out.sequences[A].clips.inside).toBe(inside);
      expect(out.sequences[MAIN].clips.outside).toBe(outside);
      expect(Object.hasOwn(out.sequences[MAIN].clips, 'inside')).toBe(false);
      expect(Object.hasOwn(out.sequences[A].clips, 'outside')).toBe(false);
      expect(out.sequences[A].tracks).toBe(inner.tracks);
      expect(out.sequences[MAIN].tracks).toBe(p.tracks);
    }
    // A clip on a track that was added in the same list goes where that track went.
    const track = makeTrack('video', 3, undefined, A);
    const withTrack = applyEdits(p, [
      { op: 'addTrack', track },
      { op: 'addClip', clip: { ...inside, trackId: track.id } },
    ]);
    expect(withTrack.sequences[A].clips.inside.trackId).toBe(track.id);
    // On a track that is nowhere, a clip is with the sequence that is shown, as it always was.
    const stray = makeClip('video', 'no-track', { id: 'stray' });
    expect(applyEdits(p, [{ op: 'addClip', clip: stray }]).clips.stray).toBe(stray);
    expect(applyEdits(inner, [{ op: 'addClip', clip: stray }]).clips.stray).toBe(stray);
    expect(applyEdits(inner, [{ op: 'addClip', clip: stray }]).sequences[MAIN]).toBe(p.sequences[MAIN]);
    // Added again on a track of another sequence, a clip is there and nowhere else.
    const again = applyEdits(p, [{ op: 'addClip', clip: { ...p.clips.plain, trackId: av.id } }]);
    expect(findClip(again, 'plain')?.seq).toBe(A);
    expect(Object.hasOwn(again.clips, 'plain')).toBe(false);
    expect(everyClip(again)).toHaveLength(6);
  });

  it('changes and removes a clip in whichever sequence has it', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    for (const from of [p, inner]) {
      const out = applyEdits(from, [
        { op: 'updateClip', id: 'shot1', patch: { opacity: 0.5 } },
        { op: 'updateClip', id: 'plain', patch: { opacity: 0.25 } },
        { op: 'updateClip', id: 'gone', patch: { opacity: 0 } },
        { op: 'removeClip', id: 'sound1' },
        { op: 'removeClip', id: 'snd' },
        { op: 'removeClip', id: 'gone' },
      ]);
      wellFormed(out);
      expect(out.seq).toBe(from.seq);
      expect(out.sequences[A].clips.shot1).toEqual({ ...inner.clips.shot1, opacity: 0.5 });
      expect(out.sequences[MAIN].clips.plain).toEqual({ ...p.clips.plain, opacity: 0.25 });
      expect(Object.keys(out.sequences[A].clips).sort()).toEqual(['shot1', 'shot2']);
      expect(Object.keys(out.sequences[MAIN].clips).sort()).toEqual(['pic', 'plain']);
      expect(out.sequences[A].clips.shot2).toBe(inner.clips.shot2);
    }
    // An edit of the main timeline alone, made from inside: the open sequence is the object it was.
    const outside = applyEdits(inner, [{ op: 'updateClip', id: 'plain', patch: { start: 3 } }]);
    expect(outside.sequences[A]).toBe(p.sequences[A]);
    expect(outside.clips).toBe(inner.clips);
    // Nothing to change: nothing is copied.
    const same = applyEdits(p, [
      { op: 'updateClip', id: 'gone', patch: { opacity: 0 } },
      { op: 'removeClip', id: 'gone' },
    ]);
    expect(same.sequences).toBe(p.sequences);
    expect(same.clips).toBe(p.clips);
  });

  it('moves a clip to another sequence when it is given a track there', () => {
    const { p, av, aa, v2, a1 } = nested();
    const inner = viewOf(p, A);
    for (const from of [p, inner]) {
      // In: the way a compound clip is made, with the track and nothing else written.
      const made = applyEdits(from, [{ op: 'updateClip', id: 'plain', patch: { trackId: av.id } }]);
      wellFormed(made);
      expect(Object.hasOwn(made.sequences[MAIN].clips, 'plain')).toBe(false);
      expect(made.sequences[A].clips.plain).toEqual({ ...p.clips.plain, trackId: av.id });
      expect(findClip(made, 'plain')?.seq).toBe(A);
      expect(everyClip(made)).toHaveLength(6);
      expect(sequenceSpan(made, A)).toEqual({ start: 0, end: 220 });

      // Out again: the way it is taken back.
      const back = applyEdits(made, [{ op: 'updateClip', id: 'plain', patch: { trackId: v2.id } }]);
      wellFormed(back);
      expect(back.sequences[MAIN].clips.plain).toEqual(p.clips.plain);
      expect(Object.hasOwn(back.sequences[A].clips, 'plain')).toBe(false);

      // With other fields in the same patch, and several clips in one list.
      const many = applyEdits(from, [
        { op: 'updateClip', id: 'shot1', patch: { trackId: v2.id, start: 500 } },
        { op: 'updateClip', id: 'sound1', patch: { trackId: a1.id, start: 500 } },
        { op: 'updateClip', id: 'snd', patch: { trackId: aa.id } },
      ]);
      wellFormed(many);
      expect(Object.keys(many.sequences[MAIN].clips).sort()).toEqual(['pic', 'plain', 'shot1', 'sound1']);
      expect(Object.keys(many.sequences[A].clips).sort()).toEqual(['shot2', 'snd']);
      expect(many.sequences[MAIN].clips.shot1.start).toBe(500);
      // The tracks themselves stayed where they were.
      expect(many.sequences[MAIN].tracks).toBe(p.tracks);
      expect(many.sequences[A].tracks).toBe(inner.tracks);
    }
    // Onto a track of its own sequence, or onto one that is nowhere, it stays in its sequence.
    const stay = applyEdits(p, [
      { op: 'updateClip', id: 'shot1', patch: { trackId: aa.id } },
      { op: 'updateClip', id: 'shot2', patch: { trackId: 'no-track' } },
    ]);
    expect(Object.keys(stay.sequences[A].clips).sort()).toEqual(['shot1', 'shot2', 'sound1']);
    expect(stay.sequences[A].clips.shot2.trackId).toBe('no-track');
    expect(stay.sequences[MAIN]).toBe(p.sequences[MAIN]);
  });

  it('has a clip follow its track, whichever of the two a list of edits names first', () => {
    const { p, av } = nested();
    const inner = viewOf(p, A);
    const b = applyEdits(p, [{ op: 'addSequence', sequence: { id: 'b', name: 'B', createdAt: 0 } }]);
    // A clip added before the track it is on: once the track is there, the clip is with it.
    const late = { ...makeTrack('video', 5, undefined, A), id: 'late' };
    const early = makeClip('video', late.id, { id: 'early', start: 300, duration: 10 });
    const edits: Edit[] = [
      { op: 'addClip', clip: early },
      { op: 'addTrack', track: late },
    ];
    for (const from of [p, inner, viewOf(b, 'b')]) {
      const out = applyEdits(from, edits);
      wellFormed(out);
      expect(findClip(out, 'early')).toEqual({ clip: early, seq: A });
      expect(everyClip(out).filter((c) => c.id === 'early')).toHaveLength(1);
      // The same project as with the track first.
      expect(everySequence(out)).toEqual(everySequence(applyEdits(from, [edits[1], edits[0]])));
    }
    // So is a clip that was moved onto the track before the track was there.
    for (const from of [p, inner]) {
      const moved = applyEdits(from, [
        { op: 'updateClip', id: 'plain', patch: { trackId: late.id } },
        { op: 'addTrack', track: late },
      ]);
      wellFormed(moved);
      expect(findClip(moved, 'plain')?.seq).toBe(A);
      expect(Object.hasOwn(moved.sequences[MAIN].clips, 'plain')).toBe(false);
    }
    // A track that goes to another sequence takes its clips along.
    const taken = applyEdits(b, [{ op: 'addTrack', track: { ...av, seq: 'b' } }]);
    wellFormed(taken);
    expect(Object.keys(taken.sequences.b.clips).sort()).toEqual(['shot1', 'shot2']);
    expect(Object.keys(taken.sequences[A].clips)).toEqual(['sound1']);
    expect(taken.sequences[MAIN]).toBe(b.sequences[MAIN]);
    // A track the main timeline keeps takes nothing from it.
    const kept = applyEdits(p, [{ op: 'addTrack', track: { ...p.tracks[p.clips.plain.trackId], seq: A } }]);
    expect(kept.sequences).toBe(p.sequences);
    // A track added where its clips are, or to a project of one timeline, moves no clip: the
    // clips are the record they were.
    const here = applyEdits(inner, [{ op: 'addTrack', track: makeTrack('video', 6, undefined, A) }]);
    expect(here.clips).toBe(inner.clips);
    expect(here.sequences[MAIN]).toBe(p.sequences[MAIN]);
    const f = fixture();
    const stray = makeClip('video', 'later', { id: 'stray' });
    const one = applyEdits(f.p, [{ op: 'addClip', clip: stray }]);
    const added = applyEdits(one, [{ op: 'addTrack', track: { ...makeTrack('video', 4), id: 'later' } }]);
    expect(added.clips).toBe(one.clips);
    expect(added.clips.stray).toBe(stray);
  });

  it('makes a compound clip of clips in one list of edits, and the picture of it is whole', () => {
    // The edits of the operation that makes one: a sequence, its tracks, the clips moved onto
    // them by their track alone, and the two halves in their place.
    const f = fixture();
    const shot = makeClip('video', f.v1.id, { id: 'shot', assetId: 'asset1', start: 40, duration: 50 });
    const sound = makeClip('audio', f.a1.id, { id: 'sound', assetId: 'asset1', start: 40, duration: 50 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: shot },
      { op: 'addClip', clip: sound },
    ]);
    const iv = makeTrack('video', 0, undefined, 'made');
    const ia = makeTrack('audio', 0, undefined, 'made');
    const half = { seqId: 'made', start: 40, duration: 50, sourceIn: framesToSeconds(40, p.settings) };
    const edits: Edit[] = [
      { op: 'addSequence', sequence: { id: 'made', name: 'Compound 1', createdAt: 1 } },
      { op: 'addTrack', track: iv },
      { op: 'addTrack', track: ia },
      { op: 'updateClip', id: 'shot', patch: { trackId: iv.id } },
      { op: 'updateClip', id: 'sound', patch: { trackId: ia.id } },
      { op: 'addClip', clip: makeClip('video', f.v1.id, { id: 'pic', ...half }) },
      { op: 'addClip', clip: makeClip('audio', f.a1.id, { id: 'snd', ...half }) },
    ];
    const out = applyEdits(frozen(p), edits);
    wellFormed(out);
    expect(Object.keys(out.clips).sort()).toEqual(['pic', 'snd']);
    expect(Object.keys(out.sequences.made.clips).sort()).toEqual(['shot', 'sound']);
    expect(out.sequences.made.clips.shot).toEqual({ ...shot, trackId: iv.id });
    expect(sequenceSpan(out, 'made')).toEqual({ start: 40, end: 90 });
    expect(instanceState(out, out.clips.pic)).toBe('ok');
    for (let f2 = 0; f2 < 50; f2++) expect(innerFrameAt(out.clips.pic, f2, out)).toBe(40 + f2);
    expect(trimRange(out, ['pic'], 'end', false).max).toBe(0);
    // From inside the new compound clip the same edits give the same project.
    expect(rootOf(viewOf(out, 'made'))).toBe(out);
  });

  it('keeps markers on the main timeline, from wherever they are set', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    const marker = { id: 'm1', frame: 12, name: 'Beat', color: '#ef4444', note: '' };
    for (const from of [p, inner]) {
      const set = applyEdits(from, [{ op: 'setMarker', marker }]);
      wellFormed(set);
      expect(set.sequences[MAIN].markers).toEqual({ m1: marker });
      expect(set.sequences[A].markers).toEqual({});
      expect(set.sequences[A]).toBe(p.sequences[A]);
      expect(set.sequences[MAIN].clips).toBe(p.clips);
      const removed = applyEdits(viewOf(set, from.seq), [
        { op: 'removeMarker', id: 'm1' },
        { op: 'removeMarker', id: 'gone' },
      ]);
      wellFormed(removed);
      expect(removed.sequences[MAIN].markers).toEqual({});
    }
    expect(applyEdits(inner, [{ op: 'setMarker', marker }]).markers).toEqual({});
    expect(applyEdits(p, [{ op: 'setMarker', marker }]).markers).toEqual({ m1: marker });
  });

  it('shows the main timeline once the sequence that was shown is removed', () => {
    const { p } = nested();
    const inner = viewOf(p, A);
    const out = applyEdits(inner, [
      { op: 'updateClip', id: 'plain', patch: { start: 9 } },
      { op: 'removeSequence', id: A },
    ]);
    wellFormed(out);
    expect(out.seq).toBe(MAIN);
    expect(Object.keys(out.sequences)).toEqual([MAIN]);
    expect(out.clips.plain.start).toBe(9);
    expect(out.tracks).toBe(p.tracks);
    // A view of a sequence that was never there keeps showing nothing.
    const none = applyEdits(viewOf(p, 'gone'), [{ op: 'updateClip', id: 'plain', patch: { start: 9 } }]);
    expect(none.seq).toBe('gone');
    expect(none.clips).toEqual({});
    expect(rootOf(none).clips.plain.start).toBe(9);
  });

  it('gives back the project it was given when there is nothing to apply', () => {
    const { p } = nested();
    expect(applyEdits(p, [])).toBe(p);
    expect(applyEdits(viewOf(p, A), [])).toBe(viewOf(p, A));
  });

  it('writes to nothing it was given', () => {
    const { p, av, v2 } = nested();
    const track = makeTrack('video', 9, undefined, A);
    const edits: Edit[] = [
      { op: 'settings', patch: { name: 'Frozen' } },
      { op: 'addSequence', sequence: { id: 'b', name: 'B', createdAt: 0 } },
      { op: 'addSequence', sequence: { id: A, name: 'Again', createdAt: 0 } },
      { op: 'updateSequence', id: A, patch: { name: 'Renamed' } },
      { op: 'addTrack', track },
      { op: 'addTrack', track: makeTrack('audio', 9) },
      { op: 'updateTrack', id: av.id, patch: { muted: true } },
      { op: 'updateTrack', id: v2.id, patch: { muted: true } },
      { op: 'addClip', clip: makeClip('video', track.id, { id: 'new' }) },
      { op: 'updateClip', id: 'shot1', patch: { start: 1 } },
      { op: 'updateClip', id: 'plain', patch: { trackId: av.id } },
      { op: 'updateClip', id: 'shot2', patch: { trackId: v2.id } },
      { op: 'removeClip', id: 'sound1' },
      { op: 'removeClip', id: 'pic' },
      { op: 'setMarker', marker: { id: 'm', frame: 1, name: '', color: '#ef4444', note: '' } },
      { op: 'removeMarker', id: 'm' },
      { op: 'removeTrack', id: 'aa' },
      { op: 'removeTrack', id: v2.id },
      { op: 'removeSequence', id: 'b' },
    ];
    for (const from of [p, viewOf(p, A)]) {
      const before = JSON.stringify(from);
      const out = applyEdits(frozen(from), edits);
      wellFormed(out);
      expect(JSON.stringify(from)).toBe(before);
      expect(out.settings.name).toBe('Frozen');
    }
    // One at a time as well, so that each edit meets records that are not its own.
    for (const e of edits) {
      for (const from of [p, viewOf(p, A)]) wellFormed(applyEdits(frozen(from), [e]));
    }
  });

  it('gives the same project from every view, in whatever order a list names tracks and the clips on them', () => {
    const rnd = random(23);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
    /**
     * Edits that add sequences, add tracks to them or move tracks between them, add clips to the
     * tracks and move clips between tracks: the new sequences first, the rest in any order.
     */
    const some = (n: number, tag: string, seqs: ID[], tracks: Track[], clips: Clip[]): Edit[] => {
      const first: Edit[] = [];
      const rest: Edit[] = [];
      for (let i = 0; i < n; i++) {
        const roll = rnd();
        if (roll < 0.15) {
          seqs.push(`${tag}s${i}`);
          first.push({ op: 'addSequence', sequence: { id: `${tag}s${i}`, name: 'Compound', createdAt: i } });
        } else if (roll < 0.35) {
          const kind = rnd() < 0.7 ? 'video' : 'audio';
          tracks.push({ ...makeTrack(kind, i, undefined, pick(seqs)), id: `${tag}t${i}` });
          rest.push({ op: 'addTrack', track: tracks[tracks.length - 1] });
        } else if (roll < 0.42 && tracks.length) {
          rest.push({ op: 'addTrack', track: { ...pick(tracks), seq: pick(seqs) } });
        } else if (roll < 0.75 && tracks.length) {
          const shows = rnd() < 0.3 && seqs.length > 1 ? pick(seqs.slice(1)) : null;
          clips.push(makeClip('video', pick(tracks).id, { id: `${tag}c${i}`, start: i * 10, seqId: shows }));
          rest.push({ op: 'addClip', clip: clips[clips.length - 1] });
        } else if (clips.length && tracks.length) {
          const patch = rnd() < 0.6 ? { trackId: pick(tracks).id } : { start: Math.floor(rnd() * 900) };
          rest.push({ op: 'updateClip', id: pick(clips).id, patch });
        }
      }
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      return [...first, ...rest];
    };
    let moved = 0;
    for (let round = 0; round < 400; round++) {
      const seqs = [MAIN];
      const tracks: Track[] = [];
      const clips: Clip[] = [];
      const p = frozen(applyEdits(emptyProject(), some(14, 'a', seqs, tracks, clips)));
      const edits = frozen(some(10, 'b', seqs, tracks, clips));
      if (!edits.length) continue;
      const out = applyEdits(p, edits);
      wellFormed(out);
      // Every clip is there once, in the sequence of its track.
      const home = new Map<ID, ID>();
      for (const q of Object.values(out.sequences))
        for (const t of Object.values(q.tracks)) home.set(t.id, q.id);
      const seen = new Set<ID>();
      for (const q of Object.values(out.sequences)) {
        for (const c of Object.values(q.clips)) {
          expect(home.get(c.trackId)).toBe(q.id);
          expect(seen.has(c.id)).toBe(false);
          seen.add(c.id);
          if (findClip(p, c.id) && findClip(p, c.id)?.seq !== q.id) moved++;
        }
      }
      for (const id of Object.keys(p.sequences)) {
        const other = applyEdits(viewOf(p, id), edits);
        wellFormed(other);
        expect(other.seq).toBe(id);
        expect(other.sequences).toEqual(out.sequences);
      }
    }
    expect(moved).toBeGreaterThan(80);
  });

  describe('to a copy with records changed by hand', () => {
    it('goes by the copy on the main timeline', () => {
      const { p, v2 } = nested();
      const dragged = { ...p.clips.plain, start: 700 };
      const q: Project = { ...p, clips: { ...p.clips, plain: dragged } };
      // The clip as the copy has it is the one that is changed.
      const out = applyEdits(q, [{ op: 'updateClip', id: 'plain', patch: { opacity: 0.5 } }]);
      wellFormed(out);
      expect(out.clips.plain).toEqual({ ...dragged, opacity: 0.5 });
      expect(out.sequences[A]).toBe(p.sequences[A]);
      // An edit that touches none of its clips still gives a project whose sequences say what its
      // records say.
      for (const edits of [
        [{ op: 'settings', patch: { name: 'Preview' } }],
        [{ op: 'updateClip', id: 'shot1', patch: { start: 101 } }],
        [{ op: 'updateTrack', id: v2.id, patch: { locked: true } }],
        [{ op: 'addSequence', sequence: { id: 'b', name: 'B', createdAt: 0 } }],
      ] as Edit[][]) {
        const next = applyEdits(q, edits);
        wellFormed(next);
        expect(next.clips.plain).toBe(dragged);
        expect(next.sequences[MAIN].clips.plain).toBe(dragged);
      }
      // A clip that only the copy has can be changed, and one that it has dropped cannot.
      const { pic: _, ...rest } = p.clips;
      const extra = makeClip('video', v2.id, { id: 'extra', start: 900, duration: 5 });
      const r: Project = { ...p, clips: { ...rest, extra } };
      const changed = applyEdits(r, [
        { op: 'updateClip', id: 'extra', patch: { start: 901 } },
        { op: 'updateClip', id: 'pic', patch: { start: 1 } },
        { op: 'removeClip', id: 'pic' },
      ]);
      wellFormed(changed);
      expect(changed.clips.extra.start).toBe(901);
      expect(Object.hasOwn(changed.clips, 'pic')).toBe(false);
      expect(findClip(changed, 'pic')).toBeNull();
    });

    it('goes by the copy inside a compound clip', () => {
      const { p, av, v2 } = nested();
      const inner = viewOf(p, A);
      const dragged = { ...inner.clips.shot2, start: 400 };
      const q: Project = { ...inner, clips: { ...inner.clips, shot2: dragged } };
      const out = applyEdits(q, [{ op: 'updateClip', id: 'shot2', patch: { opacity: 0.5 } }]);
      wellFormed(out);
      expect(out.seq).toBe(A);
      expect(out.clips.shot2).toEqual({ ...dragged, opacity: 0.5 });
      expect(out.sequences[MAIN]).toBe(p.sequences[MAIN]);
      expect(sequenceSpan(out, A)).toEqual({ start: 100, end: 460 });

      for (const edits of [
        [{ op: 'settings', patch: { name: 'Preview' } }],
        [{ op: 'updateClip', id: 'plain', patch: { start: 3 } }],
        [{ op: 'updateTrack', id: av.id, patch: { locked: true } }],
        [{ op: 'removeSequence', id: 'gone' }],
      ] as Edit[][]) {
        const next = applyEdits(q, edits);
        wellFormed(next);
        expect(next.seq).toBe(A);
        expect(next.clips.shot2).toBe(dragged);
        expect(rootOf(next).sequences[A].clips.shot2).toBe(dragged);
      }
      // A copy with a track of its own: a clip moved onto it from the main timeline lands inside.
      const lane = makeTrack('video', 4, undefined, A);
      const r: Project = { ...inner, tracks: { ...inner.tracks, [lane.id]: lane } };
      const moved = applyEdits(r, [{ op: 'updateClip', id: 'plain', patch: { trackId: lane.id } }]);
      wellFormed(moved);
      expect(moved.clips.plain.trackId).toBe(lane.id);
      expect(Object.hasOwn(moved.sequences[MAIN].clips, 'plain')).toBe(false);
      // And one moved out of the copy takes the copy's version of it along.
      const outwards = applyEdits(q, [{ op: 'updateClip', id: 'shot2', patch: { trackId: v2.id } }]);
      wellFormed(outwards);
      expect(outwards.sequences[MAIN].clips.shot2).toEqual({ ...dragged, trackId: v2.id });
      expect(Object.hasOwn(outwards.clips, 'shot2')).toBe(false);
    });
  });

  it('leaves a project without compound clips with one sequence, its own', () => {
    const f = fixture();
    const clip = makeClip('video', f.v1.id, { start: 0, duration: 10 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip },
      { op: 'updateClip', id: clip.id, patch: { start: 5 } },
      { op: 'updateTrack', id: f.v2.id, patch: { hidden: true } },
      { op: 'setMarker', marker: { id: 'm', frame: 1, name: '', color: '#ef4444', note: '' } },
    ]);
    wellFormed(p);
    expect(Object.keys(p.sequences)).toEqual([MAIN]);
    expect(p.seq).toBe(MAIN);
    expect(everyClip(p)).toEqual([p.clips[clip.id]]);
    for (const t of Object.values(p.tracks)) expect(t.seq).toBe(MAIN);
  });
});

describe('an id made of two others', () => {
  const ALPHABET = /^[0-9a-zA-Z]{12}$/;

  it('is the same for the same two ids, here and anywhere', () => {
    // Two people who take the same compound clip apart at the same moment must arrive at the
    // same ids, in whatever version of the code. These are never to change.
    expect(derivedId('a', 'b')).toBe('gpzBgfV7PyY6');
    expect(derivedId('b', 'a')).toBe('DS3mgo48fTRK');
    expect(derivedId('', '')).toBe('Z64d9NQc8TdT');
    expect(derivedId('ab', 'c')).toBe('fI189eK2SdsF');
    expect(derivedId('a', 'bc')).toBe('Ippxp9jNrOFb');
    const [a, b] = [newId(), newId()];
    expect(derivedId(a, b)).toBe(derivedId(a, b));
  });

  it('looks like any other id', () => {
    for (let i = 0; i < 2000; i++) {
      const id = derivedId(newId(), newId());
      expect(id).toMatch(ALPHABET);
      expect(id).toHaveLength(newId().length);
    }
    // Whatever goes in: long text, text outside the alphabet, nothing.
    for (const [a, b] of [
      ['', 'x'],
      ['x', ''],
      ['a'.repeat(5000), 'b'],
      ['clip/with spaces', 'трек'],
      ['𝒳', '\u0000'],
    ]) {
      expect(derivedId(a, b)).toMatch(ALPHABET);
    }
  });

  it('depends on both ids, on their order and on where one ends and the other begins', () => {
    const a = 'k3Jd92mQpL0x';
    const b = 'Zq81nB5tYw2e';
    const ids = new Set([
      derivedId(a, b),
      derivedId(b, a),
      derivedId(a, a),
      derivedId(b, b),
      derivedId(a + b[0], b.slice(1)),
      derivedId(a.slice(0, -1), a.at(-1) + b),
      derivedId(a + b, ''),
      derivedId('', a + b),
      derivedId(a, `${b} `),
    ]);
    expect(ids.size).toBe(9);
  });

  it('is spread like a random one: no two alike among many, every character in every place', () => {
    const rnd = random(99);
    const text = () => {
      let out = '';
      for (let i = 0; i < 12; i++)
        out += '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(rnd() * 62)];
      return out;
    };
    const n = 60000;
    const seen = new Set<string>();
    const counts = Array.from({ length: 12 }, () => new Map<string, number>());
    // Ids of one clip taken with many others, and ids that differ in a single character, are as
    // far apart as any.
    const half = text();
    for (let i = 0; i < n; i++) {
      const id =
        i % 3 === 0
          ? derivedId(half, text())
          : i % 3 === 1
            ? derivedId(text(), text())
            : derivedId(half, `clip${i}`);
      seen.add(id);
      for (let k = 0; k < 12; k++) counts[k].set(id[k], (counts[k].get(id[k]) ?? 0) + 1);
    }
    expect(seen.size).toBe(n);
    const mean = n / 62;
    for (const place of counts) {
      expect(place.size).toBe(62);
      // Each character about n/62 times: within a fifth of that, some six standard deviations.
      for (const count of place.values()) expect(Math.abs(count - mean)).toBeLessThan(mean / 5);
    }
    // One character changed in either id changes about every character of the result.
    let same = 0;
    const trials = 3000;
    for (let i = 0; i < trials; i++) {
      const [x, y] = [text(), text()];
      const at = i % 12;
      const changed = y.slice(0, at) + (y[at] === 'x' ? 'y' : 'x') + y.slice(at + 1);
      const [one, other] =
        i % 2 ? [derivedId(x, y), derivedId(x, changed)] : [derivedId(y, x), derivedId(changed, x)];
      for (let k = 0; k < 12; k++) if (one[k] === other[k]) same++;
    }
    // By chance one place in 62 stays as it was.
    expect(same / (trials * 12)).toBeLessThan(0.03);
    expect(same / (trials * 12)).toBeGreaterThan(0.008);
  });
});
