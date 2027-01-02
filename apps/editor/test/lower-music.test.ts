/** Music that goes down while somebody speaks: the one press, what is said of it, and the dips on the lane. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipsOnTrack,
  DEFAULT_DUCK,
  duckingOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  makeTransition,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type Role,
  type Spans,
  type Track,
} from '@tandem/core';
import type { SpeechFinder, Unheard } from '@tandem/engine';
import { currentSession } from '../src/session/hooks';
import { cmd } from '../src/state/commands';
import { duckEntry, duckNow, duckNowSaid, musicMeant } from '../src/state/ducking';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { describeClip, describeSelection } from '../src/features/timeline/describe';
import { drawLane } from '../src/features/timeline/laneCanvas';
import { TimelineMedia } from '../src/features/timeline/mediaCache';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const told = () => vi.mocked(toast).mock.calls;
const said = (): string[] => told().map(([text]) => String(text));

/** A sound of its own file on the track `on`, two minutes of it. */
const sound = (id: ID, on: ID, patch: Partial<Clip> = {}): Edit[] => [
  {
    op: 'addAsset',
    asset: {
      ...ASSET_DEFAULTS,
      id: `f-${id}`,
      name: `${id}.wav`,
      kind: 'audio',
      duration: 200,
      hasAudio: true,
    },
  },
  {
    op: 'addClip',
    clip: makeClip('audio', on, { id, assetId: `f-${id}`, start: 0, duration: 3600, ...patch }),
  },
];

/** Sound tracks A1, A2 … named by `names`, with a sound on each: `s1` on `a1`, and so on. */
function project(names: string[], edits: Edit[] = []): Project {
  return applyEdits(emptyProject(), [
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
    ...names.map((name, i): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack('audio', i), id: `a${i + 1}`, name },
    })),
    ...names.flatMap((_, i) => sound(`s${i + 1}`, `a${i + 1}`)),
    ...edits,
  ]);
}
const mark = (id: ID, patch: Partial<Track>): Edit => ({ op: 'updateTrack', id, patch });
const SPEAKS = { speech: true };
const DOWN = { duck: { ...DEFAULT_DUCK, enabled: true } };

/** Somebody who has listened: `heard` by file. A file that is not in there is still being listened to. */
function listener(heard: Record<ID, Spans>, part = 0.4) {
  const told = new Set<() => void>();
  return {
    version: 1,
    of: (id: ID) => heard[id] ?? null,
    known: (id: ID) => heard[id] ?? null,
    whyUnheard: () => null,
    progress: () => part,
    subscribe: (fn: () => void) => {
      told.add(fn);
      return () => told.delete(fn);
    },
    ready: async () => {},
  } as unknown as SpeechFinder;
}
const TALK: Spans = [
  [2, 4],
  [7, 8],
  [11, 13],
];

function stage(p: Project, speech = listener({ 'f-s1': TALK }), role?: Role) {
  const store = storeOf(p);
  open(store, 0, role);
  Object.assign(currentSession()!, { speech });
  const tracks = () => store.get().tracks;
  return { store, tracks, steps: () => store.undoManager.undoStack.length };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 });
  useUI.getState().set({ workspace: 'edit', mixerDrawer: null, selection: [], linkedSelection: true });
});
afterEach(() => vi.unstubAllGlobals());

describe('the one press', () => {
  it('lowers the music for the track that is marked, in one step, and takes it back', () => {
    const { store, tracks, steps } = stage(project(['Voice', ''], [mark('a1', SPEAKS)]));
    useUI.getState().select(['s2']);
    const before = steps();
    cmd.toggleDucking();
    expect(tracks().a2.duck).toEqual({ ...DEFAULT_DUCK, enabled: true });
    expect(steps()).toBe(before + 1);
    expect(said()).toEqual(['A2 goes down while somebody speaks on Voice.']);
    const [[, , action]] = told();
    expect(action?.label).toBe('Change');
    action!.run();
    expect(useUI.getState()).toMatchObject({
      workspace: 'audio',
      mixerDrawer: { kind: 'track', id: 'a2', at: 'ducking' },
    });
    // The offer to change it stands while the track goes down, whatever else is done.
    const over = vi.fn();
    const leave = action!.watch!(over);
    store.commit([{ op: 'updateTrack', id: 'a1', patch: { volume: -3 } }]);
    expect(over).not.toHaveBeenCalled();
    store.undoManager.undo();
    store.undoManager.undo();
    expect(over).toHaveBeenCalled();
    leave?.();
    store.undoManager.redo();

    cmd.toggleDucking();
    expect(tracks().a2.duck).toEqual(DEFAULT_DUCK);
    expect(tracks().a1.speech).toBe(true);
    expect(said().at(-1)).toBe('A2 stays at its level now.');
    store.undoManager.undo();
    store.undoManager.undo();
    expect(tracks().a2.duck).toBeNull();
  });

  it('keeps how far and how fast it was set to go', () => {
    const own = { ...DEFAULT_DUCK, amount: -20, enabled: false };
    const { tracks } = stage(project(['Voice', 'Music'], [mark('a1', SPEAKS), mark('a2', { duck: own })]));
    cmd.toggleDucking(['a2']);
    expect(tracks().a2.duck).toEqual({ ...own, enabled: true });
  });

  it('finds the voice by the sound of the camera, and marks it in the same step', () => {
    const camera = sound('cam', 'a1', { start: 4000, linkId: 'l' });
    const shot: Edit = { op: 'addClip', clip: makeClip('solid', 'v1', { id: 'pic', linkId: 'l' }) };
    const { store, tracks } = stage(project(['', 'Music'], [...camera, shot]));
    cmd.toggleDucking(['a2']);
    expect(tracks().a1.speech).toBe(true);
    expect(tracks().a2.duck?.enabled).toBe(true);
    expect(said()).toEqual(['Music goes down while somebody speaks on A1.']);
    store.undoManager.undo();
    expect([tracks().a1.speech, tracks().a2.duck]).toEqual([false, null]);
  });

  it('says what was taken for the voice when the song lies on the track with the sound of the video', () => {
    const camera = sound('cam', 'a1', { start: 4000, linkId: 'l' });
    const shot: Edit = { op: 'addClip', clip: makeClip('solid', 'v1', { id: 'pic', linkId: 'l' }) };
    const { store, tracks } = stage(project(['', ''], [...camera, shot]));
    const plain = 'A2 goes down while somebody speaks on A1.';
    useUI.getState().select(['s1']);
    cmd.toggleDucking();
    expect(said()).toEqual([`A1 also has the sound of the video, which was taken for the voice. ${plain}`]);
    told()[0][2]!.run();
    expect(useUI.getState().mixerDrawer).toMatchObject({ id: 'a2', at: 'ducking' });
    // On the sound of the video itself, or where somebody has said who speaks, there is nothing to explain.
    for (const [picked, speech] of [
      ['cam', false],
      ['s1', true],
    ] as const) {
      store.undoManager.undo();
      store.commit([mark('a1', { speech })]);
      vi.mocked(toast).mockClear();
      useUI.getState().select([picked]);
      cmd.toggleDucking();
      expect(said()).toEqual([plain]);
    }
    expect(tracks().a1.duck).toBeNull();
  });

  it('is about the music when it is made on the clip of the one who speaks', () => {
    const { store, tracks } = stage(project(['Voice', 'Song', 'Hum'], [mark('a1', SPEAKS)]));
    const entry = () => duckEntry(store.get(), 'a1');
    expect(entry()).toMatchObject({ label: 'Lower the music while this is speaking', on: false });
    expect(duckEntry(store.get(), 'a2').label).toBe('Lower while somebody speaks');
    useUI.getState().select(['s1']);
    cmd.toggleDucking();
    expect(said()).toEqual(['Song and Hum go down while somebody speaks on Voice.']);
    expect([tracks().a1.duck, tracks().a2.duck?.enabled, tracks().a3.duck?.enabled]).toEqual([
      null,
      true,
      true,
    ]);
    expect(entry().on).toBe(true);
    cmd.toggleDucking();
    expect(said().at(-1)).toBe('Song and Hum stay at their level now.');
    expect(entry().on).toBe(false);
  });

  it('taken back on one of two who speak leaves the music going down for the other', () => {
    const { tracks } = stage(
      project(['Ada', 'Bo', 'Music'], [mark('a1', SPEAKS), mark('a2', SPEAKS), mark('a3', DOWN)]),
    );
    cmd.toggleDucking(['a1']);
    expect(said()).toEqual(['Music no longer goes down for Ada.']);
    expect([tracks().a1.speech, tracks().a2.speech, tracks().a3.duck?.enabled]).toEqual([false, true, true]);
  });

  it('is for the tracks of all selected sounds, and off only where it is on for all of them', () => {
    const { tracks, steps } = stage(
      project(['Voice', 'Song', 'Hum'], [mark('a1', SPEAKS), mark('a2', DOWN)]),
    );
    useUI.getState().select(['s2', 's3']);
    const before = steps();
    cmd.toggleDucking();
    expect([tracks().a2.duck?.enabled, tracks().a3.duck?.enabled]).toEqual([true, true]);
    expect(steps()).toBe(before + 1);
    cmd.toggleDucking();
    expect([tracks().a2.duck?.enabled, tracks().a3.duck?.enabled]).toEqual([false, false]);
  });

  it('asks where there is no telling who speaks, writes nothing, and goes by the answer', () => {
    const { tracks, steps } = stage(project(['', '', '']));
    const before = steps();
    cmd.toggleDucking(['a2']);
    expect(steps()).toBe(before);
    expect(said()).toEqual(['Tick the tracks somebody speaks on.']);
    expect(useUI.getState().mixerDrawer).toEqual({ kind: 'track', id: 'a2', at: 'ducking', asks: true });

    cmd.setSpeaking('a1', true, 'a2');
    expect([tracks().a1.speech, tracks().a2.duck?.enabled]).toEqual([true, true]);
    expect(steps()).toBe(before + 1);
    expect(useUI.getState().mixerDrawer).toEqual({ kind: 'track', id: 'a2' });
    // From then on a tick is a tick, also where it is taken away.
    cmd.setDucking('a2', false);
    cmd.setSpeaking('a3', true, 'a2');
    cmd.setSpeaking('a1', false, 'a2');
    expect([tracks().a1.speech, tracks().a3.speech, tracks().a2.duck?.enabled]).toEqual([false, true, false]);
  });

  it('takes the pressed track itself for an answer: then the others go down for it', () => {
    const { tracks, steps } = stage(project(['', '', '']));
    const before = steps();
    cmd.toggleDucking(['a1']);
    cmd.setSpeaking('a1', true, 'a1');
    expect([tracks().a1.speech, tracks().a1.duck]).toEqual([true, null]);
    expect([tracks().a2.duck?.enabled, tracks().a3.duck?.enabled]).toEqual([true, true]);
    expect(steps()).toBe(before + 1);
    expect(said().at(-1)).toBe('A2 and A3 go down while somebody speaks on A1.');
    // The drawer is that of the music from then on, and nothing is asked any more.
    expect(useUI.getState().mixerDrawer).toEqual({ kind: 'track', id: 'a2', at: 'ducking' });
  });

  it('does not take one of two for the voice of the other where both can be it', () => {
    // Two shots with their sound, on two tracks.
    const picture = (id: ID, linkId: string): Edit => ({
      op: 'addClip',
      clip: makeClip('solid', 'v1', { id, linkId, start: id === 'p1' ? 0 : 60, duration: 60 }),
    });
    const { tracks, steps } = stage(
      project(
        ['', ''],
        [
          picture('p1', 'L1'),
          picture('p2', 'L2'),
          { op: 'updateClip', id: 's1', patch: { linkId: 'L1' } },
          { op: 'updateClip', id: 's2', patch: { linkId: 'L2' } },
        ],
      ),
    );
    const before = steps();
    cmd.toggleDucking(['a1', 'a2']);
    expect(said()).toEqual(['Tick the tracks somebody speaks on.']);
    expect([steps(), tracks().a1.duck, tracks().a2.duck]).toEqual([before, null, null]);
  });

  it('says why where it cannot be done', () => {
    stage(project(['']));
    cmd.toggleDucking(['a1']);
    expect(said()).toEqual([
      'The music and the voice are on one track. Move one of them to a track of its own, then try again.',
    ]);
    stage(project(['Voice'], [mark('a1', SPEAKS)]));
    cmd.toggleDucking(['a1']);
    expect(said().at(-1)).toBe('Voice is the track somebody speaks on. Do this on the track with the music.');
  });

  it('without a selection means the only music there is, and asks where there is more', () => {
    expect(musicMeant(project(['Voice', 'Music'], [mark('a1', SPEAKS)]))).toEqual(['a2']);
    const { tracks } = stage(project(['Voice', 'Song', 'Hum'], [mark('a1', SPEAKS)]));
    cmd.toggleDucking();
    expect(said()).toEqual(['Select the music on the timeline first.']);
    expect(tracks().a2.duck).toBeNull();
    stage(emptyProject());
    cmd.toggleDucking();
    expect(said().at(-1)).toBe('There is no sound on the timeline yet.');
    // The only one there is is the one that is meant, also where it cannot be done on it.
    stage(project(['']));
    cmd.toggleDucking();
    expect(said().at(-1)).toMatch(/^The music and the voice are on one track\./);
  });

  it('is about the track of the crossfade that is selected in place of its clips', () => {
    const fade: Edit = {
      op: 'updateClip',
      id: 's2',
      patch: { transIn: makeTransition('crossDissolve', 20) },
    };
    const { tracks } = stage(project(['Voice', 'Song', 'Hum'], [mark('a1', SPEAKS), fade]));
    useUI.getState().set({ selection: [], selectedTransition: { clipId: 's2', side: 'in' } });
    cmd.toggleDucking();
    expect(said()).toEqual(['Song goes down while somebody speaks on Voice.']);
    expect([tracks().a2.duck?.enabled, tracks().a3.duck]).toEqual([true, null]);
    useUI.getState().set({ selectedTransition: null });
  });

  it('is not for somebody who may only look', () => {
    const { tracks } = stage(project(['Voice', 'Music'], [mark('a1', SPEAKS)]), undefined, 'viewer');
    cmd.toggleDucking(['a2']);
    expect(tracks().a2.duck).toBeNull();
    expect(said()).toHaveLength(1);
  });

  it('says once that there was nobody, when the voices have been listened to', async () => {
    stage(project(['', 'Music'], [mark('a1', SPEAKS)]), listener({ 'f-s1': [] }));
    cmd.toggleDucking(['a2']);
    await vi.waitFor(() => expect(said()).toHaveLength(2));
    expect(said()[1]).toBe('No speech was found on A1, so Music stays as loud as it is.');

    vi.mocked(toast).mockClear();
    stage(project(['', 'Music'], [mark('a1', SPEAKS)]));
    cmd.toggleDucking(['a2']);
    await Promise.resolve();
    await Promise.resolve();
    expect(said()).toHaveLength(1);
  });
});

describe('the listening that takes a while', () => {
  /** Somebody who has not heard anything until `heard` is called. */
  function later() {
    let heard = (): void => {};
    const come = new Promise<void>((resolve) => (heard = resolve));
    const speech = listener({ 'f-s1': [] });
    return { speech: { ...speech, ready: () => come } as unknown as SpeechFinder, heard: () => heard() };
  }
  const p = () => project(['', 'Music'], [mark('a1', SPEAKS)]);
  const turn = () => new Promise((resolve) => setTimeout(resolve));

  it('is waited for before it is said that there was nobody', async () => {
    const { speech, heard } = later();
    stage(p(), speech);
    cmd.toggleDucking(['a2']);
    await turn();
    expect(said()).toHaveLength(1);
    heard();
    await turn();
    expect(said()).toHaveLength(2);
  });

  it('says nothing into another project that was opened meanwhile', async () => {
    const { speech, heard } = later();
    stage(p(), speech);
    cmd.toggleDucking(['a2']);
    stage(emptyProject());
    heard();
    await turn();
    expect(said()).toHaveLength(1);
  });
});

describe('the switch in the drawer', () => {
  it('is about its own track, whoever speaks on it', () => {
    const { tracks } = stage(project(['Voice', 'Music'], [mark('a1', SPEAKS), mark('a2', SPEAKS)]));
    cmd.setDucking('a1', true);
    expect([tracks().a1.duck?.enabled, tracks().a2.duck]).toEqual([true, null]);
    expect(said()).toEqual([]);
    cmd.setDucking('a1', false);
    expect(tracks().a1.duck?.enabled).toBe(false);
  });

  it('switches off without a question, whoever is marked by then', () => {
    const { tracks } = stage(project(['', ''], [mark('a2', DOWN)]));
    cmd.setDucking('a2', false);
    expect(tracks().a2.duck?.enabled).toBe(false);
    expect([said(), useUI.getState().mixerDrawer]).toEqual([[], null]);
  });

  it('asks as well where nobody is marked and nobody can be guessed', () => {
    const { tracks } = stage(project(['', '']));
    cmd.setDucking('a2', true);
    expect(tracks().a2.duck).toBeNull();
    expect(useUI.getState().mixerDrawer).toMatchObject({ id: 'a2', asks: true });
    expect(said()).toEqual(['Tick the tracks somebody speaks on.']);
  });

  it('does nothing on a track that somebody else has just deleted', () => {
    const { store, steps } = stage(project(['Voice', 'Music'], [mark('a1', SPEAKS)]));
    store.commit([{ op: 'removeTrack', id: 'a2' }]);
    const before = steps();
    cmd.setDucking('a2', true);
    cmd.setSpeaking('a2', true, 'a1');
    expect([steps(), said()]).toEqual([before, []]);
  });
});

describe('the answer to who speaks', () => {
  it('has a track go down for itself in no case', () => {
    const { store, tracks } = stage(project(['', '']));
    cmd.setDucking('a1', true);
    expect(useUI.getState().mixerDrawer).toMatchObject({ id: 'a1', asks: true });
    // Somebody else takes the only other sound away before the question is answered.
    store.commit([{ op: 'removeClip', id: 's2' }]);
    cmd.setSpeaking('a1', true, 'a1');
    expect([tracks().a1.speech, tracks().a1.duck]).toEqual([true, null]);
  });
});

describe('what is said of a track that goes down', () => {
  const p = project(['Voice', 'Music'], [mark('a1', SPEAKS), mark('a2', DOWN)]);
  const now = (speech: SpeechFinder, on = p) => duckNowSaid(duckNow(on, 'a2', speech));

  it('is how often, or what it waits for, or why it does not', () => {
    expect(now(listener({ 'f-s1': TALK }))).toBe('Goes down 3 times');
    expect(now(listener({ 'f-s1': [[2, 4]] }))).toBe('Goes down once');
    expect(now(listener({ 'f-s1': TALK.slice(1) }))).toBe('Goes down twice');
    expect(now(listener({}))).toBe('Listening to the voices… 40 %');
    expect(now(listener({ 'f-s1': [] }))).toBe('No speech found');
    const without = (why: Unheard): SpeechFinder =>
      ({ ...listener({ 'f-s1': [] }), known: () => null, whyUnheard: () => why }) as unknown as SpeechFinder;
    expect(now(without('away'))).toBe('A file with a voice is not here yet');
    expect(now(without('unreadable'))).toBe('A file with a voice cannot be read');
    expect(now(listener({}), applyEdits(p, [mark('a1', { speech: false })]))).toBe(
      'Tick the tracks somebody speaks on',
    );
  });

  it('is part of what a clip on it is called', () => {
    expect(describeSelection(p, ['s2'])).toMatch(/goes down while somebody speaks$/);
    expect(describeSelection(p, ['s1'])).not.toMatch(/goes down/);
    expect(describeClip(p.clips.s2, 'A2', p.settings, {}, null, { ducked: true })).toMatch(/goes down/);
  });
});

describe('the dips on the lane', () => {
  /** The outlines filled with the shade of a fade on the lane of the music, as `x,y` points. */
  function shaded(p: Project, ducking = duckingOnTrack(p, 'a2', listener({ 'f-s1': TALK })), scrollX = 0) {
    vi.stubGlobal('document', { createElement: () => ({ style: {}, remove() {} }) });
    // A colour comes out as the name of what it was asked for.
    vi.stubGlobal('getComputedStyle', ({ style }: { style: { color: string } }) => ({
      get color() {
        return style.color;
      },
      getPropertyValue: () => '1',
    }));
    const found: [number, number][][] = [];
    let path: [number, number][] = [];
    const ctx: Record<string | symbol, unknown> = {
      canvas: { appendChild() {} },
      beginPath: () => (path = []),
      moveTo: (x: number, y: number) => path.push([x, y]),
      lineTo: (x: number, y: number) => path.push([x, y]),
      fill: () => String(ctx.fillStyle).includes('fade') && found.push(path),
    };
    const canvas = new Proxy(ctx, { get: (t, key) => t[key] ?? (() => {}) });
    const view = { scrollX, ppf: 1, width: 600, height: 64, dpr: 1, offline: new Set<string>(), ducking };
    drawLane(
      canvas as unknown as CanvasRenderingContext2D,
      p,
      clipsOnTrack(p, 'a2'),
      view,
      new TimelineMedia(async () => null),
    );
    return found;
  }

  it('are shaded as deep as the music goes down, where it does and nowhere else', () => {
    const p = project(['Voice', 'Music'], [mark('a1', SPEAKS), mark('a2', DOWN)]);
    const [path] = shaded(p);
    const top = Math.min(...path.map(([, y]) => y));
    const floor = 64;
    /** How much of the body is shaded at a frame, from 0 to 1. */
    const depth = (frame: number) =>
      (Math.max(...path.filter(([x]) => Math.abs(x - frame) <= 1).map(([, y]) => y)) - top) / (floor - top);
    expect(depth(3 * 30)).toBeCloseTo(1 - 10 ** (-12 / 20), 2);
    expect(depth(12 * 30)).toBeCloseTo(1 - 10 ** (-12 / 20), 2);
    for (const second of [0.5, 5.6, 9.5, 15]) expect(depth(second * 30)).toBe(0);
    // It comes on over the time that was set, and scrolls with the clip.
    expect(depth(2 * 30 - 6)).toBeGreaterThan(0.1);
    expect(depth(2 * 30 - 6)).toBeLessThan(0.6);
    const [moved] = shaded(p, undefined, 60);
    const at = (points: [number, number][], x: number) => points.find(([px]) => px === x)?.[1];
    expect(at(moved, 30)).toBe(at(path, 90));
  });

  it('are not there for a track that stays at its level, nor while nothing is known', () => {
    const p = project(['Voice', 'Music'], [mark('a1', SPEAKS)]);
    expect(shaded(p, null)).toEqual([]);
    const waiting = applyEdits(p, [mark('a2', DOWN)]);
    expect(shaded(waiting, duckingOnTrack(waiting, 'a2', listener({})))).toEqual([]);
  });
});
