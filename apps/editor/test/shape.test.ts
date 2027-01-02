import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  DEFAULT_TEXT,
  emptyProject,
  findClip,
  makeClip,
  makeTrack,
  parseProjectFile,
  ProjectStore,
  serializeProject,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { captionEdge } from '@tandem/engine';
import * as engine from '@tandem/engine';
import * as Y from 'yjs';
import { fakeType } from '../../../packages/engine/test/fake-type';
import {
  barsIn,
  filledNotice,
  fillable,
  fitEdits,
  frameEdits,
  offerShape,
  reshaped,
  setFrame,
  shapeName,
  SHAPES_TO_MAKE,
  shapeNotice,
  titleEdits,
} from '../src/state/shape';
import { compound, storeOf } from './compound-stage';

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const SQUARE = { width: 1080, height: 1080 };
const POST = { width: 1080, height: 1350 };
const SCOPE = { width: 2560, height: 1080 };

const file = (id: ID, width: number, height: number, more: Partial<Asset> = {}): Asset => ({
  ...ASSET_DEFAULTS,
  ...{ id, name: `${id}.mp4`, kind: 'video', duration: 600, width, height, hasVideo: true, ...more },
});

const TRACKS = ['v1', 'v2', 'v3'].map((id, i) => ({ ...makeTrack('video', i), id }));
const FILES = [
  file('wide', 3840, 2160),
  file('tall', 1080, 1920),
  file('old', 1440, 1080),
  file('new', 0, 0),
];

const project = (clips: Clip[], frame = WIDE): Project =>
  applyEdits(emptyProject(frame), [
    ...TRACKS.map((track): Edit => ({ op: 'addTrack', track })),
    ...FILES.map((asset): Edit => ({ op: 'addAsset', asset })),
    ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
  ]);
const shot = (id: ID, more: Partial<Clip> = {}, track = 'v1'): Clip =>
  makeClip('video', track, { id, assetId: 'wide', start: 0, duration: 60, ...more });
const title = (id: ID, content: string, size: number, more: Partial<Clip> = {}, text = {}): Clip =>
  makeClip('text', 'v2', {
    ...{ id, start: 0, duration: 60, ...more },
    text: { ...DEFAULT_TEXT, letterSpacing: 0, content, size, ...text },
  });

const patched = (p: Project, id: ID, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);

// In these tests a character is half as wide as the size of the title (see fake-type.ts).
beforeAll(fakeType);

/** Titles that do not fit a tall frame as they are, and one that does. */
const titled = (): Clip[] => [
  title('long', 'A weekend by the sea', 0.12, { y: -0.2 }),
  title('name', 'Name Surname', 0.045, { start: 60, x: -0.36, y: 0.34 }),
  title('short', 'Hi', 0.05, { start: 120 }),
  title('said', 'Said', 0.05, { start: 180, y: captionEdge(WIDE) }, { grow: 'up', boxWidth: 0.8 }),
];
const places = (p: Project): Record<string, number[]> =>
  Object.fromEntries(
    ['long', 'name', 'short', 'said'].map((id) => {
      const { clip } = findClip(p, id)!;
      return [id, [clip.text!.size, clip.x, clip.y]];
    }),
  );

describe('the titles of a project whose frame gets another shape', () => {
  const change = (store: ProjectStore, to: typeof WIDE): void => {
    const planned = frameEdits(store.root(), to);
    if (planned) store.commit(planned.edits);
  };

  it('are made to fit, and what stood well is left alone', () => {
    const p = project(titled());
    const { edits, fitted } = titleEdits(p, TALL);
    const after = places(applyEdits(p, edits));
    expect(fitted).toHaveLength(3);
    expect(after.long[0]).toBeLessThan(0.06);
    expect(after.name[1]).toBeGreaterThan(-0.3);
    expect(after.short).toEqual([0.05, 0, 0]);
    expect(after.said[2]).toBe(captionEdge(TALL));
    expect(edits.map((e) => 'id' in e && e.id)).not.toContain('short');
  });

  it('are again what they were however many shapes were tried, and carry no note then', () => {
    const store = storeOf(project(titled()));
    const first = places(store.root());
    for (const to of [TALL, SQUARE, SCOPE, POST, TALL]) {
      change(store, to);
      const straight = project(titled());
      const at = places(applyEdits(straight, titleEdits(straight, to).edits));
      for (const [id, [size]] of Object.entries(places(store.root()))) {
        // Nothing gets smaller by trying, and everything is inside.
        expect(size, id).toBeGreaterThanOrEqual(at[id][0]);
        expect(engine.fitsIn(findClip(store.root(), id)!.clip, to), id).toBe(true);
      }
    }
    change(store, WIDE);
    expect(places(store.root())).toEqual(first);
    for (const id of ['long', 'name', 'short', 'said'])
      expect(findClip(store.root(), id)!.clip.text!.fitted).toBeNull();
  });

  it('made in an upright frame are what they were after another one was tried, which nothing told of', () => {
    // From edge to edge, and wrapped into three lines: short and in fewer lines in a wide frame.
    const made = [
      title('broad', 'A weekend by the sea', 0.054),
      title('wrapped', 'A weekend by the sea with all of us', 0.06, { start: 60 }, { boxWidth: 0.7 }),
      title('short', 'Hi', 0.05, { start: 120 }),
    ];
    for (const between of [WIDE, SQUARE, SCOPE]) {
      const p = project(made, TALL);
      const there = titleEdits(p, between);
      expect(there.fitted).toEqual([]);
      const other = applyEdits(p, [{ op: 'settings', patch: between }, ...there.edits]);
      expect(other.clips.broad.text!.size).toBe(0.054);
      // Only those are written to that the way back would have changed.
      expect(there.edits.map((e) => 'id' in e && e.id)).not.toContain('short');
      const back = titleEdits(other, TALL);
      expect(back.fitted).toEqual([]);
      expect(applyEdits(other, back.edits).clips).toEqual(p.clips);
    }
  });

  it('find back in the copy of somebody else, and out of a project file', () => {
    const store = storeOf(project(titled()));
    const first = places(store.root());
    change(store, TALL);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(store.doc));
    const theirs = new ProjectStore(doc);
    change(theirs, WIDE);
    expect(places(theirs.root())).toEqual(first);
    const opened = storeOf(parseProjectFile(serializeProject(store.root()))!);
    change(opened, WIDE);
    expect(places(opened.root())).toEqual(first);
  });

  it('are one step together with the frame, which can be taken back and done again', () => {
    const store = storeOf(project(titled()));
    const first = places(store.root());
    change(store, TALL);
    const tall = places(store.root());
    store.undo();
    expect(places(store.root())).toEqual(first);
    expect(store.root().settings).toMatchObject(WIDE);
    store.redo();
    expect(places(store.root())).toEqual(tall);
    change(store, WIDE);
    expect(places(store.root())).toEqual(first);
  });

  it('count as they now are once somebody has worked on them', () => {
    const p = project(titled());
    const tall = applyEdits(p, frameEdits(p, TALL)!.edits);
    const moved = patched(tall, 'long', { y: 0.1 });
    const wide = applyEdits(moved, frameEdits(moved, WIDE)!.edits);
    expect(places(wide).long).toEqual([places(tall).long[0], 0, 0.1]);
    // Its words corrected: still the same title, which gets its size back.
    const text = { ...tall.clips.long.text!, content: 'A weekend at the sea' };
    const corrected = patched(tall, 'long', { text });
    expect(places(applyEdits(corrected, frameEdits(corrected, WIDE)!.edits)).long).toEqual([0.12, 0, -0.2]);
    // Turned upright it would not have fitted as large as it was, and does not become so again.
    const turned = patched(tall, 'long', { rotation: 90 });
    const post = applyEdits(turned, frameEdits(turned, POST)!.edits);
    expect(places(post).long[0]).toBeLessThanOrEqual(places(tall).long[0]);
  });

  it('are found on every timeline, also inside a compound clip and on a locked track', () => {
    const store = storeOf(project([shot('one'), ...titled()]));
    compound(store, ['one', 'long']);
    store.commit([{ op: 'updateTrack', id: 'v2', patch: { locked: true } }]);
    change(store, TALL);
    const after = places(store.root());
    expect(after.long[0]).toBeLessThan(0.06);
    expect(after.name[1]).toBeGreaterThan(-0.3);
  });

  it('are not touched when only the size changes, and nothing is written for the frame there is', () => {
    const p = project(titled());
    expect(frameEdits(p, WIDE)).toBeNull();
    expect(frameEdits(p, { width: 3840, height: 2160 })).toEqual({
      edits: [{ op: 'settings', patch: { width: 3840, height: 2160 } }],
      titles: 0,
      captions: 0,
    });
  });

  it('are fitted from the frame they stand in when the size was written before them', () => {
    const p = project(titled());
    const dragged = applyEdits(p, [{ op: 'settings', patch: TALL }]);
    const late = frameEdits(dragged, TALL, WIDE)!;
    expect(late.edits.some((e) => e.op === 'settings')).toBe(false);
    expect(places(applyEdits(dragged, late.edits))).toEqual(
      places(applyEdits(p, frameEdits(p, TALL)!.edits)),
    );
  });
});

describe('the clips that leave part of the frame free', () => {
  const bars = (clips: Clip[], frame = TALL): ID[] => barsIn(project(clips, frame));

  it('are those of another shape that are shown whole', () => {
    const clips = [
      shot('wide'),
      shot('tall', { start: 60, assetId: 'tall' }),
      shot('old', { start: 120, assetId: 'old' }),
      shot('photo', { start: 180, type: 'image' }),
      shot('unknown', { start: 240, assetId: 'new' }),
      shot('gone', { start: 300, assetId: 'nowhere' }),
    ];
    expect(bars(clips)).toEqual(['wide', 'old', 'photo']);
    expect(bars(clips, WIDE)).toEqual(['tall', 'old']);
    // Eight lines more than there should be, as cameras write them, are nothing anybody would see free.
    const blocks = project([shot('blocks', { assetId: 'blocks' })]);
    expect(barsIn(applyEdits(blocks, [{ op: 'addAsset', asset: file('blocks', 1920, 1088) }]))).toEqual([]);
  });

  it('are none that somebody has fitted, placed, cropped, turned, animated, mixed or switched off', () => {
    const key = [{ t: 0, v: 0, e: 'linear' as const }];
    for (const more of [
      { fit: 'cover' },
      { fit: 'blur' },
      { fit: 'stretch' },
      { fit: 'none' },
      { x: 0.1 },
      { y: -0.1 },
      { scaleX: 1.2 },
      { scaleY: 0.5 },
      { rotation: 90 },
      { cropL: 0.1 },
      { blend: 'screen' },
      { enabled: false },
      { keyframes: { scaleX: key } },
      { keyframes: { cropR: key } },
    ] as Partial<Clip>[])
      expect(bars([shot('one', more)]), JSON.stringify(more)).toEqual([]);
    // What does not change where it stands does not matter, and neither does its mirror image.
    for (const more of [
      { opacity: 0.5 },
      { flipH: true },
      { scaleX: -1 },
      { keyframes: { opacity: key } },
    ] as Partial<Clip>[])
      expect(bars([shot('one', more)]), JSON.stringify(more)).toEqual(['one']);
  });

  it('are none that lie over another picture, and all that lie over nothing but a title or a hidden one', () => {
    const over = (more: Partial<Clip> = {}): Clip => shot('over', { start: 30, duration: 60, ...more }, 'v3');
    expect(bars([shot('one'), over()])).toEqual(['one']);
    expect(bars([shot('one'), over({ start: 60 })]).sort()).toEqual(['one', 'over']);
    expect(bars([shot('one', { enabled: false }), over()])).toEqual(['over']);
    expect(bars([makeClip('solid', 'v1', { id: 'ground', start: 0, duration: 60 }), over()])).toEqual([]);
    expect(bars([title('said', 'Said', 0.05), over()])).toEqual(['over']);
    const hidden = applyEdits(project([shot('one'), over()], TALL), [
      { op: 'updateTrack', id: 'v1', patch: { hidden: true } },
    ]);
    expect(barsIn(hidden)).toEqual(['over']);
  });

  it('are found on every timeline, and a compound clip is none itself', () => {
    const store = storeOf(project([shot('one'), shot('two', { start: 60 })], TALL));
    const { created } = compound(store, ['one']);
    expect(barsIn(store.root()).sort()).toEqual(['one', 'two']);
    expect(barsIn(store.root())).not.toContain(created[0]);
    // Over a compound clip lies what lies over a picture.
    store.commit([{ op: 'addClip', clip: shot('over', {}, 'v3') }]);
    expect(barsIn(store.root())).not.toContain('over');
  });
});

describe('filling the frame', () => {
  const film = (): Project =>
    project(
      [
        shot('free'),
        shot('filled', { start: 60, fit: 'cover' }),
        shot('blurred', { start: 120, fit: 'blur' }),
        shot('stretched', { start: 180, fit: 'stretch' }),
      ],
      TALL,
    );

  it('is for what leaves bars and for what was filled the other way', () => {
    expect(fillable(film(), 'cover')).toEqual(['free', 'blurred']);
    expect(fillable(film(), 'blur')).toEqual(['free', 'filled']);
  });

  it('is written where it changes something, on whichever timeline', () => {
    const p = film();
    const all = ['free', 'filled', 'blurred', 'stretched', 'gone'];
    const planned = fitEdits(p, all, 'blur');
    expect([planned.edits.length, planned.clips, planned.locked]).toEqual([2, 3, 0]);
    const after = applyEdits(p, planned.edits);
    expect(all.slice(0, 4).map((id) => after.clips[id].fit)).toEqual(['blur', 'blur', 'blur', 'stretch']);
    const store = storeOf(p);
    compound(store, ['free']);
    store.commit(fitEdits(store.root(), ['free', 'filled'], 'cover').edits);
    expect(findClip(store.root(), 'free')!.clip.fit).toBe('cover');
  });

  it('leaves locked tracks alone and counts what is on them', () => {
    const p = applyEdits(film(), [{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    const { edits, clips, locked } = fitEdits(p, ['free', 'blurred'], 'blur');
    expect([edits, clips, locked]).toEqual([[], 1, 1]);
  });

  it('is told in one and in many', () => {
    expect(shapeNotice({ bars: [], titles: 0, captions: 0 })).toBeNull();
    expect(shapeNotice({ bars: ['a'], titles: 0, captions: 0 })).toBe('1 clip does not fill the new frame.');
    expect(shapeNotice({ bars: ['a', 'b'], titles: 1, captions: 0 })).toBe(
      '2 clips do not fill the new frame. 1 title was made to fit.',
    );
    expect(shapeNotice({ bars: [], titles: 3, captions: 0 })).toBe('3 titles were made to fit.');
    expect(shapeNotice({ bars: [], titles: 0, captions: 1 })).toBe('1 caption was made to fit.');
    expect(shapeNotice({ bars: [], titles: 1, captions: 40 })).toBe(
      '40 captions and 1 title were made to fit.',
    );
    expect(filledNotice('cover', 1, 0)).toBe('1 clip now fills the frame.');
    expect(filledNotice('blur', 2, 1)).toBe(
      '2 clips are now on blurred copies of themselves. 1 more is on a locked track and stays as it is.',
    );
    expect(filledNotice('cover', 0, 2)).toBe('2 clips are on locked tracks and stay as they are.');
  });
});

describe('shapes', () => {
  it('have the name people know them by', () => {
    const names = [
      WIDE,
      TALL,
      SQUARE,
      POST,
      SCOPE,
      { width: 1920, height: 1088 },
      { width: 1998, height: 1080 },
    ];
    expect(names.map(shapeName)).toEqual(['16:9', '9:16', '1:1', '4:5', '2.37:1', '16:9', '1.85:1']);
    expect(shapeName({ width: 1080, height: 2160 })).toBe('1:2');
  });

  it('are made with the shorter side as it was, in even numbers', () => {
    const uhd = { width: 3840, height: 2160 };
    const made = (now: typeof WIDE) => Object.values(SHAPES_TO_MAKE).map(([w, h]) => reshaped(now, w, h));
    expect(made(WIDE)).toEqual([WIDE, TALL, SQUARE, POST]);
    expect(reshaped(uhd, 9, 16)).toEqual({ width: 2160, height: 3840 });
    expect(reshaped({ width: 854, height: 480 }, 9, 16)).toEqual({ width: 480, height: 854 });
    // The longest side there may be.
    expect(reshaped({ width: 8192, height: 8192 }, 16, 9)).toEqual({ width: 8192, height: 4608 });
  });

  it('of the first clip are offered to the project, once and in words', () => {
    const none = project([title('said', 'Said', 0.05)]);
    const offer = (asset: ID, frame = WIDE, was = none) => {
      const settings: Edit = { op: 'settings', patch: frame };
      const before = applyEdits(was, [settings]);
      const clip = shot('first', { assetId: asset });
      return offerShape(before, applyEdits(before, [{ op: 'addClip', clip }]), ['said', 'first']);
    };
    expect(offer('tall')).toEqual({
      text: 'This clip is upright (9:16), the project is wide (16:9).',
      button: 'Make the project 9:16',
      to: TALL,
    });
    expect(offer('old')).toEqual({
      text: 'This clip is 4:3, the project is 16:9.',
      button: 'Make the project 4:3',
      to: { width: 1440, height: 1080 },
    });
    expect(offer('wide', SQUARE)!.text).toBe('This clip is wide (16:9), the project is square.');
    // Cameras write whole blocks: what they call 1080 is 1088, and a frame of that size is not meant.
    const blocks = applyEdits(none, [{ op: 'addAsset', asset: file('blocks', 1088, 1920) }]);
    expect(offer('blocks', WIDE, blocks)!.to).toEqual(TALL);
    // It fits, its size is not known, or there was one before it.
    expect(offer('wide')).toBeNull();
    expect(offer('new')).toBeNull();
    expect(offer('tall', WIDE, project([shot('there')]))).toBeNull();
    const square = applyEdits(none, [{ op: 'addAsset', asset: file('square', 800, 800) }]);
    expect(offer('square', WIDE, square)).toEqual({
      text: 'This clip is square, the project is wide (16:9).',
      button: 'Make the project square',
      to: SQUARE,
    });
  });

  it('are offered by the first of several clips, and not for one that was there inside a compound clip', () => {
    const none = project([]);
    const both = applyEdits(none, [
      { op: 'addClip', clip: shot('later', { assetId: 'old' }) },
      { op: 'addClip', clip: shot('first', { assetId: 'tall', start: 60 }) },
    ]);
    expect(offerShape(none, both, ['first', 'later'])!.to).toEqual(TALL);
    const store = storeOf(project([shot('inside')]));
    compound(store, ['inside']);
    const was = store.root();
    store.commit([{ op: 'addClip', clip: shot('first', { assetId: 'tall', start: 60 }) }]);
    expect(offerShape(was, store.root(), ['first'])).toBeNull();
  });
});

describe('changing the frame', () => {
  afterEach(() => vi.restoreAllMocks());
  const sessionOf = (clips: Clip[]) => ({ store: storeOf(project(clips)), canEdit: true });

  it('is one step, and answers with what there is to tell', async () => {
    const session = sessionOf([shot('one'), ...titled()]);
    const news = await setFrame(session, TALL);
    expect(news).toEqual({ bars: ['one'], titles: 3, captions: 0 });
    expect(session.store.root().settings).toMatchObject(TALL);
    expect(await setFrame(session, TALL)).toBeNull();
    expect(await setFrame(session, { width: 2160, height: 3840 })).toBeNull();
    expect(session.store.root().settings.height).toBe(3840);
    session.store.undo();
    session.store.undo();
    expect(session.store.root().settings).toMatchObject(WIDE);
    expect(places(session.store.root()).long[0]).toBe(0.12);
  });

  it('is written before anything else happens when the typefaces are there, and not without the right to', () => {
    const session = sessionOf([]);
    void setFrame({ ...session, canEdit: false }, TALL);
    expect(session.store.root().settings).toMatchObject(WIDE);
    void setFrame(session, TALL);
    expect(session.store.root().settings).toMatchObject(TALL);
  });

  it('fits the titles at the end of a drag, in the step of the drag', async () => {
    const session = sessionOf([shot('one'), ...titled()]);
    const { store } = session;
    store.beginGesture();
    for (const height of [1400, 1700, 1920])
      store.commit([{ op: 'settings', patch: { width: 1080, height } }], { merge: true });
    expect(await setFrame(session, TALL, { merge: true, from: WIDE })).toEqual({
      bars: ['one'],
      titles: 3,
      captions: 0,
    });
    expect(places(store.root()).long[0]).toBeLessThan(0.06);
    store.undo();
    expect(store.root().settings).toMatchObject(WIDE);
    expect(places(store.root()).long[0]).toBe(0.12);
  });

  it('waits for the typefaces of the titles, and then only the newest one is written', async () => {
    const arrive: (() => void)[] = [];
    vi.spyOn(engine, 'titleFonts').mockImplementation(() => new Promise((done) => arrive.push(done)));
    const session = sessionOf(titled());
    const { store } = session;
    const first = setFrame(session, SQUARE);
    const second = setFrame(session, TALL, { merge: true });
    expect(store.root().settings).toMatchObject(WIDE);
    // What somebody does during the wait is kept, and is no part of the step.
    store.commit([{ op: 'updateClip', id: 'short', patch: { y: 0.2 } }]);
    for (const now of arrive) now();
    expect(await second).toEqual({ bars: [], titles: 3, captions: 0 });
    expect(store.root().settings).toMatchObject(TALL);
    store.undo();
    expect(store.root().settings).toMatchObject(WIDE);
    expect(places(store.root()).short).toEqual([0.05, 0, 0.2]);
    expect(await first).toBeNull();
  });

  it('waits no longer than a second', async () => {
    vi.spyOn(engine, 'titleFonts').mockImplementation(() => new Promise(() => undefined));
    vi.useFakeTimers();
    const session = sessionOf(titled());
    const news = setFrame(session, TALL);
    await vi.advanceTimersByTimeAsync(900);
    expect(session.store.root().settings).toMatchObject(WIDE);
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();
    expect((await news)!.titles).toBe(3);
  });
});
