import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  FILE_SCHEMA,
  MAIN,
  ProjectStore,
  SCHEMA_VERSION,
  SETTINGS_SCHEMA,
  makeClip,
  makeTrack,
  parseProjectFile,
  projectOf,
  serializeProject,
  whyNotRead,
  viewOf,
} from '../src';
import type { Edit, ID, Project } from '../src';
import {
  clipsIn,
  compound,
  fork,
  hidden,
  innerId,
  mapOf,
  open,
  pictureOf,
  scene,
  soundOf,
  sync,
  wellFormed,
} from './store-sequences-helpers';

const NOTHING = { changed: false, dropped: 0 };
const schemaOf = (s: ProjectStore): unknown => s.doc.getMap('meta').get('schema');

/** The scene with the compound clips `X` (of `v1a` and `a1a`) and `Y` (of `v2a`) made in it. */
function compounds() {
  const made = scene();
  const { s, v1, v2, a1 } = made;
  s.commit(compound(s.get(), ['v1a', 'a1a'], 'X'));
  s.commit(compound(s.get(), ['v2a'], 'Y'));
  return { ...made, xv: innerId('X', v1), xa: innerId('X', a1), yv: innerId('Y', v2) };
}

/** What a project file holds, read as plain JSON. */
interface FileJson {
  format: string;
  schema: number;
  project: Record<string, Record<ID, Record<string, unknown>>> & {
    sequences?: Record<
      ID,
      { name: string; createdAt: number; tracks: Record<ID, object>; clips: Record<ID, object> }
    >;
  };
}
const fileOf = (text: string): FileJson => JSON.parse(text) as FileJson;

/** A project file with `project` in it, saying it is of the layout `schema` (nothing, when left out). */
const file = (project: object, schema?: unknown): string =>
  JSON.stringify({ format: 'tandem-project', ...(schema === undefined ? {} : { schema }), project });

/** What a project read from a file has to be: its main timeline, every clip on a track of its own sequence. */
function sound(p: Project): void {
  expect(p.seq).toBe(MAIN);
  expect(p.tracks).toBe(p.sequences[MAIN].tracks);
  expect(p.clips).toBe(p.sequences[MAIN].clips);
  expect(p.markers).toBe(p.sequences[MAIN].markers);
  const tracks = new Set<ID>();
  const clips = new Set<ID>();
  for (const [id, q] of Object.entries(p.sequences)) {
    expect(q.id).toBe(id);
    for (const [key, t] of Object.entries(q.tracks)) {
      expect([t.id, t.seq]).toEqual([key, id]);
      expect(tracks.has(key)).toBe(false);
      tracks.add(key);
    }
    for (const [key, c] of Object.entries(q.clips)) {
      expect(c.id).toBe(key);
      expect(Object.hasOwn(q.tracks, c.trackId)).toBe(true);
      expect(clips.has(key)).toBe(false);
      clips.add(key);
    }
  }
}

describe('a project file with compound clips', () => {
  it('holds each compound clip with its tracks and clips, and reads back as the project it was written from', () => {
    const { s, v1, a1, xv, xa, yv } = compounds();
    const text = serializeProject(s.get());
    const json = fileOf(text);
    expect(json.format).toBe('tandem-project-2');
    expect(json.schema).toBe(2);
    expect(Object.keys(json.project)).toEqual([
      'settings',
      'assets',
      'tracks',
      'clips',
      'folders',
      'markers',
      'sequences',
    ]);
    // The main timeline is laid out as it always was.
    expect(Object.keys(json.project.tracks).sort()).toEqual(Object.keys(s.root().tracks).sort());
    for (const t of Object.values(json.project.tracks)) expect(t).not.toHaveProperty('seq');
    expect(Object.keys(json.project.clips).sort()).toEqual(
      ['a1b', 'v1b', pictureOf('X'), soundOf('X'), pictureOf('Y')].sort(),
    );
    for (const id of ['a1b', 'v1b']) expect(json.project.clips[id]).not.toHaveProperty('seqId');
    expect(json.project.clips[pictureOf('X')]).toMatchObject({ seqId: 'X', assetId: null, trackId: v1.id });
    expect(json.project.clips[soundOf('X')]).toMatchObject({ seqId: 'X', assetId: null, trackId: a1.id });
    expect(Object.keys(json.project.markers)).toEqual(['beat']);
    // Each compound clip: what it is called, when it was made, its tracks and the clips on them.
    const { sequences } = json.project;
    expect(Object.keys(sequences!).sort()).toEqual(['X', 'Y']);
    expect(Object.keys(sequences!.X)).toEqual(['name', 'createdAt', 'tracks', 'clips']);
    expect(sequences!.X).toMatchObject({ name: 'Compound X', createdAt: 1000 });
    expect(Object.keys(sequences!.X.tracks).sort()).toEqual([xv, xa].sort());
    for (const q of Object.values(sequences!)) {
      for (const t of Object.values(q.tracks)) expect(t).not.toHaveProperty('seq');
      for (const c of Object.values(q.clips)) expect(c).not.toHaveProperty('seqId');
    }
    expect(Object.keys(sequences!.X.clips).sort()).toEqual(['a1a', 'v1a']);
    expect(sequences!.X.clips.v1a).toMatchObject({ trackId: xv, start: 0, duration: 30 });
    expect(Object.keys(sequences!.Y.tracks)).toEqual([yv]);
    expect(Object.keys(sequences!.Y.clips)).toEqual(['v2a']);

    const back = parseProjectFile(text)!;
    expect(back).toEqual(s.root());
    sound(back);
    expect(serializeProject(back)).toBe(text);
  });

  it('is the same text whichever sequence the project shows', () => {
    const { s } = compounds();
    const text = serializeProject(s.root());
    for (const seq of ['X', 'Y', MAIN]) {
      s.look(seq);
      expect(serializeProject(s.get())).toBe(text);
      expect(serializeProject(viewOf(s.root(), seq))).toBe(text);
    }
    // And what a copy changed by hand shows is what is written, inside a compound clip too.
    const inside = viewOf(s.root(), 'X');
    const moved = { ...inside, clips: { ...inside.clips, v1a: { ...inside.clips.v1a, start: 9 } } };
    expect(fileOf(serializeProject(moved)).project.sequences!.X.clips.v1a).toMatchObject({ start: 9 });
    expect(parseProjectFile(serializeProject(moved))!.sequences.X.clips.v1a.start).toBe(9);
  });

  it('opens in a project as what it was saved from', () => {
    const { s } = compounds();
    const text = serializeProject(s.get());
    const to = open(77);
    to.initIfEmpty({ name: 'Elsewhere' });
    to.replaceAll(parseProjectFile(text)!);
    expect(to.root()).toEqual(s.root());
    expect(hidden(to)).toEqual([]);
    expect(schemaOf(to)).toBe(SETTINGS_SCHEMA);
    wellFormed(to);
    expect(parseProjectFile(serializeProject(to.get()))).toEqual(s.root());
  });

  it('is a file of the layout from before when the last compound clip is gone', () => {
    const { s } = scene();
    const before = serializeProject(s.get());
    expect(fileOf(before).schema).toBe(1);
    expect(Object.keys(fileOf(before).project)).not.toContain('sequences');
    s.commit(compound(s.get(), ['v1a', 'a1a'], 'X'));
    expect(fileOf(serializeProject(s.get())).schema).toBe(2);
    s.undo();
    // The document goes on saying that it has had compound clips. The file says what it holds.
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    const after = serializeProject(s.get());
    expect(fileOf(after).schema).toBe(1);
    expect(Object.keys(fileOf(after).project)).toEqual(Object.keys(fileOf(before).project));
    expect(parseProjectFile(after)).toEqual(parseProjectFile(before));
  });

  it('says that it has compound clips for one that nothing shows, and for a clip that shows one that is gone', () => {
    const { s, v1 } = scene();
    s.commit([{ op: 'addSequence', sequence: { id: 'X', name: 'Unused', createdAt: 5 } }]);
    const unused = fileOf(serializeProject(s.get()));
    expect(unused.schema).toBe(2);
    expect(unused.project.sequences).toEqual({ X: { name: 'Unused', createdAt: 5, tracks: {}, clips: {} } });
    expect(parseProjectFile(serializeProject(s.get()))).toEqual(s.root());

    s.commit([
      { op: 'removeSequence', id: 'X' },
      {
        op: 'addClip',
        clip: makeClip('video', v1.id, { id: 'shows', start: 200, duration: 10, seqId: 'gone' }),
      },
    ]);
    const text = serializeProject(s.get());
    const dangling = fileOf(text);
    expect(dangling.schema).toBe(2);
    expect(Object.keys(dangling.project)).not.toContain('sequences');
    expect(dangling.project.clips.shows).toMatchObject({ seqId: 'gone', assetId: null });
    const back = parseProjectFile(text)!;
    expect(back).toEqual(s.root());
    expect(back.clips.shows.seqId).toBe('gone');
    expect(Object.keys(back.sequences)).toEqual([MAIN]);
  });
});

describe('a project file that someone else wrote', () => {
  const video = (order = 0) => ({ kind: 'video', name: 'V', order });
  const clip = (trackId: ID, more: object = {}) => ({
    type: 'video',
    trackId,
    start: 0,
    duration: 10,
    ...more,
  });

  it('says another word than a file without compound clips, and is read with either', () => {
    // A build from before there were compound clips reads the file when this holds, and nothing else.
    const opensInAnOldBuild = (text: string): boolean => JSON.parse(text).format === 'tandem-project';
    const { s } = compounds();
    const text = serializeProject(s.root());
    expect(opensInAnOldBuild(text)).toBe(false);
    const old = text.replace('"tandem-project-2"', '"tandem-project"');
    expect(opensInAnOldBuild(old)).toBe(true);
    for (const written of [text, old]) expect(parseProjectFile(written)).toEqual(s.root());
    // A clip whose compound clip is gone is something an old build does not know either.
    s.commit([
      { op: 'removeSequence', id: 'X' },
      { op: 'removeSequence', id: 'Y' },
    ]);
    const gone = serializeProject(s.root());
    expect(Object.keys(parseProjectFile(gone)!.sequences)).toEqual([MAIN]);
    expect(opensInAnOldBuild(gone)).toBe(false);
    // Without any it is the file it always was.
    const plain = scene().s;
    expect(serializeProject(plain.root())).toMatch(/^\{"format":"tandem-project","schema":1,"project":\{/);
    for (const format of ['tandem-project-1', 'tandem-project-3', 'tandem-project2', 'Tandem-project-2', 2]) {
      expect(parseProjectFile(text.replace('"tandem-project-2"', JSON.stringify(format)))).toBeNull();
    }
  });

  it('is refused with the reason: made by a newer version, or no project file at all', () => {
    const { s } = compounds();
    const { project } = fileOf(serializeProject(s.root()));
    const newer = whyNotRead(file(project, FILE_SCHEMA + 1));
    expect(newer).toContain('newer version of Tandem');
    for (const format of ['tandem-project', 'tandem-project-2', 'tandem-project-3']) {
      const text = JSON.stringify({ format, schema: FILE_SCHEMA + 1, project });
      expect(parseProjectFile(text)).toBeNull();
      expect(whyNotRead(text)).toBe(newer);
    }
    for (const text of [
      '',
      '{',
      'null',
      '[]',
      '7',
      `{"schema":${FILE_SCHEMA + 1}}`,
      JSON.stringify({ format: 'other', schema: FILE_SCHEMA + 1, project }),
      JSON.stringify({ format: 'tandem-project', schema: 1 }),
      JSON.stringify({ format: 'tandem-project-7', schema: 1, project }),
    ]) {
      expect(parseProjectFile(text), text).toBeNull();
      expect(whyNotRead(text), text).toBe('That is not a Tandem project file.');
    }
  });

  it('is not read when it is of a layout newer than this code knows', () => {
    const { s } = compounds();
    const { project } = fileOf(serializeProject(s.get()));
    // No file says 3, and one that does is read: every layout up to the newest is known.
    for (const schema of [2, 3, FILE_SCHEMA])
      expect(parseProjectFile(file(project, schema))).toEqual(s.root());
    for (const schema of [FILE_SCHEMA + 1, FILE_SCHEMA + 0.5, FILE_SCHEMA + 0.000001, 99, 1e308])
      expect(parseProjectFile(file(project, schema))).toBeNull();
    // What is no number names no layout, and the file is read for what it holds.
    for (const schema of [undefined, null, `${FILE_SCHEMA + 1}`, 'five', true, {}, [], 1, 0, -1]) {
      expect(parseProjectFile(file(project, schema))).toEqual(s.root());
    }
  });

  it('is read as it was before there were compound clips, when it has none', () => {
    const { s } = scene();
    const { project } = fileOf(serializeProject(s.get()));
    const plain = parseProjectFile(file(project, 1))!;
    expect(plain).toEqual(s.root());
    expect(Object.keys(plain.sequences)).toEqual([MAIN]);
    // Whatever stands where the compound clips would be.
    for (const sequences of [
      null,
      5,
      'X',
      [],
      {},
      { main: { name: 'Main' } },
      { X: null },
      { X: [] },
      { X: 'no' },
    ]) {
      const read = parseProjectFile(file({ ...project, sequences }, 2))!;
      expect(read).toEqual(plain);
      expect(Object.keys(read.sequences)).toEqual([MAIN]);
    }
    expect(parseProjectFile(file(project, FILE_SCHEMA + 1))).toBeNull();
    expect(parseProjectFile(JSON.stringify({ format: 'other', schema: 2, project }))).toBeNull();
    expect(parseProjectFile('{')).toBeNull();
  });

  it('gives each sequence the clips on its own tracks and no others, and each id to one track and one clip', () => {
    const text = file(
      {
        settings: { name: 'Hostile' },
        tracks: {
          m1: { ...video(), seq: 'A' },
          shared: video(1),
        },
        clips: {
          onMain: clip('m1'),
          twice: clip('m1', { start: 20 }),
          // On a track inside a compound clip, on a track nobody has, and showing what cannot be shown.
          strays: clip('a1'),
          lost: clip('nowhere'),
          showsMain: clip('m1', { start: 40, seqId: 'main' }),
          showsA: clip('m1', { start: 60, seqId: 'A', assetId: 'file', freeze: true }),
          title: { type: 'text', trackId: 'm1', start: 80, duration: 10, seqId: 'A' },
          showsLong: clip('m1', { start: 100, seqId: 'x'.repeat(65) }),
        },
        sequences: {
          main: {
            name: 'Not the main timeline',
            tracks: { stolen: video() },
            clips: { thief: clip('stolen') },
          },
          A: {
            name: '  First  ',
            createdAt: 7,
            tracks: {
              a1: { ...video(), seq: 'B' },
              shared: video(1),
              m1: video(2),
              bad: { kind: 'subtitle' },
            },
            clips: {
              inA: clip('a1'),
              twice: clip('a1', { start: 20 }),
              onShared: clip('shared'),
              onB: clip('b1'),
              onMainTrack: clip('m1'),
              onBad: clip('bad'),
              sound: {
                type: 'audio',
                trackId: 'a1',
                start: 30,
                duration: 10,
                seqId: 'B',
                freeze: true,
                assetId: 'f',
              },
            },
          },
          B: {
            name: 9,
            createdAt: 'yesterday',
            tracks: { b1: video(), a1: video(1) },
            clips: { inB: clip('b1'), inA: clip('b1', { start: 20 }), onA: clip('a1') },
          },
          C: { name: 'n'.repeat(300), createdAt: Infinity, tracks: 'none', clips: [clip('m1')] },
          D: { name: '   ', tracks: null },
          E: [],
          F: 'F',
          PROTO: { name: 'Polluted', tracks: { p1: video() }, clips: { inP: clip('p1') } },
        },
      },
      2,
    ).replace('"PROTO"', '"__proto__"');
    expect(text).toContain('"__proto__"');
    const p = parseProjectFile(text)!;
    sound(p);
    expect(Object.keys(p.sequences).sort()).toEqual(['A', 'B', 'C', 'D', MAIN].sort());
    expect(({} as Record<string, unknown>).name).toBeUndefined();

    // The main timeline: its tracks are its own whatever they say, and it keeps its ids.
    expect(Object.keys(p.tracks).sort()).toEqual(['m1', 'shared']);
    expect(p.tracks.m1.seq).toBe(MAIN);
    expect(Object.keys(p.clips).sort()).toEqual(
      ['onMain', 'showsA', 'showsLong', 'showsMain', 'title', 'twice'].sort(),
    );
    expect(p.clips.twice.start).toBe(20);
    expect(p.clips.showsMain.seqId).toBeNull();
    expect(p.clips.showsLong.seqId).toBeNull();
    expect(p.clips.title.seqId).toBeNull();
    expect(p.clips.showsA).toMatchObject({ seqId: 'A', assetId: null, freeze: true });

    // The first compound clip keeps what it and the main timeline do not both claim.
    const a = p.sequences.A;
    expect(a).toMatchObject({ name: 'First', createdAt: 7 });
    expect(Object.keys(a.tracks)).toEqual(['a1']);
    expect(a.tracks.a1.seq).toBe('A');
    expect(Object.keys(a.clips).sort()).toEqual(['inA', 'sound']);
    expect(a.clips.inA).toMatchObject({ trackId: 'a1', start: 0 });
    // A compound clip shown by sound: no file of its own, and never a still.
    expect(a.clips.sound).toMatchObject({ seqId: 'B', assetId: null, freeze: false });
    // The second one keeps the rest.
    const b = p.sequences.B;
    expect(b).toMatchObject({ name: 'Compound clip', createdAt: 0 });
    expect(Object.keys(b.tracks)).toEqual(['b1']);
    expect(Object.keys(b.clips)).toEqual(['inB']);
    expect(p.sequences.C.name).toBe('n'.repeat(200));
    expect(p.sequences.C).toMatchObject({ createdAt: 0, tracks: {}, clips: {} });
    expect(p.sequences.D).toMatchObject({ name: 'Compound clip', createdAt: 0, tracks: {}, clips: {} });
    for (const q of Object.values(p.sequences)) if (q.id !== MAIN) expect(q.markers).toEqual({});

    // It goes into a document as it was read, and comes out of it as it went in.
    const s = open(5);
    s.replaceAll(p);
    expect(s.root()).toEqual(p);
    expect(hidden(s)).toEqual([]);
    wellFormed(s);
    expect(parseProjectFile(serializeProject(p))).toEqual(p);
    expect(fileOf(serializeProject(p)).schema).toBe(2);
  });

  it('keeps of a project put together by hand what a document can hold', () => {
    // Two sequences that both claim a track: in a document an id is one track.
    const inner = { ...makeTrack('video', 0, 'V1', 'X'), id: 'both' };
    const mainTrack = { ...makeTrack('video', 0, 'V1'), id: 'both' };
    const base = projectOf({
      tracks: { both: mainTrack },
      clips: { m: makeClip('video', 'both', { id: 'm' }) },
    });
    const p: Project = {
      ...base,
      sequences: {
        ...base.sequences,
        X: {
          id: 'X',
          name: 'Clash',
          createdAt: 1,
          tracks: { both: inner },
          clips: { x: makeClip('video', 'both', { id: 'x', start: 50 }) },
          markers: {},
        },
      },
    };
    const s = open(5);
    s.replaceAll(p);
    expect(Object.keys(mapOf(s, 'tracks').toJSON())).toEqual(['both']);
    expect(mapOf(s, 'seqTracks').size).toBe(0);
    // Both clips name the one track there is, and are on the main timeline.
    expect(clipsIn(s, MAIN)).toEqual(['m', 'x']);
    expect(clipsIn(s, 'X')).toEqual([]);
    wellFormed(s);
  });
});

describe('a document that says how it is laid out', () => {
  it('says so from the first compound clip on, and never less', () => {
    const s = new ProjectStore();
    expect(schemaOf(s)).toBeUndefined();
    expect(s.newer).toBe(false);
    s.initIfEmpty();
    expect(schemaOf(s)).toBe(1);
    s.commit([{ op: 'settings', patch: { name: 'Still as before' } }]);
    s.commit([
      { op: 'updateSequence', id: 'X', patch: { name: 'Nothing to rename' } },
      { op: 'removeSequence', id: 'X' },
    ]);
    expect(schemaOf(s)).toBe(1);
    s.commit([{ op: 'addSequence', sequence: { id: 'X', name: 'First', createdAt: 0 } }]);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    expect(s.newer).toBe(false);
    s.undo();
    expect(Object.keys(s.get().sequences)).toEqual([MAIN]);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    s.commit([{ op: 'removeSequence', id: 'X' }]);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    expect(s.newer).toBe(false);
  });

  it('is raised by a compound clip in a document that says nothing, or nonsense, and left when it says more', () => {
    for (const [was, is] of [
      [undefined, SETTINGS_SCHEMA],
      [0, SETTINGS_SCHEMA],
      [-5, SETTINGS_SCHEMA],
      ['1', SETTINGS_SCHEMA],
      [null, SETTINGS_SCHEMA],
      [Number.NaN, SETTINGS_SCHEMA],
      [2, SETTINGS_SCHEMA],
      [SETTINGS_SCHEMA, SETTINGS_SCHEMA],
      [SCHEMA_VERSION, SCHEMA_VERSION],
    ] as const) {
      const s = open(5);
      s.initIfEmpty();
      s.doc.transact(() => {
        if (was === undefined) s.doc.getMap('meta').delete('schema');
        else s.doc.getMap('meta').set('schema', was);
      }, 'peer');
      expect(s.newer).toBe(false);
      s.commit([{ op: 'addSequence', sequence: { id: 'X', name: 'First', createdAt: 0 } }]);
      expect(schemaOf(s)).toBe(is);
      expect(Object.keys(s.get().sequences).sort()).toEqual(['X', MAIN].sort());
    }
  });

  it('is raised once, by whoever makes the first compound clip, and by both when two do at once', () => {
    const a = open(10);
    a.initIfEmpty();
    const b = fork(a, 20);
    const add = (id: ID): Edit[] => [{ op: 'addSequence', sequence: { id, name: id, createdAt: 0 } }];
    a.commit(add('X'));
    b.commit(add('Y'));
    sync(a, b);
    for (const s of [a, b, fork(a, 30)]) {
      expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
      expect(s.newer).toBe(false);
      expect(Object.keys(s.get().sequences).sort()).toEqual(['X', 'Y', MAIN].sort());
    }
    // Later ones leave it alone: nothing is written to what the document says of itself.
    let wrote = false;
    a.doc.getMap('meta').observe(() => (wrote = true));
    a.commit(add('Z'));
    expect(wrote).toBe(false);
  });
});

describe('a document that a newer version has changed', () => {
  /** How many updates the document of `s` gives out while `work` runs. */
  function updates(s: ProjectStore, work: () => void): number {
    let n = 0;
    const count = (): void => void n++;
    s.doc.on('update', count);
    work();
    s.doc.off('update', count);
    return n;
  }
  const raise = (s: ProjectStore, schema: unknown = SCHEMA_VERSION + 1): void =>
    s.doc.transact(() => void s.doc.getMap('meta').set('schema', schema), 'peer');

  it('is told from one of today by what the document says of itself', () => {
    for (const [schema, newer] of [
      [SCHEMA_VERSION + 1, true],
      [SCHEMA_VERSION + 0.5, true],
      [1e9, true],
      [Infinity, true],
      [SCHEMA_VERSION, false],
      [2, false],
      [1, false],
      [0, false],
      [-3, false],
      [Number.NaN, false],
      [String(SCHEMA_VERSION + 1), false],
      ['newer', false],
      [null, false],
      [true, false],
      [{ version: SCHEMA_VERSION + 1 }, false],
      [[SCHEMA_VERSION + 1], false],
    ] as const) {
      const doc = new Y.Doc();
      doc.getMap('meta').set('schema', schema);
      expect(new ProjectStore(doc).newer).toBe(newer);
      // The same when it comes to say so while the project is open.
      const s = open(5);
      s.initIfEmpty();
      raise(s, schema);
      expect(s.newer).toBe(newer);
    }
    const blank = new ProjectStore();
    expect(blank.newer).toBe(false);
  });

  it('is shown as far as it can be read, and nothing is written to it', () => {
    const made = compounds();
    made.s.commit([{ op: 'updateClip', id: 'v1b', patch: { start: 400 } }]);
    raise(made.s);
    // Two clips on the same frames, which a store would move apart.
    made.s.doc.transact(() => {
      const on = mapOf(made.s, 'clips');
      on.set(
        'over',
        new Y.Map(Object.entries({ type: 'video', trackId: made.v1.id, start: 400, duration: 30 })),
      );
    }, 'peer');
    const s = fork(made.s, 99);
    expect(s.newer).toBe(true);
    expect(s.root()).toEqual(new ProjectStore(made.s.doc).root());
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    wellFormed(s);
    const state = Y.encodeStateAsUpdate(s.doc);
    const before = s.get();
    let told = 0;
    s.subscribe(() => told++);
    const wrote = updates(s, () => {
      s.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 5 } }]);
      s.commit([{ op: 'addSequence', sequence: { id: 'Z', name: 'No', createdAt: 0 } }], { undoable: false });
      s.commit([{ op: 'settings', patch: { fpsNum: 60 } }]);
      s.replaceAll(scene().s.get());
      s.initIfEmpty();
      s.beginGesture();
      expect(s.undo()).toEqual(NOTHING);
      expect(s.redo()).toEqual(NOTHING);
      expect(s.resolveOverlaps()).toBe(0);
      expect(s.resolveOverlaps([99])).toBe(0);
    });
    expect(wrote).toBe(0);
    expect(told).toBe(0);
    expect(s.get()).toBe(before);
    expect(Y.encodeStateAsUpdate(s.doc)).toEqual(state);
    expect(s.canUndo).toBe(false);
    expect(s.canRedo).toBe(false);
    expect(s.undoManager.undoStack).toHaveLength(0);
    // Looking around is not writing.
    s.look('X');
    expect(s.get().seq).toBe('X');
    expect(told).toBe(1);
    expect(Y.encodeStateAsUpdate(s.doc)).toEqual(state);
    // And what others do is followed.
    made.s.doc.transact(() => mapOf(made.s, 'clips').get('v1a')!.set('start', 12), 'peer');
    sync(made.s, s);
    expect(s.get().clips.v1a.start).toBe(12);
    made.s.doc.transact(() => made.s.doc.getMap('sequences').delete('X'), 'peer');
    sync(made.s, s);
    expect(s.looking()).toBe(MAIN);
    expect(hidden(s)).toEqual(['a1a', 'v1a']);
  });

  it('is not given its first tracks when it is empty', () => {
    const doc = new Y.Doc();
    doc.getMap('meta').set('schema', SCHEMA_VERSION + 1);
    const s = new ProjectStore(doc);
    expect(updates(s, () => s.initIfEmpty({ name: 'No' }))).toBe(0);
    expect(s.isEmpty()).toBe(true);
    expect(schemaOf(s)).toBe(SCHEMA_VERSION + 1);
    expect(Object.keys(s.get().tracks)).toEqual([]);
  });

  it('stops taking edits the moment it becomes one, and takes them again when it no longer is', () => {
    const { s, v1 } = compounds();
    s.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 5 } }]);
    s.undo();
    expect([s.canUndo, s.canRedo]).toEqual([true, true]);
    // Two clips on the same frames of a track, which this session would move apart.
    s.doc.transact(() => {
      const over = { type: 'video', trackId: v1.id, start: 30, duration: 30 };
      mapOf(s, 'clips').set('over', new Y.Map(Object.entries(over)));
    }, 'peer');
    let told = 0;
    let history = 0;
    s.subscribe(() => told++);
    s.subscribeUndo(() => history++);
    const steps = s.undoManager.undoStack.length;

    raise(s);
    expect(s.newer).toBe(true);
    expect(told).toBe(1);
    expect(history).toBe(1);
    expect([s.canUndo, s.canRedo]).toEqual([false, false]);
    const before = s.get();
    expect(
      updates(s, () => {
        s.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 9 } }]);
        expect(s.undo()).toEqual(NOTHING);
        expect(s.redo()).toEqual(NOTHING);
        s.replaceAll(scene().s.get());
        expect(s.resolveOverlaps()).toBe(0);
      }),
    ).toBe(0);
    expect(s.get()).toBe(before);
    // The history is kept as it was, for when the document can be written again.
    expect(s.undoManager.undoStack).toHaveLength(steps);
    expect(s.undoManager.redoStack).toHaveLength(1);

    raise(s, 2);
    expect(s.newer).toBe(false);
    expect(told).toBe(2);
    expect(history).toBe(2);
    expect([s.canUndo, s.canRedo]).toEqual([true, true]);
    expect(s.redo()).toEqual({ changed: true, dropped: 0 });
    expect(s.get().sequences.X.clips.v1a.start).toBe(5);
    s.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 9 } }]);
    expect(s.get().sequences.X.clips.v1a.start).toBe(9);
    expect(s.resolveOverlaps()).toBe(1);
    expect(s.root().clips.v1b.trackId).not.toBe(v1.id);
  });

  it('is one for everyone at once: the session that hears of it last has written nothing in between', () => {
    const { s: a } = compounds();
    const b = fork(a, 20);
    raise(a, 7);
    expect(a.newer).toBe(true);
    expect(b.newer).toBe(false);
    b.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 5 } }]);
    sync(a, b);
    for (const s of [a, b]) {
      expect(s.newer).toBe(true);
      expect(s.get().sequences.X.clips.v1a.start).toBe(5);
      expect(s.canUndo).toBe(false);
      expect(updates(s, () => s.commit([{ op: 'removeSequence', id: 'X' }]))).toBe(0);
    }
    expect(b.root()).toEqual(a.root());
  });
});
