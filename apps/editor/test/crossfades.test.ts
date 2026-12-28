/** Crossfades between two sounds, as they are made, changed and read of: see `state/crossfades.ts`. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { cmd, LOCKED_TRACK } from '../src/state/commands';
import {
  asHeard,
  crossedAt,
  crossfadeDrop,
  crossfadeOf,
  crossfadeSaid,
  crossfadeSpoken,
  crossfadeTargets,
  crossfadeTip,
  fadeHeld,
  fadeTakenTo,
  meansCrossfade,
  NO_CLIP_BEFORE,
  NO_CUT_TO_FADE,
  NOTHING_BEYOND,
  transitionLength,
  transitionPartners,
  withoutTransition,
} from '../src/state/crossfades';
import { describeSelection, describeTransition } from '../src/features/timeline/describe';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const said = (): string[] =>
  vi
    .mocked(toast)
    .mock.calls.map(([text]) => String(text))
    .splice(0);

const fade = (duration: number) => ({ type: 'crossfade', duration, params: {} });
const set = (id: ID, patch: Partial<Clip>): Edit => ({ op: 'updateClip', id, patch });

/**
 * Three shots of two seconds with their sound, cut together at 60 and 120, and on a second track the two
 * halves of a song cut at 90, with a sound far behind it. Every file has ten seconds, of which a clip shows
 * the middle, so that there is a second of sound beyond each cut; the files of `s3` and `m1` have none.
 */
function film(): Project {
  const [v, a, m] = [makeTrack('video', 0), makeTrack('audio', 0), makeTrack('audio', 1)];
  const asset = (id: string, duration = 10): Edit => ({
    op: 'addAsset',
    asset: {
      ...ASSET_DEFAULTS,
      id,
      name: `${id}.mp4`,
      kind: 'video',
      duration,
      hasVideo: true,
      hasAudio: true,
    },
  });
  const clip = (id: ID, trackId: ID, start: number, init: Partial<Clip>): Edit => ({
    op: 'addClip',
    clip: makeClip(id[0] === 'v' ? 'video' : 'audio', trackId, {
      id,
      start,
      duration: 60,
      sourceIn: 1,
      ...init,
    }),
  });
  return applyEdits(emptyProject(), [
    { op: 'addTrack', track: { ...v, id: 'v' } },
    { op: 'addTrack', track: { ...a, id: 'a' } },
    { op: 'addTrack', track: { ...m, id: 'm' } },
    ...['one', 'two', 'song'].map((id) => asset(id)),
    asset('short', 2),
    clip('v1', 'v', 0, { assetId: 'one', linkId: 'A' }),
    clip('s1', 'a', 0, { assetId: 'one', linkId: 'A' }),
    clip('v2', 'v', 60, { assetId: 'two', linkId: 'B' }),
    clip('s2', 'a', 60, { assetId: 'two', linkId: 'B' }),
    clip('v3', 'v', 120, { assetId: 'short', sourceIn: 0, linkId: 'C' }),
    clip('s3', 'a', 120, { assetId: 'short', sourceIn: 0, linkId: 'C' }),
    clip('m1', 'm', 0, { assetId: 'song', sourceIn: 0, duration: 90 }),
    clip('m2', 'm', 90, { assetId: 'song', sourceIn: 3 }),
    clip('m3', 'm', 300, { assetId: 'one' }),
  ]);
}
const apply = (p: Project, ...edits: Edit[]): Project => applyEdits(p, edits);
const lengths = (p: Project): Record<ID, number> =>
  Object.fromEntries(
    Object.values(p.clips).flatMap((c) => (c.transIn ? [[c.id, c.transIn.duration] as const] : [])),
  );

beforeEach(() => {
  vi.mocked(toast).mockClear();
  ui().set({
    selection: [],
    selectedTransition: null,
    linkedSelection: true,
    crossfadeSeconds: 0.2,
    defaultTransition: 'crossDissolve',
    seqPath: [],
  });
});

describe('which cuts a crossfade goes on', () => {
  it('those at which a selected sound begins, and those of the sound of a selected picture', () => {
    const p = film();
    expect(crossfadeTargets(p, ['s1', 's2', 's3'], 0)).toEqual(['s2', 's3']);
    expect(crossfadeTargets(p, ['v2'], 0)).toEqual(['s2']);
    expect(crossfadeTargets(p, ['v2', 's2'], 0)).toEqual(['s2']);
    // The first sound begins at nothing: the cut is the one it ends at.
    expect(crossfadeTargets(p, ['m1'], 0)).toEqual(['m2']);
    expect(crossfadeTargets(p, ['m3'], 0)).toEqual([]);
    const split = apply(p, set('s2', { start: 65, duration: 55 }));
    expect(crossfadeTargets(split, ['v2'], 0)).toEqual([]);
  });

  it('without a selection the one nearest the playhead, on a track that can be changed', () => {
    const p = film();
    expect(crossfadeTargets(p, [], 80)).toEqual(['m2']);
    expect(crossfadeTargets(p, [], 60)).toEqual(['s2']);
    const locked = apply(p, { op: 'updateTrack', id: 'm', patch: { locked: true } });
    expect(crossfadeTargets(locked, [], 80)).toEqual(['s2']);
    // A sound that is switched off is nothing to come out of.
    expect(crossfadeTargets(apply(p, set('m1', { enabled: false })), ['m2'], 0)).toEqual([]);
  });

  it('is what Shift+D means for sounds alone, and where there are only sounds', () => {
    const p = film();
    expect(meansCrossfade(p, ['s2'], 0)).toBe(true);
    expect(meansCrossfade(p, ['s2', 'v2'], 0)).toBe(false);
    expect(meansCrossfade(p, [], 0)).toBe(false);
    const heard = apply(p, ...['v1', 'v2', 'v3'].map((id): Edit => ({ op: 'removeClip', id })));
    expect(meansCrossfade(heard, [], 0)).toBe(true);
    expect(meansCrossfade(emptyProject(), [], 0)).toBe(false);
  });

  it('dropped on a sound it takes the nearer cut, or the only one', () => {
    const p = film();
    expect(crossfadeDrop(p, 's2', 'in')).toBe('s2');
    expect(crossfadeDrop(p, 's2', 'out')).toBe('s3');
    expect(crossfadeDrop(p, 's1', 'in')).toBe('s2');
    expect(crossfadeDrop(p, 's3', 'out')).toBe('s3');
    expect(crossfadeDrop(p, 'm3', 'in')).toBeNull();
    expect(crossfadeDrop(p, 'v2', 'in')).toBeNull();
  });
});

describe('the commands', () => {
  const stage = (p = film(), frame = 0, role: 'owner' | 'viewer' = 'owner') => {
    const store = storeOf(p);
    return { store, player: open(store, frame, role) };
  };

  it('puts a crossfade of a fifth of a second on the cut of a selected sound, and selects it', () => {
    const { store } = stage();
    ui().set({ selection: ['s2'] });
    cmd.addDefaultTransition();
    expect(lengths(store.get())).toEqual({ s2: 6 });
    expect(ui().selectedTransition).toEqual({ clipId: 's2', side: 'in' });
    expect(said()).toEqual([]);
    // Again: it is there, and keeps what it is.
    ui().set({ crossfadeSeconds: 1, selectedTransition: null, selection: ['s2'] });
    cmd.addDefaultTransition();
    expect(lengths(store.get())).toEqual({ s2: 6 });
    expect(ui().selectedTransition).toEqual({ clipId: 's2', side: 'in' });
    expect(said()).toEqual([]);
    store.undo();
    expect(lengths(store.get())).toEqual({});
  });

  it('with a picture it is as long as the transition of that, in one step', () => {
    const { store } = stage();
    ui().set({ selection: ['v2', 's2'] });
    cmd.addDefaultTransition();
    expect(lengths(store.get())).toEqual({ v2: 18, s2: 18 });
    expect(ui().selectedTransition).toEqual({ clipId: 'v2', side: 'in' });
    store.undo();
    expect(lengths(store.get())).toEqual({});
  });

  it('is let go of by Delete when it has been taken back, and nothing is deleted in its place', () => {
    const { store } = stage();
    ui().set({ selection: ['v2', 's2'] });
    cmd.addDefaultTransition();
    store.undo();
    const before = store.get();
    cmd.delete();
    expect(store.get()).toBe(before);
    expect(ui().selectedTransition).toBeNull();
  });

  it('leaves the sound alone that is locked, has a crossfade, or is cut elsewhere', () => {
    const dissolve = (p: Project): Record<ID, number> => {
      const { store } = stage(p);
      cmd.applyTransition('crossDissolve', 'v2');
      expect(store.get().clips.v2.transIn?.type).toBe('crossDissolve');
      const { s2 } = lengths(store.get());
      return s2 === undefined ? {} : { s2 };
    };
    expect(dissolve(film())).toEqual({ s2: 18 });
    expect(dissolve(apply(film(), { op: 'updateTrack', id: 'a', patch: { locked: true } }))).toEqual({});
    expect(dissolve(apply(film(), set('s2', { transIn: fade(6) })))).toEqual({ s2: 6 });
    // Nothing touches the sound at its head: a crossfade there would wait for whatever comes to lie there.
    expect(dissolve(apply(film(), set('s1', { duration: 50 })))).toEqual({});
  });

  it('says on how many cuts, and where there is no sound beyond one', () => {
    const { store } = stage();
    ui().set({ selection: ['s1', 's2', 's3'] });
    cmd.addCrossfade();
    expect(said()).toEqual(['Crossfade added to 2 cuts']);
    vi.mocked(toast).mockClear();
    cmd.addCrossfade();
    expect(said()).toEqual(['There is a crossfade on each of these cuts already.']);
    expect(Object.keys(lengths(store.get()))).toEqual(['s2', 's3']);
  });

  it('says so where it only softens the cut', () => {
    // Neither file has anything beyond the cut.
    stage(
      apply(film(), set('m1', { assetId: 'short', duration: 60 }), set('m2', { start: 60, sourceIn: 0 })),
    );
    ui().set({ selection: ['m2'] });
    cmd.addCrossfade();
    expect(said()).toEqual([NOTHING_BEYOND]);
  });

  it('says at how many of several cuts it only softens', () => {
    // Beyond the cut at 60 neither file has any more; beyond the one at 120 the one before it has.
    const bare = (p: Project): Project =>
      apply(p, set('s1', { assetId: 'short', sourceIn: 0 }), set('s2', { sourceIn: 0 }));
    stage(bare(film()));
    ui().set({ selection: ['s2', 's3'] });
    cmd.addCrossfade();
    expect(said()).toEqual([
      'Crossfade added to 2 cuts. At 1 of them there is no sound beyond the cut, so it only softens it.',
    ]);
    vi.mocked(toast).mockClear();
    stage(apply(bare(film()), set('s2', { assetId: 'short', sourceIn: 0 })));
    cmd.addCrossfade();
    expect(said()).toEqual([
      'Crossfade added to 2 cuts. There is no sound beyond the cut, so it only softens it.',
    ]);
  });

  it('is taken off without a word about a lock where somebody else was quicker', () => {
    const { store } = stage(apply(film(), set('m2', { transIn: fade(18) })));
    store.commit([set('m2', { transIn: null })]);
    cmd.removeCrossfades(['m2']);
    expect(said()).toEqual([]);
  });

  it('is not selected any more once it is off, and another one stays selected', () => {
    const p = apply(film(), set('m2', { transIn: fade(18) }), set('s3', { transIn: fade(18) }));
    stage(p);
    const held = { clipId: 'm2', side: 'in' as const };
    ui().set({ selectedTransition: held });
    cmd.removeCrossfades(['s3']);
    expect(ui().selectedTransition).toEqual(held);
    cmd.removeCrossfades(['m2']);
    expect(ui().selectedTransition).toBeNull();
    stage(p);
    ui().set({ selectedTransition: held });
    expect(cmd.removeTransition('m2', 'in')).toBe(true);
    expect(ui().selectedTransition).toBeNull();
  });

  it('says why there is none: no cut, a lock, no clip at all', () => {
    const { store } = stage();
    ui().set({ selection: ['m3'] });
    cmd.addDefaultTransition();
    expect(said()).toEqual([NO_CUT_TO_FADE]);
    vi.mocked(toast).mockClear();
    store.commit([{ op: 'updateTrack', id: 'a', patch: { locked: true } }]);
    ui().set({ selection: ['s2'] });
    cmd.addDefaultTransition();
    cmd.removeCrossfades(['s2']);
    expect(cmd.removeTransition('s2', 'in')).toBe(false);
    expect(said()).toEqual([LOCKED_TRACK, LOCKED_TRACK, LOCKED_TRACK]);
    expect(lengths(store.get())).toEqual({});
    vi.mocked(toast).mockClear();
    stage(emptyProject());
    cmd.addCrossfade();
    expect(said()).toEqual(['Add a clip first, then drop a transition on a cut.']);
  });

  it('lets somebody who only looks change nothing', () => {
    const { store } = stage(film(), 0, 'viewer');
    ui().set({ selection: ['s2'] });
    cmd.addCrossfade();
    expect(lengths(store.get())).toEqual({});
    expect(said()).toHaveLength(1);
  });

  it('is deleted with the transition of its picture while linked selection is on, and alone without', () => {
    const p = apply(film(), set('v2', { transIn: fade(18) }), set('s2', { transIn: fade(18) }));
    const { store } = stage(p);
    ui().set({ selectedTransition: { clipId: 's2', side: 'in' } });
    cmd.delete();
    expect(lengths(store.get())).toEqual({});
    store.undo();
    expect(lengths(store.get())).toEqual({ v2: 18, s2: 18 });
    ui().set({ linkedSelection: false, selectedTransition: { clipId: 's2', side: 'in' } });
    cmd.delete();
    expect(lengths(store.get())).toEqual({ v2: 18 });
    store.undo();
    // The menu of the sound names the crossfade, and takes that alone.
    ui().set({ linkedSelection: true });
    cmd.removeCrossfades(['s2', 'v2']);
    expect(lengths(store.get())).toEqual({ v2: 18 });
  });

  it('keeps the length somebody gave one for the next, but not that of one with a picture', () => {
    const { store } = stage(
      apply(film(), set('m2', { transIn: fade(15) }), set('s2', { transIn: fade(18) })),
    );
    cmd.rememberCrossfade('m2');
    expect(ui().crossfadeSeconds).toBe(0.5);
    ui().set({ selection: ['s3'] });
    cmd.addCrossfade();
    expect(lengths(store.get()).s3).toBe(15);
    store.commit([set('v2', { transIn: fade(18) })]);
    cmd.rememberCrossfade('s2');
    expect(ui().crossfadeSeconds).toBe(0.5);
    // Nor that of a transition between two pictures, whether or not a sound goes with it.
    store.commit([set('v3', { transIn: fade(24) })]);
    ui().set({ linkedSelection: false });
    cmd.rememberCrossfade('v3');
    cmd.rememberCrossfade('m3');
    expect(ui().crossfadeSeconds).toBe(0.5);
  });
});

describe('a picture and its sound going over together', () => {
  const p = apply(film(), set('v2', { transIn: fade(18) }), set('s2', { transIn: fade(10) }));

  it('are what is linked, begins at the same frame and has a transition there', () => {
    expect(transitionPartners(p, 'v2', 'in')).toEqual(['s2']);
    expect(transitionPartners(p, 's2', 'in')).toEqual(['v2']);
    expect(transitionPartners(p, 'v2', 'out')).toEqual([]);
    expect(transitionPartners(p, 'v3', 'in')).toEqual([]);
    // At the other end they have to end together.
    const out = apply(p, set('v1', { transOut: fade(6) }), set('s1', { transOut: fade(6) }));
    expect(transitionPartners(out, 'v1', 'out')).toEqual(['s1']);
    expect(transitionPartners(apply(out, set('s1', { duration: 50 })), 'v1', 'out')).toEqual([]);
    expect(
      transitionPartners(apply(p, { op: 'updateTrack', id: 'a', patch: { locked: true } }), 'v2', 'in'),
    ).toEqual([]);
  });

  it('get one length, each as far as it goes, and are taken off together', () => {
    const tight = apply(p, set('s1', { start: 40, duration: 20 }));
    const longer = applyEdits(tight, transitionLength(tight, 'v2', 'in', 30, true));
    expect(lengths(longer)).toEqual({ v2: 30, s2: 20 });
    expect(lengths(applyEdits(p, transitionLength(p, 'v2', 'in', 30, false)))).toEqual({ v2: 30, s2: 10 });
    expect(lengths(applyEdits(p, withoutTransition(p, 's2', 'in', true)))).toEqual({});
  });
});

describe('the handle of a fade taken over the cut', () => {
  const p = apply(film(), set('s2', { fadeIn: 8 }), set('s1', { fadeOut: 5 }));

  it('makes a crossfade twice as long as it is past the cut, and gives the fade back', () => {
    const held = fadeHeld(p, p.clips.s2, 'in');
    const past = fadeTakenTo(p, p.clips.s2, 'in', -6.4, held);
    expect(past.crossfade).toBe(12);
    const over = applyEdits(p, past.edits);
    expect(over.clips.s2).toMatchObject({ fadeIn: 0, transIn: { type: 'crossfade', duration: 12 } });
    const back = applyEdits(over, fadeTakenTo(over, over.clips.s2, 'in', 4, held, true).edits);
    expect(back.clips.s2).toMatchObject({ fadeIn: 4, transIn: null });
  });

  it('leaves the crossfade alone that somebody else puts on the cut meanwhile', () => {
    const held = fadeHeld(p, p.clips.s1, 'out');
    const theirs = apply(p, set('s2', { transIn: fade(24) }));
    const mine = applyEdits(theirs, fadeTakenTo(theirs, theirs.clips.s1, 'out', 5, held).edits);
    expect(mine.clips.s1.fadeOut).toBe(5);
    expect(mine.clips.s2.transIn).toEqual(fade(24));
  });

  it('from the clip before the cut as well', () => {
    const held = fadeHeld(p, p.clips.s1, 'out');
    expect(held.later).toBe('s2');
    const over = applyEdits(p, fadeTakenTo(p, p.clips.s1, 'out', -50, held).edits);
    // No longer than the shorter of the two clips, and its neighbour's own fade is left to it.
    expect(over.clips.s2).toMatchObject({ fadeIn: 8, transIn: { duration: 60 } });
    expect(over.clips.s1.fadeOut).toBe(0);
  });

  it('stops at the edge where no clip touches it, or none does any more', () => {
    const alone = fadeHeld(p, p.clips.m3, 'in');
    expect(alone.later).toBeNull();
    expect(applyEdits(p, fadeTakenTo(p, p.clips.m3, 'in', -9, alone).edits).clips.m3).toMatchObject({
      fadeIn: 0,
      transIn: null,
    });
    const held = fadeHeld(p, p.clips.s2, 'in');
    const apart = apply(p, set('s1', { duration: 50 }));
    expect(fadeTakenTo(apart, apart.clips.s2, 'in', -9, held).crossfade).toBeNull();
  });
});

describe('what is heard of a crossfade', () => {
  const at = (p: Project, id: ID) => {
    const heard = crossfadeOf(p, id)!;
    return [heard.state, heard.before, heard.after, crossfadeSaid(heard, p.settings)] as const;
  };

  it('all of it, a part, nothing, one take, or no clip beside it', () => {
    const p = apply(film(), ...['s2', 's3', 'm2', 'm3'].map((id) => set(id, { transIn: fade(18) })));
    expect(at(p, 's2')).toEqual(['heard', 9, 9, expect.stringMatching(/^One sound fades into the next/)]);
    // The file of the third sound begins where the clip does: there is nothing of it before the cut.
    expect(at(p, 's3')).toEqual([
      'short',
      0,
      9,
      'Only 0.3 s can be heard: one of the clips has no more sound beyond the cut.',
    ]);
    expect(crossfadeTip(crossfadeOf(p, 's3')!, p.settings)).toBe(
      'Only 0.3 s of 0.6 s can be heard: the sound ends there.',
    );
    expect(at(p, 'm2')[0]).toBe('through');
    expect(at(p, 'm3')).toEqual(['alone', 0, 18, NO_CLIP_BEFORE]);
    expect(crossfadeTip(crossfadeOf(p, 's2')!, p.settings)).toBeNull();
    expect(crossfadeOf(p, 's1')).toBeNull();
    expect(crossfadeOf(p, 'v2')).toBeNull();
  });

  it('is read out with its clip', () => {
    const p = apply(film(), set('s2', { transIn: fade(18) }), set('m3', { transIn: fade(18) }));
    expect(crossfadeSpoken(crossfadeOf(p, 's2')!, p.settings)).toBe(
      'crossfade of 0.6 seconds from the clip before',
    );
    expect(describeSelection(p, ['s2'])).toBe(
      'Audio, A1, 0:02.00 to 0:04.00, crossfade of 0.6 seconds from the clip before',
    );
    expect(describeSelection(p, ['m3'])).toContain('its crossfade is not heard, because no clip touches it');
  });

  it('is read out when it is what is selected, and so is the transition of a picture', () => {
    const p = apply(film(), set('s2', { transIn: fade(18) }), set('m3', { transIn: fade(18) }));
    const at = (clipId: ID, side: 'in' | 'out' = 'in') => describeTransition(p, { clipId, side });
    expect(at('s2')).toBe(
      'Selected on Audio, A1: crossfade of 0.6 seconds from the clip before. Delete removes it.',
    );
    expect(at('m3')).toBe(
      'Selected on Audio, A2: its crossfade is not heard, because no clip touches it. Delete removes it.',
    );
    expect(at('s1')).toBeNull();
    expect(at('gone')).toBeNull();
    const shown = apply(p, set('v1', { transOut: { type: 'dissolve', duration: 30, params: {} } }));
    expect(describeTransition(shown, { clipId: 'v1', side: 'out' })).toBe(
      'Selected on Video, V1: transition of 1 second at its end. Delete removes it.',
    );
  });

  it('covers the fades at its edges and no others, going by the clips that are switched on', () => {
    const fades = { fadeIn: 5, fadeOut: 7 };
    const p = apply(film(), set('s1', fades), set('s2', { ...fades, transIn: fade(18) }), set('s3', fades));
    const list = clipsOnTrack(p, 'a');
    expect(list.map((_, i) => asHeard(list, i)).map((c) => [c.fadeIn, c.fadeOut])).toEqual([
      [5, 0],
      [0, 7],
      [5, 7],
    ]);
    expect(list.map((_, i) => [crossedAt(list, i, 'in'), crossedAt(list, i, 'out')])).toEqual([
      [false, true],
      [true, false],
      [false, false],
    ]);
    const off = clipsOnTrack(apply(p, set('s1', { enabled: false })), 'a');
    expect(asHeard(off, 1)).toBe(off[1]);
  });
});
