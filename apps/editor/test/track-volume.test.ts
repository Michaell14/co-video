/** The volume points of a track: what the strip of the mixer writes, and the line on the lane. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Project,
  type Role,
  type Track,
  type TrackKey,
} from '@tandem/core';
import { cmd } from '../src/state/commands';
import { heldPoint, pointAt, pointBeside, volumeAt, volumeSetAt } from '../src/state/trackPoints';
import { useUI } from '../src/state/ui';
import { clipBody, levelCurve, levelY } from '../src/features/timeline/levelLine';
import { drawLane } from '../src/features/timeline/laneCanvas';
import { TimelineMedia } from '../src/features/timeline/mediaCache';
import {
  lineHeld,
  lineHit,
  lineLevel,
  lineLost,
  linePatch,
  linePath,
  lineTaken,
  type LineHold,
} from '../src/features/timeline/trackLine';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const FPS = 30;
const key = (frame: number, v: number, e: TrackKey['e'] = 'linear'): TrackKey => ({ t: frame / FPS, v, e });
const track = (volumeKeys: TrackKey[] | null, patch: Partial<Track> = {}): Track => ({
  ...makeTrack('audio', 0),
  id: 'a1',
  volumeKeys,
  ...patch,
});
/** The points of a track as they are read: `30: -6`. */
const read = (t: Pick<Partial<Track>, 'volumeKeys'>): string[] =>
  (t.volumeKeys ?? []).map((k) => `${Math.round(k.t * FPS * 100) / 100}: ${k.v}`);

/** The body of a clip in a lane of the usual height. */
const BODY = clipBody(64);
const PPF = 4;
const VIEW = { ppf: PPF, fps: FPS };

describe('the volume of a track at a frame', () => {
  it('is its fader without points, and on the line with them', () => {
    expect(volumeAt(track(null, { volume: -3 }), 50, FPS)).toBe(-3);
    const t = track([key(30, 0), key(60, -12)]);
    expect([0, 30, 45, 60, 90].map((f) => volumeAt(t, f, FPS))).toEqual([0, 0, -6, -12, -12]);
  });

  it('is set for all of a track without points, and at the frame alone with them', () => {
    expect(volumeSetAt(track(null), 40, -6, FPS)).toEqual({ volume: -6 });
    const t = track([key(30, 0), key(60, -12)]);
    expect(read(volumeSetAt(t, 40, -6, FPS))).toEqual(['30: 0', '40: -6', '60: -12']);
    expect(read(volumeSetAt(t, 60, -6, FPS))).toEqual(['30: 0', '60: -6']);
  });

  it('is changed at a point that lies between two frames, and leaves it where it is', () => {
    const t = track([{ t: 1.01, v: 0, e: 'hold' }, key(60, -12)]);
    expect(pointAt(t, 30, FPS)?.t).toBe(1.01);
    const { volumeKeys } = volumeSetAt(t, 30, -6, FPS);
    expect(volumeKeys).toEqual([{ t: 1.01, v: -6, e: 'hold' }, key(60, -12)]);
  });

  it('has a point before and after the playhead, which is never the one it is on', () => {
    const t = track([key(30, 0), key(60, -12), key(90, 0)]);
    expect([-1, 1].map((d) => pointBeside(t, 60, d as -1 | 1, FPS))).toEqual([30, 90]);
    expect([-1, 1].map((d) => pointBeside(t, 95, d as -1 | 1, FPS))).toEqual([90, null]);
    expect([-1, 1].map((d) => pointBeside(t, 10, d as -1 | 1, FPS))).toEqual([null, 30]);
    expect(pointBeside(track(null), 5, 1, FPS)).toBe(null);
  });
});

describe('the volume line on a lane', () => {
  it('stands at the height the same level has on a clip', () => {
    const clip = makeClip('audio', 'a1', { duration: 100, volume: -9 });
    expect(levelY(-9, BODY)).toBeCloseTo(levelCurve(clip, BODY)(50), 6);
  });

  it('is under the pointer within three pixels, and a point on it within five', () => {
    const t = track([key(30, -6), key(60, -6)]);
    const y = levelY(-6, BODY);
    expect(lineHit(t, 45, y + 2.9, BODY, VIEW)).toEqual({ key: null, frame: 45 });
    expect(lineHit(t, 45, y + 3.1, BODY, VIEW)).toBe(null);
    expect(lineHit(t, 30 + 4.9 / PPF, y, BODY, VIEW)).toEqual({ key: t.volumeKeys![0], frame: 30 });
    expect(lineHit(t, 30, y - 4.9, BODY, VIEW)?.key).toBe(t.volumeKeys![0]);
    expect(lineHit(t, 30, y - 5.1, BODY, VIEW)).toBe(null);
  });

  it('has the nearer of two points that are both in reach under the pointer, whichever comes first', () => {
    const t = track([key(30, -6), key(32, -6)]);
    const y = levelY(-6, BODY);
    expect([30.75, 31.25].map((f) => lineHit(t, f, y, BODY, VIEW)?.frame)).toEqual([30, 32]);
    expect([30.75, 31.25].map((f) => lineHit(t, f, y, BODY, VIEW)?.key)).toEqual(t.volumeKeys);
  });

  it('is not there before the beginning of the video, where a point can still be reached', () => {
    const t = track([key(0, -6), key(30, -6)]);
    const y = levelY(-6, BODY);
    expect(lineHit(track(null, { volume: -6 }), -0.5, y, BODY, VIEW)).toBe(null);
    expect(lineHit(t, -3, y, BODY, VIEW)).toBe(null);
    expect(lineHit(t, -0.5, y, BODY, VIEW)?.key).toBe(t.volumeKeys![0]);
  });

  it('is wider for a finger', () => {
    const t = track([key(30, -6)]);
    const y = levelY(-6, BODY);
    expect(lineHit(t, 30 + 12 / PPF, y, BODY, VIEW, true)?.key).toBe(t.volumeKeys![0]);
    expect(lineHit(t, 80, y + 7, BODY, VIEW, true)?.key).toBe(null);
  });

  it('is under the pointer before the first clip, past the last and where it is steep', () => {
    const t = track([key(30, 12), key(31, -48)]);
    expect(lineHit(t, 500, levelY(-48, BODY), BODY, VIEW)).toEqual({ key: null, frame: 500 });
    expect(lineHit(t, 30.5, levelY(0, BODY), BODY, VIEW)).not.toBe(null);
  });

  it('is not there on a lane too low for it, nor on a track of pictures', () => {
    const low = clipBody(17);
    expect(lineHit(track(null), 10, levelY(0, low), low, VIEW)).toBe(null);
    expect(lineHit(track(null, { kind: 'video' }), 10, levelY(0, BODY), BODY, VIEW)).toBe(null);
  });
});

describe('a drag of the volume line', () => {
  const t = track([key(30, -6), key(60, -12), key(90, 0)]);
  /** Take what is at `frame` of the line by so many pixels, in one step after another. */
  const drag = (on: Track, frame: number, steps: [number, number][], shift = false, adding = false) => {
    const hit = lineHit(on, frame, levelY(volumeAt(on, frame, FPS), BODY), BODY, VIEW)!;
    let hold: LineHold = lineHeld(on, hit, FPS, adding);
    for (const [dx, dy] of steps) hold = lineTaken(hold, dx, dy, BODY, PPF, shift);
    return { hold, made: linePatch(on, hold, FPS)! };
  };
  /** Pixels for a number of decibels: the body shows sixty of them, less two pixels at either end. */
  const down = (db: number) => (db * (BODY.height - 4)) / 60;

  it('sets the volume of a track without points', () => {
    const { made, hold } = drag(track(null, { volume: 0 }), 45, [[0, down(6)]]);
    expect(made).toEqual({ patch: { volume: -6 }, t: null });
    expect(lineLevel(hold)).toBe(-6);
  });

  it('takes a point up and down and in time, and never past the points beside it', () => {
    expect(read(drag(t, 60, [[5 * PPF, down(6)]]).made.patch)).toEqual(['30: -6', '65: -18', '90: 0']);
    expect(read(drag(t, 60, [[-500, 0]]).made.patch)).toEqual(['30: -6', '31: -12', '90: 0']);
    expect(read(drag(t, 60, [[500, 0]]).made.patch)).toEqual(['30: -6', '89: -12', '90: 0']);
    expect(read(drag(t, 30, [[-500, 0]]).made.patch)).toEqual(['0: -6', '60: -12', '90: 0']);
    expect(read(drag(t, 90, [[4000, 0]]).made.patch)).toEqual(['30: -6', '60: -12', '1090: 0']);
  });

  it('says where the point then is, which is where it stays selected', () => {
    expect(drag(t, 60, [[5 * PPF, 0]]).made.t).toBe(65 / FPS);
    expect(drag(t, 60, [[0, 20]]).made.t).toBe(2);
    expect(drag(t, 45, [[0, 20]]).made.t).toBe(null);
  });

  it('keeps the level of a point that goes sideways and the time of one that goes up, although no hand goes straight', () => {
    expect(read(drag(t, 60, [[40, 3]]).made.patch)[1]).toBe('70: -12');
    expect(read(drag(t, 60, [[-3, down(-6)]]).made.patch)[1]).toBe('60: -6');
    // Once it has gone that way it goes on doing so, back to where it began as well.
    expect(
      read(
        drag(t, 60, [
          [40, 20],
          [1, 1],
        ]).made.patch,
      )[1],
    ).not.toMatch(/: -12$/);
  });

  it('keeps the time of a point with Shift', () => {
    expect(read(drag(t, 60, [[80, down(6)]], true).made.patch)).toEqual(['30: -6', '60: -18', '90: 0']);
  });

  it('takes the points either side of where the line was taken hold of, the same way apart', () => {
    expect(read(drag(t, 45, [[0, down(6)]]).made.patch)).toEqual(['30: -12', '60: -18', '90: 0']);
    expect(read(drag(t, 10, [[0, down(6)]]).made.patch)).toEqual(['30: -12', '60: -12', '90: 0']);
    expect(read(drag(t, 200, [[0, down(6)]]).made.patch)).toEqual(['30: -6', '60: -12', '90: -6']);
    // The upper one is at the top first, and holds the other back.
    expect(read(drag(t, 45, [[0, -500]]).made.patch)).toEqual(['30: 12', '60: 6', '90: 0']);
    expect(read(drag(t, 45, [[0, 500]]).made.patch)).toEqual(['30: -42', '60: -48', '90: 0']);
  });

  it('makes a point with Ctrl or ⌘, on the line, and takes it along', () => {
    const { made, hold } = drag(t, 45, [], false, true);
    expect(hold.added).toBe(true);
    expect(read(made.patch)).toEqual(['30: -6', '45: -9', '60: -12', '90: 0']);
    expect(made.t).toBe(1.5);
    const taken = drag(t, 45, [[2 * PPF, down(6)]], false, true).made;
    expect(read(taken.patch)).toEqual(['30: -6', '47: -15', '60: -12', '90: 0']);
    // The first one of a track has the level of all of it.
    expect(read(drag(track(null, { volume: -4 }), 45, [], false, true).made.patch)).toEqual(['45: -4']);
  });

  it('goes by the point on the frame that was pressed, where a wide timeline puts it out of reach', () => {
    const wide = { ppf: 40, fps: FPS };
    const hit = lineHit(t, 60.4, levelY(volumeAt(t, 60.4, FPS), BODY), BODY, wide)!;
    expect(hit).toEqual({ key: null, frame: 60 });
    expect(lineHeld(t, hit, FPS, true)).toMatchObject({
      keys: [t.volumeKeys![1]],
      point: true,
      added: false,
    });
    // Without a point to be made it is the way from there to the next one that is held.
    expect(lineHeld(t, hit, FPS, false).keys).toEqual(t.volumeKeys!.slice(1));
  });

  it('is over when somebody else took the point away, locked the track or removed it', () => {
    const { hold } = drag(t, 60, [[0, 20]]);
    const p = (now: Track | null): Project => ({
      ...emptyProject(),
      tracks: (now ? { a1: now } : {}) as Project['tracks'],
    });
    expect(lineLost(p(t), hold)).toBe(null);
    expect(lineLost(p(track([key(30, -6), key(90, 0)])), hold)).toMatch(/changed this line/);
    expect(lineLost(p({ ...t, locked: true, name: 'Music' }), hold)).toBe('Music is locked now.');
    expect(lineLost(p(null), hold)).toMatch(/no longer there/);
    // The volume of a track that was given points meanwhile is not what is heard any more.
    const all = drag(track(null), 45, [[0, 20]]).hold;
    expect(lineLost(p(track([key(5, 0)])), all)).toMatch(/changed this line/);
  });
});

describe('the drawing of the line', () => {
  const view = { ...VIEW, scrollX: 0, width: 800 };
  const places = (d: string) => d.split(/[ML]/).filter(Boolean).length;

  it('goes from edge to edge and bends at the points', () => {
    expect(linePath(track(null), BODY, view)).toBe(
      `M0.0 ${levelY(0, BODY).toFixed(1)}L800.0 ${levelY(0, BODY).toFixed(1)}`,
    );
    const d = linePath(track([key(30, 0), key(60, -12)]), BODY, view);
    expect(places(d)).toBe(4);
    expect(d).toContain(`L120.0 ${levelY(0, BODY).toFixed(1)}L240.0 ${levelY(-12, BODY).toFixed(1)}`);
  });

  it('is measured where it is no straight way: along a curve, over a jump and past the edge of the lane', () => {
    expect(places(linePath(track([key(30, 0, 'easeInOut'), key(60, -12)]), BODY, view))).toBeGreaterThan(20);
    expect(places(linePath(track([key(30, 0, 'hold'), key(60, -12)]), BODY, view))).toBeGreaterThan(20);
    expect(places(linePath(track([key(30, 0), key(60, -60)]), BODY, view))).toBeGreaterThan(20);
  });

  it('has only what is in view', () => {
    const t = track([key(30, 0), key(60, -12), key(900, 0, 'easeIn'), key(2000, -6)]);
    expect(places(linePath(t, BODY, { ...view, scrollX: 400 }))).toBe(2);
  });

  it('takes the place of the lines of the clips', () => {
    vi.stubGlobal('document', { createElement: () => ({ style: {}, remove() {} }) });
    // A colour comes out as the name of what it was asked for.
    vi.stubGlobal('getComputedStyle', ({ style }: { style: { color: string } }) => ({
      get color() {
        return style.color;
      },
      getPropertyValue: () => '1',
    }));
    const drawn = (levels?: boolean): number => {
      let lines = 0;
      const ctx: Record<string | symbol, unknown> = {
        canvas: { appendChild() {} },
        stroke: () => (lines += Number(String(ctx.strokeStyle).includes('--tl-level'))),
      };
      const canvas = new Proxy(ctx, { get: (on, key) => on[key] ?? (() => {}) });
      const p = emptyProject();
      const clip = makeClip('audio', 'a1', { duration: 100 });
      drawLane(
        canvas as unknown as CanvasRenderingContext2D,
        p,
        [clip],
        { scrollX: 0, ppf: PPF, width: 400, height: 64, dpr: 1, offline: new Set(), levels },
        new TimelineMedia(async () => null),
      );
      return lines;
    };
    expect([drawn(), drawn(true), drawn(false)]).toEqual([2, 2, 0]);
    vi.unstubAllGlobals();
  });
});

describe('the commands of the points', () => {
  const store = () =>
    storeOf(
      applyEdits(emptyProject(), [
        { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
        { op: 'addTrack', track: track(null, { volume: -3 }) },
        {
          op: 'addAsset',
          asset: { ...ASSET_DEFAULTS, id: 'f', name: 's.wav', kind: 'audio', duration: 20, hasAudio: true },
        },
        { op: 'addClip', clip: makeClip('audio', 'a1', { id: 's', assetId: 'f', start: 0, duration: 600 }) },
      ]),
    );
  beforeEach(() => useUI.getState().set({ trackLines: {}, selection: [] }));
  afterEach(() => useUI.getState().set({ trackLines: {}, selection: [] }));
  const begin = (role: Role = 'owner') => {
    const s = store();
    return { s, player: open(s, 30, role), a1: () => s.get().tracks.a1 };
  };

  it('make a point with the level there is, show its line, and take it away again without a change to be heard', () => {
    const { s, player, a1 } = begin();
    cmd.toggleVolumePoint('a1');
    expect(read(a1())).toEqual(['30: -3']);
    expect(useUI.getState().trackLines).toEqual({ a1: true });
    player.frame = 60;
    cmd.toggleVolumePoint('a1');
    expect(read(a1())).toEqual(['30: -3', '60: -3']);
    cmd.toggleVolumePoint('a1');
    expect(read(a1())).toEqual(['30: -3']);
    player.frame = 30;
    cmd.toggleVolumePoint('a1');
    expect([a1().volumeKeys, a1().volume]).toEqual([null, -3]);
    s.undo();
    expect(read(a1())).toEqual(['30: -3']);
  });

  it('give the volume back that was there before the points when all are removed', () => {
    const { s, a1 } = begin();
    s.commit([{ op: 'updateTrack', id: 'a1', patch: { volumeKeys: [key(0, -20), key(50, -30)] } }]);
    useUI.getState().set({ selectedPoint: { trackId: 'a1', t: 0 } });
    cmd.clearVolumePoints('a1');
    expect([a1().volumeKeys, a1().volume]).toEqual([null, -3]);
    expect(useUI.getState().selectedPoint).toBe(null);
  });

  it('write nothing where somebody else took away the point or the whole track meanwhile', () => {
    const { s, player } = begin();
    const steps = () => s.undoManager.undoStack.length;
    const all = () => {
      const before = steps();
      cmd.removeVolumePoint('a1', 10 / FPS);
      cmd.clearVolumePoints('a1');
      return steps() - before;
    };
    expect(all()).toBe(0);
    s.commit([{ op: 'removeTrack', id: 'a1' }]);
    expect(all()).toBe(0);
    const before = [steps(), player.frame];
    cmd.toggleVolumePoint('a1');
    cmd.stepVolumePoint('a1', 1);
    expect([steps(), player.frame]).toEqual(before);
    expect(useUI.getState().trackLines).toEqual({});
  });

  it('take the playhead from point to point', () => {
    const { s, player } = begin();
    s.commit([{ op: 'updateTrack', id: 'a1', patch: { volumeKeys: [key(10, 0), key(50, -30)] } }]);
    cmd.stepVolumePoint('a1', 1);
    expect(player.frame).toBe(50);
    cmd.stepVolumePoint('a1', 1);
    expect(player.frame).toBe(50);
    cmd.stepVolumePoint('a1', -1);
    expect(player.frame).toBe(10);
  });

  it('delete the point that is selected and nothing else, also when it is gone by then', () => {
    const { s, a1 } = begin();
    s.commit([{ op: 'updateTrack', id: 'a1', patch: { volumeKeys: [key(10, 0), key(50, -30)] } }]);
    useUI.getState().set({ selection: ['s'] });
    useUI.getState().set({ selection: [], selectedPoint: { trackId: 'a1', t: 10 / FPS } });
    expect(heldPoint(s.get(), useUI.getState().selectedPoint)?.v).toBe(0);
    cmd.cut();
    expect(read(a1())).toHaveLength(2);
    cmd.delete();
    expect(read(a1())).toEqual(['50: -30']);
    expect(s.get().clips.s).toBeDefined();
    expect(useUI.getState().selectedPoint).toBe(null);
    useUI.getState().set({ selectedPoint: { trackId: 'a1', t: 10 / FPS } });
    cmd.delete();
    expect(read(a1())).toEqual(['50: -30']);
    expect(useUI.getState().selectedPoint).toBe(null);
  });

  it('let go of the point when something else is selected, and leave one on a locked track alone', () => {
    const { s, a1 } = begin();
    s.commit([{ op: 'updateTrack', id: 'a1', patch: { volumeKeys: [key(10, 0)], locked: true } }]);
    useUI.getState().set({ selectedPoint: { trackId: 'a1', t: 10 / FPS } });
    cmd.delete();
    expect(read(a1())).toEqual(['10: 0']);
    for (const other of [
      () => useUI.getState().select(['s']),
      () => useUI.getState().set({ selectedGap: 's' }),
    ]) {
      useUI.getState().set({ selectedPoint: { trackId: 'a1', t: 10 / FPS } });
      other();
      expect(useUI.getState().selectedPoint).toBe(null);
    }
  });

  it('do nothing for somebody who may only look, who can show the line all the same', () => {
    const { a1 } = begin('viewer');
    cmd.toggleVolumePoint('a1');
    expect(a1().volumeKeys).toBe(null);
    expect(useUI.getState().trackLines).toEqual({});
    cmd.showTrackLine('a1', true);
    expect(useUI.getState().trackLines).toEqual({ a1: true });
    cmd.showTrackLine('a1', false);
    expect(useUI.getState().trackLines).toEqual({});
  });
});
