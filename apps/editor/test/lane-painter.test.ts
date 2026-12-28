import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import {
  damage,
  LanePainter,
  merged,
  samePicture,
  type LanePicture,
} from '../src/features/timeline/lanePainter';
import { TimelineMedia } from '../src/features/timeline/mediaCache';
import { stage, stubPage } from './lane-stage';

const file = (id: string, kind: 'video' | 'audio') => ({
  op: 'addAsset' as const,
  asset: { ...ASSET_DEFAULTS, id, name: `${id}.mp4`, kind, duration: 60 },
});
const clip = (
  id: string,
  type: Clip['type'],
  track: string,
  start: number,
  init: Partial<Clip> = {},
): Edit => ({
  op: 'addClip',
  clip: makeClip(type, track, { id, start, duration: 50, ...init }),
});

/** Four shots of two files on V1 with a title behind them, and two sounds that touch on A1. */
const project: Project = applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
  file('one', 'video'),
  file('two', 'video'),
  file('song', 'audio'),
  { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
  { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1' } },
  clip('a', 'video', 'v1', 0, { assetId: 'one' }),
  clip('b', 'video', 'v1', 100, { assetId: 'two' }),
  clip('c', 'video', 'v1', 200, { assetId: 'one' }),
  clip('d', 'video', 'v1', 300, { assetId: 'two' }),
  clip('t', 'text', 'v1', 400),
  clip('s', 'audio', 'a1', 0, { assetId: 'song', fadeOut: 20 }),
  clip('u', 'audio', 'a1', 50, { assetId: 'song', sourceIn: 10 }),
]);

const picture = (p: Project, track = 'v1', init: Partial<LanePicture> = {}): LanePicture => ({
  project: p,
  clips: clipsOnTrack(p, track),
  width: 1000,
  height: 64,
  scrollX: 0,
  ppf: 1,
  offline: new Set(),
  ducking: null,
  levels: true,
  marks: { selected: new Set(), peers: new Map(), faults: new Map(), built: new Set() },
  ...init,
});
const was = picture(project);
const after = (...edits: Edit[]) => picture(applyEdits(project, edits));
/** The stretch of a clip that begins at `start`, fifty frames long: three pixels in front of it and four behind. */
const around = (start: number, length = 50) => [start - 3, start + length - 1 + 4];

describe('what differs between two pictures of a lane', () => {
  it('is nothing for the same clips in a project that is another one', () => {
    expect(damage(was, was)).toEqual([]);
    // Something on another track, a file nobody shows here, the volume of the whole project.
    const other = after(
      { op: 'updateClip', id: 's', patch: { volume: -5 } },
      { op: 'updateAsset', id: 'song', patch: { size: 7 } },
      { op: 'settings', patch: { masterVolume: -3 } },
    );
    expect(other.project).not.toBe(project);
    expect(damage(was, other)).toEqual([]);
  });

  it('is where a clip was and where it is', () => {
    const moved = after({ op: 'updateClip', id: 'b', patch: { start: 120 } });
    expect(damage(was, moved)).toEqual([around(100), around(120)]);
    expect(damage(was, after({ op: 'removeClip', id: 'b' }))).toEqual([around(100)]);
    expect(damage(after({ op: 'removeClip', id: 'b' }), was)).toEqual([around(100)]);
    expect(damage(was, after({ op: 'updateClip', id: 'c', patch: { label: '#f00' } }))).toEqual([
      around(200),
      around(200),
    ]);
  });

  it('is nothing for a title, which has no picture on the canvas', () => {
    expect(damage(was, after({ op: 'updateClip', id: 't', patch: { start: 420 } }))).toEqual([]);
  });

  it('is every clip of a file that has changed, or cannot be had any more', () => {
    const changed = after({ op: 'updateAsset', id: 'two', patch: { size: 7 } });
    expect(damage(was, changed)).toEqual([around(100), around(300)]);
    expect(damage(was, { ...was, offline: new Set(['one']) })).toEqual([around(0), around(200)]);
  });

  it('is all of it when it is looked at from elsewhere, or by other rules', () => {
    expect(damage(was, { ...was, scrollX: 1 })).toBeNull();
    expect(damage(was, { ...was, ppf: 2 })).toBeNull();
    expect(damage(was, { ...was, height: 40 })).toBeNull();
    expect(damage(was, { ...was, levels: false })).toBeNull();
    expect(damage(was, { ...was, ducking: { dips: [] } as unknown as LanePicture['ducking'] })).toBeNull();
    expect(damage(was, { ...was, pauses: new Map() })).toBeNull();
    expect(damage(was, after({ op: 'settings', patch: { fpsNum: 25 } }))).toBeNull();
    expect(damage(was, after({ op: 'settings', patch: { width: 1080, height: 1920 } }))).toBeNull();
  });

  it('is also the sound whose fade a crossfade beside it covers', () => {
    const sounds = picture(project, 'a1');
    const crossed = applyEdits(project, [
      { op: 'updateClip', id: 'u', patch: { transIn: { type: 'crossfade', duration: 10, params: {} } } },
    ]);
    expect(damage(sounds, picture(crossed, 'a1'))).toEqual([around(0), around(50), around(50)]);
    // One that has no fade there looks as it did.
    const plain = applyEdits(project, [{ op: 'updateClip', id: 's', patch: { fadeOut: 0 } }]);
    const both = applyEdits(crossed, [{ op: 'updateClip', id: 's', patch: { fadeOut: 0 } }]);
    const [from, to] = [picture(plain, 'a1'), picture(both, 'a1')];
    to.clips = to.clips.map((c) => (c.id === 's' ? from.clips[0] : c));
    expect(damage(from, to)).toEqual([around(50), around(50)]);
  });
});

describe('a lane', () => {
  it('is rendered again only for what differs in its own picture', () => {
    // The lane below was edited, and what is selected is another clip than before.
    const below = applyEdits(project, [{ op: 'updateClip', id: 's', patch: { volume: -3 } }]);
    const selected = { ...was.marks, selected: new Set(['b']) };
    expect(samePicture(was, picture(below, 'v1', { marks: selected }))).toBe(true);
    expect(samePicture(picture(project, 'a1'), picture(below, 'a1'))).toBe(false);
    expect(samePicture(was, { ...was, scrollX: 1 })).toBe(false);
  });
});

describe('what differs where the clips are bars', () => {
  // Looked at from ten times as far away, fifty frames are five pixels.
  const bars = picture(project, 'v1', { ppf: 0.1 });
  const marked = (marks: Partial<LanePicture['marks']>) => ({ ...bars, marks: { ...bars.marks, ...marks } });
  /** A bar drawn five pixels short of one, and what may change beside it. */
  const near = (start: number) => [start / 10 - 8, start / 10 + 4 + 8];

  it('is each bar that is marked otherwise', () => {
    expect(damage(bars, marked({ selected: new Set(['b']) }))).toEqual([near(100)]);
    expect(damage(bars, marked({ built: new Set(['c']) }))).toEqual([near(200)]);
    expect(damage(bars, marked({ faults: new Map([['d', 'warn' as const]]) }))).toEqual([near(300)]);
    const pink = marked({ peers: new Map([['a', { color: '#f0f' }]]) });
    expect(damage(bars, pink)).toEqual([near(0)]);
    // The same people with the same selections, told of once more.
    expect(damage(pink, marked({ peers: new Map([['a', { color: '#f0f' }]]) }))).toEqual([]);
  });

  it('is a title too, which is on the canvas while it is one', () => {
    const p = applyEdits(project, [{ op: 'updateClip', id: 't', patch: { start: 420 } }]);
    expect(damage(bars, picture(p, 'v1', { ppf: 0.1 }))).toEqual([near(400), near(420)]);
  });

  it('is nothing for marks of clips that have an element, which shows them', () => {
    expect(damage(was, { ...was, marks: { ...was.marks, selected: new Set(['b']) } })).toEqual([]);
  });
});

describe('the stretches that are painted', () => {
  it('are in the lane, in order, and one where they are near each other', () => {
    expect(merged(null, 500)).toEqual([[0, 500]]);
    expect(merged([], 500)).toEqual([]);
    expect(
      merged(
        [
          [300, 340],
          [-20, 30],
          [40, 60],
          [490, 520],
          [700, 800],
        ],
        500,
      ),
    ).toEqual([
      [0, 60],
      [300, 340],
      [490, 500],
    ]);
  });

  it('are one around all of them when there are many', () => {
    const many = Array.from({ length: 9 }, (_, i): [number, number] => [i * 50, i * 50 + 10]);
    expect(merged(many.slice(0, 8), 1000)).toHaveLength(8);
    expect(merged(many, 1000)).toEqual([[0, 410]]);
  });
});

describe('a lane that is painted', () => {
  beforeEach(() => stubPage());
  afterEach(() => vi.unstubAllGlobals());

  /** From where to where the canvas was cleared, which each painting of a stretch begins with. */
  const cleared = (on: ReturnType<typeof stage>): number[][] =>
    on.of('clearRect').map(({ args: [x, , w] }) => [x, x + w]);

  it('is painted whole once, and then where it changes', () => {
    const on = stage();
    const painter = new LanePainter(new TimelineMedia(async () => null));
    painter.paint(on.canvas, was);
    expect([on.canvas.width, on.canvas.height]).toEqual([1000, 64]);
    expect(cleared(on)).toEqual([[0, 1000]]);

    on.drawn.length = 0;
    painter.paint(on.canvas, { ...was });
    expect(on.drawn).toEqual([]);

    const moved = after({ op: 'updateClip', id: 'b', patch: { start: 160 } });
    painter.paint(on.canvas, moved);
    expect(cleared(on)).toEqual([[97, 213]]);
    // Of the clips that lie there, and no other.
    expect(on.of('roundRect').map((d) => d.args[0])).toEqual([160, 200]);

    // Another canvas has nothing on it yet, whatever its size.
    const next = stage();
    next.canvas.width = 1000;
    next.canvas.height = 64;
    painter.paint(next.canvas, moved);
    expect(cleared(next)).toEqual([[0, 1000]]);
  });

  it('is painted where files have arrived, and whole when nobody knows of which', () => {
    const on = stage();
    const painter = new LanePainter(new TimelineMedia(async () => null));
    painter.arrived(new Set(['one']));
    painter.paint(on.canvas, was);
    on.drawn.length = 0;
    painter.arrived(new Set(['two', 'song']));
    expect(cleared(on)).toEqual([around(100), around(300)]);
    on.drawn.length = 0;
    painter.arrived(new Set(['song']));
    expect(on.drawn).toEqual([]);
    painter.arrived(null);
    expect(cleared(on)).toEqual([[0, 1000]]);
  });

  it('is painted with a sliver that has an element as far as that reaches', () => {
    // Half a pixel of time, which is drawn two pixels wide: from 100 to 102.
    const thin = applyEdits(project, [
      clip('thin', 'video', 'v1', 1000, { assetId: 'one', duration: 5 }),
      clip('beside', 'video', 'v1', 1095, { assetId: 'two', duration: 40 }),
    ]);
    const marks = { ...was.marks, built: new Set(['thin']) };
    const on = stage();
    const painter = new LanePainter(new TimelineMedia(async () => null));
    painter.paint(on.canvas, picture(thin, 'v1', { ppf: 0.1, marks }));
    on.drawn.length = 0;
    painter.paint(
      on.canvas,
      picture(thin, 'v1', { ppf: 0.1, marks: { ...marks, selected: new Set(['beside']) } }),
    );
    // The bar beside it is painted anew from the middle of the sliver on.
    expect(cleared(on)).toEqual([[101, 121]]);
    expect(on.of('roundRect').map((d) => d.args[0])).toEqual([100]);
  });

  it('is painted on whole pixels of the screen', () => {
    vi.stubGlobal('window', { devicePixelRatio: 1.5 });
    const on = stage();
    const painter = new LanePainter(new TimelineMedia(async () => null));
    painter.paint(on.canvas, was);
    on.drawn.length = 0;
    painter.arrived(new Set(['two']));
    expect(on.canvas.width).toBe(1500);
    for (const [from, to] of cleared(on)) {
      expect(from * 1.5).toBeCloseTo(Math.round(from * 1.5), 6);
      expect(to * 1.5).toBeCloseTo(Math.round(to * 1.5), 6);
      expect(from).toBeLessThanOrEqual(from < 200 ? 97 : 297);
      expect(to).toBeGreaterThanOrEqual(to < 200 ? 153 : 353);
    }
  });
});
