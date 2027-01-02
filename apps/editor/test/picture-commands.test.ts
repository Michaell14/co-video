/** The commands about the shape of the picture and what lies over it: what they write, say and offer. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  DEFAULT_TEXT,
  emptyProject,
  LOOK_AMOUNT_PATH,
  lookOf,
  lookStrength,
  makeClip,
  makeTrack,
  withLook,
  writeProp,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import { captionEdge, letterShare, titleFonts } from '@tandem/engine';
import { fakeType } from '../../../packages/engine/test/fake-type';
import { TEXT_PRESETS } from '../src/features/library/titles';
import { cmd, LOCKED_TRACK } from '../src/state/commands';
import { NO_CLIP_FOR_EFFECT, NO_CLIP_FOR_LOOK } from '../src/state/pictureCommands';
import { rowTargets, type RowName } from '../src/state/rows';
import { noteForm } from '../src/features/editor/dockTabs';
import { useUI } from '../src/state/ui';
import { toast, type ToastAction } from '../src/ui/core';
import { staged, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

vi.mock('@tandem/engine', async (original) => {
  const engine = await original<typeof import('@tandem/engine')>();
  return { ...engine, titleFonts: vi.fn(engine.titleFonts) };
});

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };

const file = (id: ID, width: number, height: number, more: Partial<Asset> = {}): Asset => ({
  ...ASSET_DEFAULTS,
  ...{ id, name: `${id}.mp4`, kind: 'video', duration: 4, width, height, hasVideo: true, ...more },
});
const FILES = [
  file('wide', 3840, 2160),
  file('tall', 2160, 3840),
  file('song', 0, 0, { kind: 'audio', hasVideo: false, hasAudio: true }),
];
const TRACKS = ['v1', 'v2', 'v3'].map((id, i) => ({ ...makeTrack('video', i), id }));
const project = (clips: Clip[] = [], frame = WIDE): Project =>
  applyEdits(emptyProject(frame), [
    ...TRACKS.map((track): Edit => ({ op: 'addTrack', track })),
    ...FILES.map((asset): Edit => ({ op: 'addAsset', asset })),
    ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
  ]);
const shot = (id: ID, start = 0, more: Partial<Clip> = {}, track = 'v1'): Clip =>
  makeClip('video', track, { id, assetId: 'wide', start, duration: 60, ...more });
const title = (id: ID, content: string, size: number): Clip =>
  makeClip('text', 'v2', { id, start: 0, duration: 60, text: { ...DEFAULT_TEXT, content, size } });

const notices = () => vi.mocked(toast).mock.calls;
const said = (): string[] => notices().map(([text]) => text);
const offered = (): ToastAction => notices().findLast(([, , action]) => action)![2]!;
const settled = () => vi.waitFor(() => expect(notices().length).toBeGreaterThan(0));
const frame = (store: ProjectStore) => {
  const { width, height } = store.get().settings;
  return { width, height };
};
const fits = (store: ProjectStore): Record<string, string> =>
  Object.fromEntries(
    Object.values(store.get().clips)
      .filter((c) => c.type === 'video')
      .map((c) => [c.id, c.fit]),
  );
const select = (...selection: ID[]) => useUI.getState().set({ selection, selectedTransition: null });

beforeAll(fakeType);
beforeEach(() => {
  vi.mocked(toast).mockClear();
  select();
});

describe('giving the project another shape', () => {
  it('tells what does not fill the new frame, and fills it with either of two buttons, in turn', async () => {
    const store = storeOf(project([shot('one'), shot('two', 60), title('t', 'A weekend by the sea', 0.12)]));
    open(store);
    cmd.makeShape('vertical');
    await settled();
    expect(frame(store)).toEqual(TALL);
    expect(said()).toEqual(['2 clips do not fill the new frame. 1 title was made to fit.']);
    const { label, or } = offered();
    expect([label, or!.label]).toEqual(['Fill the frame', 'Blurred copy']);
    expect([offered().pressed, or!.pressed]).toEqual([false, false]);

    or!.run();
    expect(fits(store)).toEqual({ one: 'blur', two: 'blur' });
    const next = or!.next!()!;
    const [undone, reshaped] = [vi.fn(), vi.fn()];
    next.watch!(undone);
    notices()[0][5]!(reshaped);
    expect(next.text).toBe('2 clips are now on blurred copies of themselves.');
    expect([next.action!.pressed, next.action!.or!.pressed]).toEqual([false, true]);
    next.action!.run();
    expect(fits(store)).toEqual({ one: 'cover', two: 'cover' });
    expect(next.action!.next!()!.text).toBe('2 clips now fill the frame.');

    // The shape and each way to fill it are a step of their own, and what is said of each goes with it.
    store.undo();
    expect(undone).not.toHaveBeenCalled();
    store.undo();
    expect(undone).toHaveBeenCalledOnce();
    expect(fits(store)).toEqual({ one: 'contain', two: 'contain' });
    expect(frame(store)).toEqual(TALL);
    expect(reshaped).not.toHaveBeenCalled();
    store.undo();
    expect(frame(store)).toEqual(WIDE);
    expect(store.get().clips.t.text!.size).toBe(0.12);
    expect(reshaped).toHaveBeenCalled();
  });

  it('says the new size when everything fits, and that there is nothing to do', async () => {
    const store = storeOf(project([], { width: 3840, height: 2160 }));
    open(store);
    cmd.makeShape('vertical');
    await settled();
    expect(said()).toEqual(['The project is now 2160 × 3840.']);
    expect(notices()[0][2]).toBeUndefined();
    const end = vi.fn();
    notices()[0][5]!(end);
    cmd.makeShape('vertical');
    expect(said().at(-1)).toBe('The project has this shape already.');
    expect(end).not.toHaveBeenCalled();
    store.undo();
    expect(end).toHaveBeenCalled();
  });

  it('says only what came of the last of two that were asked for one after the other', async () => {
    const store = storeOf(project());
    open(store);
    cmd.makeShape('vertical');
    cmd.makeShape('square');
    await settled();
    await Promise.resolve();
    expect(said()).toEqual(['The project is now 1080 × 1080.']);
  });

  it('fills nothing from a notice that has outlived its project', async () => {
    const store = storeOf(project([shot('one')]));
    open(store);
    cmd.makeShape('vertical');
    await settled();
    open(storeOf(project()));
    offered().run();
    expect(fits(store)).toEqual({ one: 'contain' });
    // It has nothing to say of it either, and goes.
    expect(offered().next!()).toBeNull();
  });

  it('is not for somebody who may only look', () => {
    const store = storeOf(project([shot('one')]));
    open(store, 0, 'viewer');
    cmd.makeShape('square');
    cmd.fitAll('blur');
    expect(frame(store)).toEqual(WIDE);
    expect(fits(store)).toEqual({ one: 'contain' });
  });
});

describe('another way to fit', () => {
  it('goes on the selected clips that are free, as one step', () => {
    const locked = applyEdits(project([shot('one'), shot('two', 60), shot('kept', 0, {}, 'v3')], TALL), [
      { op: 'updateTrack', id: 'v3', patch: { locked: true } },
    ]);
    const store = storeOf(locked);
    open(store, 500);
    cmd.fitSelected('blur');
    expect(said()).toEqual(['Select the clips first.']);
    select('kept');
    cmd.fitSelected('blur');
    expect(said().at(-1)).toBe(LOCKED_TRACK);
    select('one', 'two', 'kept');
    cmd.fitSelected('blur');
    expect(fits(store)).toEqual({ one: 'blur', two: 'blur', kept: 'contain' });
    expect(said().at(-1)).toBe(
      '2 clips are now on blurred copies of themselves. 1 more is on a locked track and stays as it is.',
    );
    store.undo();
    expect(fits(store)).toEqual({ one: 'contain', two: 'contain', kept: 'contain' });
    select('one');
    cmd.fitSelected('cover');
    cmd.fitSelected('contain');
    expect(said().at(-1)).toBe('1 clip now fits inside the frame.');
  });

  it('goes on the film under the playhead when nothing is selected, and selects it', () => {
    const store = storeOf(project([shot('one'), shot('two', 60)], TALL));
    open(store, 70);
    cmd.fitSelected('cover');
    expect(fits(store)).toEqual({ one: 'contain', two: 'cover' });
    expect(said()).toEqual(['1 clip now fills the frame.']);
    expect(useUI.getState().selection).toEqual(['two']);
    select();
    store.commit([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    cmd.fitSelected('blur');
    expect(said().at(-1)).toBe(LOCKED_TRACK);
  });

  it('leaves out compound clips, which have the size of the frame', () => {
    const { store, pic } = staged();
    open(store);
    select(pic);
    cmd.fitSelected('cover');
    expect(said()).toEqual(['Select the clips first.']);
  });

  it('goes on all clips that leave bars, and is taken back by its button', () => {
    const store = storeOf(project([shot('one'), shot('two', 60), shot('own', 120, { x: 0.2 })], TALL));
    open(store);
    cmd.fitAll('cover');
    expect(fits(store)).toEqual({ one: 'cover', two: 'cover', own: 'contain' });
    expect(said()).toEqual(['2 clips now fill the frame.']);
    offered().run();
    expect(fits(store)).toEqual({ one: 'contain', two: 'contain', own: 'contain' });
    cmd.fitAll('blur');
    cmd.fitAll('blur');
    expect(said().at(-1)).toBe('All clips fill the frame already.');
  });

  it('says so when a lock is all that keeps a clip from it', () => {
    const lock: Edit = { op: 'updateTrack', id: 'v1', patch: { locked: true } };
    const store = storeOf(applyEdits(project([shot('one')], TALL), [lock]));
    open(store);
    cmd.fitAll('cover');
    expect(said()).toEqual(['1 clip is on a locked track and stays as it is.']);
  });

  it('is given on from one clip to all the others', () => {
    const more = { fit: 'stretch' } as const;
    const store = storeOf(
      project([shot('one', 0, { fit: 'blur' }), shot('two', 60), shot('own', 120, more)], TALL),
    );
    open(store);
    cmd.fitLike('own');
    expect(said()).toEqual([]);
    cmd.fitLike('one');
    expect(fits(store)).toEqual({ one: 'blur', two: 'blur', own: 'stretch' });
    cmd.fitLike('one');
    expect(said().at(-1)).toBe('All clips fit this way already.');
  });
});

describe('the first clip', () => {
  it('that has another shape than the project offers its own, once', async () => {
    const store = storeOf(project());
    open(store);
    const files = store.get().assets;
    cmd.addAsset(files.song);
    expect(said()).toEqual([]);
    cmd.addAsset(files.tall);
    expect(said()).toEqual(['This clip is upright (9:16), the project is wide (16:9).']);
    expect(frame(store)).toEqual(WIDE);
    offered().run();
    await vi.waitFor(() => expect(frame(store)).toEqual(TALL));
    expect(said().at(-1)).toBe('The project is now 1080 × 1920.');
    cmd.addAssets([files.wide, files.tall]);
    expect(notices()).toHaveLength(2);
  });

  it('offers it for as long as the project is open and has the shape it had', () => {
    const store = storeOf(project());
    open(store);
    cmd.addAsset(store.get().assets.tall);
    const end = vi.fn();
    offered().watch!(end);
    store.commit([{ op: 'settings', patch: { name: 'Beach' } }]);
    expect(end).not.toHaveBeenCalled();
    store.commit([{ op: 'settings', patch: { width: 1080 } }]);
    expect(end).toHaveBeenCalled();
    open(storeOf(project()));
    offered().run();
    expect(frame(store)).toEqual({ width: 1080, height: 1080 });
  });

  it('is offered for the first of several as well', () => {
    const store = storeOf(project());
    open(store);
    cmd.addAssets([store.get().assets.tall, store.get().assets.wide]);
    expect(said()).toEqual(['This clip is upright (9:16), the project is wide (16:9).']);
    // Over a song that was there first it is one word as well, and the picture that suits says where it lies.
    for (const [first, words] of [
      ['tall', 'This clip is upright (9:16), the project is wide (16:9).'],
      ['wide', '2 pictures lie over the sound, from its start.'],
    ]) {
      open(storeOf(project()));
      const { song, wide, tall } = store.get().assets;
      const before = said().length;
      cmd.addAsset(song);
      cmd.addAssets(first === 'tall' ? [tall, wide] : [wide, tall]);
      expect(said().slice(before)).toEqual([words]);
    }
  });
});

describe('titles', () => {
  const text = (store: ProjectStore) => Object.values(store.get().clips).find((c) => c.type === 'text')!;
  const preset = (name: string) => TEXT_PRESETS.find((t) => t.name === name)!;

  it('come from the library as large as suits the frame', () => {
    const wide = storeOf(project());
    open(wide);
    cmd.addPreset(preset('Title'));
    expect(text(wide).text).toMatchObject({ content: 'Your title', size: 0.12 });
    const tall = storeOf(project([], TALL));
    open(tall);
    cmd.addPreset(preset('Caption'));
    expect(text(tall)).toMatchObject({ y: captionEdge(TALL), text: { grow: 'up' } });
    expect(text(tall).text!.size).toBeLessThan(0.045);
  });

  it('wait for a typeface that is still to come, a second at the most, and for no other project', async () => {
    vi.useFakeTimers();
    try {
      const store = storeOf(project());
      open(store);
      const never = new Promise<void>(() => {});
      vi.mocked(titleFonts).mockReturnValueOnce(never);
      cmd.addPreset(preset('Title'));
      await vi.advanceTimersByTimeAsync(900);
      expect(text(store)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      expect(text(store)).toBeDefined();

      vi.mocked(titleFonts).mockReturnValueOnce(never);
      cmd.addPreset(preset('Title'));
      const next = storeOf(project());
      open(next);
      await vi.advanceTimersByTimeAsync(1100);
      expect(text(next)).toBeUndefined();
      expect(Object.values(store.get().clips)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('that are asked for without words suit it too, and those that say their size keep it', () => {
    const store = storeOf(project([], TALL));
    open(store);
    cmd.addTitle();
    const { size } = text(store).text!;
    expect(size).toBeLessThan(DEFAULT_TEXT.size);
    store.undo();
    cmd.addText({ size: 0.2 });
    expect(text(store).text!.size).toBe(0.2);
  });

  it('of a subtitle file stand on the edge for captions, and grow upwards from it', () => {
    const store = storeOf(project([], TALL));
    open(store);
    cmd.importSubtitles('1\n00:00:00,000 --> 00:00:01,000\nHello\nthere\n');
    expect(text(store)).toMatchObject({ y: captionEdge(TALL), text: { grow: 'up', boxWidth: 0.8 } });
    expect(text(store).text!.size).toBeCloseTo(0.05 * letterShare(TALL));
  });

  it('and shapes: a star is as wide as it is high in any frame', () => {
    const store = storeOf(project([], TALL));
    open(store);
    cmd.addShape({ kind: 'star' });
    const { w, h } = Object.values(store.get().clips)[0].shape!;
    expect(w * TALL.width).toBeCloseTo(h * TALL.height, 0);
    // One that says its size has it.
    store.undo();
    cmd.addShape({ kind: 'star', w: 0.5, h: 0.1 });
    expect(Object.values(store.get().clips)[0].shape).toMatchObject({ w: 0.5, h: 0.1 });
  });
});

describe('looks', () => {
  /** Two shots after one another, a third on a locked track, and a title over the first. */
  const film = (): ProjectStore =>
    storeOf(
      applyEdits(
        project([
          shot('one'),
          shot('two', 60),
          shot('kept', 0, { name: 'Kept' }, 'v3'),
          title('t', 'The sea', 0.12),
        ]),
        [
          { op: 'updateTrack', id: 'v3', patch: { locked: true, hidden: true } },
          { op: 'updateClip', id: 'one', patch: { name: 'beach.mp4' } },
        ],
      ),
    );
  const looks = (store: ProjectStore): (string | null)[] =>
    ['one', 'two', 'kept', 't'].map((id) => {
      const inst = lookOf(store.get().clips[id]);
      return inst ? `${inst.params.look as string} ${lookStrength(inst)}` : null;
    });

  it('go on the film under the playhead when nothing is selected, which is selected and named', () => {
    const store = film();
    open(store, 10);
    cmd.applyLook('goldenHour');
    expect(looks(store)).toEqual(['goldenHour 1', null, null, null]);
    expect(said()).toEqual(['Golden Hour added to “beach.mp4”']);
    expect(useUI.getState()).toMatchObject({ selection: ['one'], revealEffects: ['look'] });

    // The same one again is nothing, and none of it is said.
    cmd.applyLook('goldenHour');
    expect(said()).toHaveLength(1);
    cmd.applyLook(null);
    expect(looks(store)).toEqual([null, null, null, null]);
    expect(said().at(-1)).toBe('Look removed');
    cmd.applyLook(null);
    expect(said().at(-1)).toBe('This clip has no look.');
    store.undo();
    expect(looks(store)[0]).toBe('goldenHour 1');
  });

  it('go on the title that is selected, and say that it is the title', () => {
    const store = film();
    open(store, 10);
    select('t');
    cmd.applyLook('goldenHour');
    expect(looks(store)).toEqual([null, null, null, 'goldenHour 1']);
    expect(said()).toEqual(['Golden Hour added to “The sea”']);
    select('one', 't');
    cmd.applyLook('winter');
    expect(said().at(-1)).toBe('Winter added to 2 clips');
    select('one');
    cmd.applyLook('silver');
    expect(said().at(-1)).toBe('Silver added');
    select('t');
    cmd.applyEffect('invert');
    expect(said().at(-1)).toBe('Invert added to “The sea”');
  });

  it('go on the shot that is selected, and say so when it is not the one in the picture', () => {
    const store = film();
    open(store, 70);
    select('one');
    cmd.applyLook('goldenHour');
    expect(looks(store)).toEqual(['goldenHour 1', null, null, null]);
    expect(said()).toEqual(['Golden Hour added to “beach.mp4”, which is not at the playhead']);
    cmd.applyEffect('exposure');
    expect(said().at(-1)).toBe(
      'Exposure added to “beach.mp4”, which is not at the playhead. ' +
        'Move its sliders in the inspector to see a change.',
    );
    // One that is dropped on is pointed at, and of several one is enough to be seen.
    cmd.applyLook('vivid', ['one']);
    expect(said().at(-1)).toBe('Vivid added');
    select('one', 'two');
    cmd.applyLook('silver');
    expect(said().at(-1)).toBe('Silver added to 2 clips');
  });

  it('offer to go on all clips after one has it, for as long as it has it', () => {
    const store = film();
    open(store);
    select('one');
    cmd.applyLook('winter');
    expect(offered().label).toBe('Use for all clips');
    const end = vi.fn();
    offered().watch!(end);
    store.commit([
      { op: 'updateClip', id: 'one', patch: writeProp(store.get().clips.one, LOOK_AMOUNT_PATH, 0.5, 0) },
    ]);
    expect(end).not.toHaveBeenCalled();
    offered().run();
    // The title is not part of the film, and a locked track keeps what it has.
    expect(looks(store)).toEqual(['winter 0.5', 'winter 0.5', null, null]);
    expect(said().at(-1)).toBe('Winter is now on 2 clips. 1 more is on a locked track and stays as it is.');
    // There is nobody left to give it to, and the offer goes.
    expect(end).toHaveBeenCalled();
    expect(offered().label).toBe('Undo');
    offered().run();
    expect(looks(store)).toEqual(['winter 0.5', null, null, null]);
    cmd.applyLook('vivid');
    expect(end).toHaveBeenCalled();

    // With both selected there is nobody left to give it to.
    select('one', 'two');
    cmd.applyLook('silver');
    expect(notices().at(-1)!.slice(0, 3)).toEqual(['Silver added to 2 clips', 'success', undefined]);
  });

  it('are not offered to all clips where there is nobody to give them to, or no longer anything to give', () => {
    const alone = storeOf(project([shot('one')]));
    open(alone);
    cmd.applyLook('winter');
    // The notice of the next look takes its place.
    expect(notices()[0].slice(2, 5)).toEqual([undefined, undefined, 'look']);

    const store = film();
    open(store);
    for (const how of ['taken', 'deleted', 'off']) {
      cmd.applyLook('winter', ['two']);
      const end = vi.fn();
      const stop = offered().watch!(end);
      const { effects } = store.get().clips.two;
      store.commit([
        how === 'deleted'
          ? { op: 'removeClip', id: 'two' }
          : {
              op: 'updateClip',
              id: 'two',
              patch: { effects: how === 'off' ? effects.map((e) => ({ ...e, enabled: false })) : [] },
            },
      ]);
      expect(end).toHaveBeenCalled();
      stop();
      store.undo();
      store.undo();
    }

    // Another project may have a clip of the same name, as a copy of the first does.
    cmd.applyLook('winter', ['one']);
    const copy = storeOf(store.get());
    open(copy);
    const before = copy.get();
    offered().run();
    expect(copy.get()).toBe(before);
  });

  it('go from the clip that is selected or under the playhead to all, when nobody says from which', () => {
    const store = film();
    open(store, 70);
    cmd.lookForAll();
    expect(said()).toEqual(['Select a clip that has a look to give it to the others.']);
    cmd.applyLook('winter', ['two']);
    select('one', 'two');
    cmd.lookForAll();
    expect(looks(store)).toEqual(['winter 1', 'winter 1', null, null]);
    store.undo();
    select();
    cmd.lookForAll();
    expect(looks(store)).toEqual(['winter 1', 'winter 1', null, null]);
  });

  it('say why when there is nothing to give to the others', () => {
    const lock = (id: ID): Edit => ({ op: 'updateTrack', id, patch: { locked: true } });
    const store = storeOf(applyEdits(project([shot('one'), shot('two', 0, {}, 'v2')]), [lock('v2')]));
    open(store);
    cmd.applyLook('winter', ['one']);
    cmd.lookForAll('one');
    expect(said().at(-1)).toBe(LOCKED_TRACK);
    store.commit([{ op: 'updateTrack', id: 'v2', patch: { locked: false } }]);
    cmd.lookForAll('one');
    cmd.lookForAll('one');
    expect(said().at(-1)).toBe('All clips have this look already.');
    // Switched off a moment ago by somebody else, it is nothing to give, and there is nothing to say.
    const effects = store.get().clips.one.effects.map((e) => ({ ...e, enabled: false }));
    store.commit([{ op: 'updateClip', id: 'one', patch: { effects } }]);
    const before = said().length;
    cmd.lookForAll('one');
    expect(said()).toHaveLength(before);
  });

  it('go on nothing that is locked or sound, and not at all for somebody who may only look', () => {
    const store = film();
    open(store, 500);
    cmd.applyLook('winter');
    expect(said()).toEqual([NO_CLIP_FOR_LOOK]);
    select('kept');
    cmd.applyLook('winter');
    expect(said().at(-1)).toBe(LOCKED_TRACK);
    cmd.applyLook('from-tomorrow');
    cmd.applyLook('winter', ['gone']);
    expect(said()).toHaveLength(2);
    expect(looks(store)).toEqual([null, null, null, null]);

    open(store, 0, 'viewer');
    select('one');
    cmd.applyLook('winter');
    cmd.lookForAll('one');
    expect(looks(store)).toEqual([null, null, null, null]);
  });

  it('are browsed from any workspace, with all of them to be seen', () => {
    open(film());
    useUI.getState().set({ workspace: 'color', librarySearch: 'spin', libraryTab: 'effects' });
    cmd.openLibrary('looks');
    expect(useUI.getState()).toMatchObject({ workspace: 'edit', librarySearch: '', libraryTab: 'looks' });
    useUI.getState().set({ workspace: 'audio' });
    // Beside the comments the library has a place of its own.
    useUI.getState().set({ dock: 'comments' });
    cmd.openLibrary('effects');
    expect(useUI.getState()).toMatchObject({ workspace: 'audio', dock: 'comments' });
    // In a small window it is a tab in the same column.
    noteForm('two');
    cmd.openLibrary('effects');
    expect(useUI.getState()).toMatchObject({ workspace: 'audio', dock: 'library' });
    noteForm('three');
  });
});

describe('what an effect says when it is added', () => {
  it('is where its sliders are, for one that changes nothing before they are moved', () => {
    const store = storeOf(project([shot('one'), shot('two', 60)]));
    open(store);
    select('one');
    cmd.applyEffect('invert');
    cmd.applyEffect('exposure');
    expect(said()).toEqual([
      'Invert added',
      'Exposure added. Move its sliders in the inspector to see a change.',
    ]);
    // Dropped on a clip: a change is seen, and where there is none it is said all the same.
    cmd.applyEffect('invert', ['two']);
    expect(said()).toHaveLength(2);
    cmd.applyEffect('exposure', ['two']);
    expect(said().at(-1)).toBe('Exposure added. Select the clip and move its sliders to see a change.');
    select('one', 'two');
    cmd.applyEffect('levels');
    expect(said().at(-1)).toBe(
      'Levels added to 2 clips. Select one at a time and move its sliders to see a change.',
    );
  });

  it('goes on the film under the playhead when nothing is selected, as a look does', () => {
    const sound = makeClip('audio', 'a1', { id: 'song', assetId: 'song', start: 0, duration: 60 });
    const film = applyEdits(project([shot('one', 0, { name: 'beach.mp4' }), title('t', 'The sea', 0.12)]), [
      { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1' } },
      { op: 'addClip', clip: sound },
    ]);
    const store = storeOf(film);
    open(store, 10);
    const effects = (): string[] => store.get().clips.one.effects.map((e) => e.type);
    cmd.applyEffect('invert');
    expect(effects()).toEqual(['invert']);
    expect(store.get().clips.t.effects).toEqual([]);
    expect(said()).toEqual(['Invert added to “beach.mp4”']);
    expect(useUI.getState().selection).toEqual(['one']);
    expect(useUI.getState().revealEffects).toEqual([store.get().clips.one.effects[0].id]);
    select('song');
    cmd.applyEffect('exposure');
    expect(said().at(-1)).toBe(
      'Exposure added to “beach.mp4”. Move its sliders in the inspector to see a change.',
    );
    // Dropped on a sound it is meant for that, which cannot have it.
    cmd.applyEffect('invert', ['song']);
    expect(effects()).toEqual(['invert', 'exposure']);
    expect(said().at(-1)).toBe(NO_CLIP_FOR_EFFECT);

    select();
    store.commit([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    cmd.applyEffect('invert');
    expect(effects()).toEqual(['invert', 'exposure']);
    expect(said().at(-1)).toBe(LOCKED_TRACK);
  });
});

describe('a row of the inspector that is asked for by name', () => {
  const sound = (id: ID, start: number, track = 'a1', more: Partial<Clip> = {}): Clip =>
    makeClip('audio', track, { id, assetId: 'song', start, duration: 60, ...more });
  /** Two shots, the first with its sound; music under the second; the title over the first. */
  const film = (more: Edit[] = []): Project =>
    applyEdits(project([shot('one', 0, { linkId: 'l' }), shot('two', 60), title('t', 'The sea', 0.12)]), [
      ...['a1', 'a2'].map((id, i): Edit => ({ op: 'addTrack', track: { ...makeTrack('audio', i), id } })),
      { op: 'addClip', clip: sound('voice', 0, 'a1', { linkId: 'l' }) },
      { op: 'addClip', clip: sound('music', 60, 'a2') },
      ...more,
    ]);
  const targets = (p: Project, row: RowName, selection: ID[], at = 0) => rowTargets(p, row, selection, at);

  it('is for the selected clips, and for the sound that belongs to them', () => {
    const p = film();
    expect(targets(p, 'cropL', ['one', 't'])).toEqual({ select: ['one', 't'] });
    expect(targets(p, 'volume', ['one'])).toEqual({ select: ['one', 'voice'] });
    expect(targets(p, 'volume', ['one', 'music'])).toEqual({ select: ['one', 'music'] });
    // What is selected is meant, also where it has no such row.
    expect(targets(p, 'cropL', ['t'])).toEqual({ locked: false });
    expect(targets(p, 'volume', ['two'], 60)).toEqual({ locked: false });
    expect(targets(p, 'opacity', ['music'])).toEqual({ locked: false });
    const still = applyEdits(p, [{ op: 'updateClip', id: 'two', patch: { freeze: true } }]);
    expect(targets(still, 'speed', ['two'])).toEqual({ locked: false });
    // The sound of a frozen picture has a speed, and is not what is selected.
    const frozen = applyEdits(p, [{ op: 'updateClip', id: 'one', patch: { freeze: true } }]);
    expect(targets(frozen, 'speed', ['one'])).toEqual({ locked: false });
    // Somebody else has just removed what was selected.
    expect(targets(p, 'cropL', ['gone'], 10)).toEqual({ select: ['one'] });
    // What can be placed can be flipped and blended. An adjustment layer can only be masked.
    const layer = makeClip('adjustment', 'v3', { id: 'layer', start: 0, duration: 60 });
    const over = applyEdits(p, [{ op: 'addClip', clip: layer }]);
    for (const row of ['x', 'flip', 'blend'] as const) {
      expect(targets(over, row, ['t'])).toEqual({ select: ['t'] });
      expect(targets(over, row, ['layer'])).toEqual({ locked: false });
    }
    expect(targets(over, 'mask', ['layer'])).toEqual({ select: ['layer'] });
    expect(targets(over, 'mask', ['music'])).toEqual({ locked: false });
  });

  it('is for the film under the playhead when nothing is selected', () => {
    const p = film();
    expect(targets(p, 'scaleX', [], 10)).toEqual({ select: ['one'] });
    expect(targets(p, 'volume', [], 10)).toEqual({ select: ['one', 'voice'] });
    // A silent shot: the one sound that is heard there.
    expect(targets(p, 'volume', [], 70)).toEqual({ select: ['music'] });
    expect(targets(p, 'rotation', [], 500)).toEqual({ locked: false });
    const lock = (id: ID): Edit => ({ op: 'updateTrack', id, patch: { locked: true } });
    expect(targets(film([lock('v1')]), 'speed', [], 10)).toEqual({ locked: true });
    expect(targets(film([lock('a2')]), 'volume', [], 70)).toEqual({ locked: true });
    const two = film([{ op: 'addClip', clip: sound('wind', 60) }]);
    expect(targets(two, 'volume', [], 70)).toEqual({ locked: false });
    // One of the two is not heard, and at the very end of the film it is the last frame that is meant.
    const muted: Edit = { op: 'updateTrack', id: 'a1', patch: { muted: true } };
    expect(targets(applyEdits(two, [muted]), 'volume', [], 70)).toEqual({ select: ['music'] });
    const off: Edit = { op: 'updateClip', id: 'wind', patch: { enabled: false } };
    expect(targets(applyEdits(two, [off]), 'volume', [], 70)).toEqual({ select: ['music'] });
    expect(targets(p, 'volume', [], 120)).toEqual({ select: ['music'] });
  });

  it('is for the title on top where its letters are asked for, whatever film is under it', () => {
    const p = film([{ op: 'addClip', clip: makeClip('text', 'v3', { id: 'over', start: 5, duration: 10 }) }]);
    const said = applyEdits(p, [{ op: 'updateClip', id: 'over', patch: { text: DEFAULT_TEXT } }]);
    expect(targets(said, 'font', ['one', 't'])).toEqual({ select: ['one', 't'] });
    expect(targets(said, 'font', ['one'])).toEqual({ locked: false });
    expect(targets(said, 'font', [], 10)).toEqual({ select: ['over'] });
    expect(targets(said, 'font', [], 2)).toEqual({ select: ['t'] });
    expect(targets(said, 'font', [], 500)).toEqual({ locked: false });
    const lock = (id: ID): Edit => ({ op: 'updateTrack', id, patch: { locked: true } });
    expect(targets(applyEdits(said, [lock('v3')]), 'font', [], 10)).toEqual({ select: ['t'] });
    expect(targets(applyEdits(said, [lock('v3'), lock('v2')]), 'font', [], 10)).toEqual({ locked: true });
  });

  it('is for those of the selected clips that have a look, where its strength is asked for', () => {
    const given = applyEdits(film(), [
      { op: 'updateClip', id: 'two', patch: withLook(film().clips.two, 'winter') },
    ]);
    // The inspector shows the strength only for clips that all have a look.
    expect(targets(given, 'fx:look:amount', ['one', 'two', 'music'])).toEqual({ select: ['two'] });
    expect(targets(given, 'fx:look:amount', ['one'])).toEqual({ locked: false });
    expect(targets(given, 'fx:look:amount', [], 70)).toEqual({ select: ['two'] });
    expect(targets(given, 'fx:look:amount', [], 10)).toEqual({ locked: false });
  });

  it('opens where the inspector is, or says what to select first', () => {
    vi.stubGlobal('window', { innerWidth: 1366, innerHeight: 650 });
    open(storeOf(film()), 10);
    useUI.getState().set({ workspace: 'color' });
    cmd.showRow('volume');
    expect(useUI.getState()).toMatchObject({
      workspace: 'edit',
      revealRow: 'volume',
      selection: ['one', 'voice'],
    });
    useUI.getState().set({ revealRow: null });
    select('t');
    cmd.showRow('cropL');
    expect(said()).toEqual(['Select a video or a picture to crop it.']);
    // The inspector shows the transition that is selected and not the clip, and gives way to comments.
    const between = { clipId: 'one', side: 'in' } as const;
    useUI.getState().set({ selection: ['one'], selectedTransition: between, dock: 'comments' });
    cmd.showRow('cropL');
    expect(useUI.getState()).toMatchObject({
      selection: ['one'],
      selectedTransition: null,
      dock: 'main',
    });
    const locked = film([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    open(storeOf(locked), 10);
    select();
    cmd.showRow('speed');
    expect(said().at(-1)).toBe(LOCKED_TRACK);
    useUI.getState().set({ revealRow: null });
    open(storeOf(film()), 10, 'viewer');
    cmd.showRow('opacity');
    expect(useUI.getState().revealRow).toBeNull();
  });
});

describe('captions out of a file', () => {
  it('go into the project they were chosen for, and are not asked for where nothing may be added', async () => {
    const files = [new File([''], 'captions.srt')];
    const input = { files, style: {}, onchange: () => {}, addEventListener() {}, click() {}, remove() {} };
    vi.stubGlobal('document', { createElement: () => input, body: { appendChild() {} } });
    const added = vi.spyOn(cmd, 'importFiles').mockResolvedValue([]);
    try {
      open(storeOf(project()));
      const left = cmd.importCaptions();
      open(storeOf(project()));
      input.onchange();
      await left;
      expect(added).not.toHaveBeenCalled();
      const here = cmd.importCaptions();
      input.onchange();
      await here;
      expect(added).toHaveBeenCalledExactlyOnceWith(files);

      open(storeOf(project()), 0, 'viewer');
      const asked = vi.fn();
      input.click = asked;
      await Promise.race([cmd.importCaptions(), Promise.resolve()]);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      added.mockRestore();
      vi.unstubAllGlobals();
      fakeType();
    }
  });
});
