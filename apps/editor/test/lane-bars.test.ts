import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  overlappingClips,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import { onContrast } from '../src/features/timeline/canvasTheme';
import { barFaults, type BarMarks } from '../src/features/timeline/laneBars';
import { LanePainter, type LanePicture } from '../src/features/timeline/lanePainter';
import { isBar } from '../src/features/timeline/layout';
import { TimelineMedia } from '../src/features/timeline/mediaCache';
import { stage, stubPage, type Drawn } from './lane-stage';

const BLUE = '#0000ff';
const GREEN = '#00ff00';

const file = (id: string, kind: 'video' | 'audio', init = {}): Edit => ({
  op: 'addAsset',
  asset: { ...ASSET_DEFAULTS, id, name: `${id}.mp4`, kind, duration: 60, ...init },
});
const track = (kind: 'video' | 'audio', id: string): Edit => ({
  op: 'addTrack',
  track: { ...makeTrack(kind, 0), id },
});
const put = (id: string, type: Clip['type'], on: string, start: number, init: Partial<Clip> = {}): Edit => ({
  op: 'addClip',
  clip: makeClip(type, on, { id, start, duration: 10, label: BLUE, assetId: 'file', ...init }),
});
const film = (...edits: Edit[]): Project =>
  applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
    file('file', 'video'),
    track('video', 'v1'),
    track('audio', 'a1'),
    ...edits,
  ]);

const NO_MARKS: BarMarks = { selected: new Set(), peers: new Map(), faults: new Map(), built: new Set() };

/** Paint the lane of a track with ten frames to so many pixels. */
function painted(p: Project, px: number, marks: Partial<BarMarks> = {}, init: Partial<LanePicture> = {}) {
  const on = stage();
  const media = new TimelineMedia(async () => null);
  const picture: LanePicture = {
    project: p,
    clips: clipsOnTrack(p, 'v1'),
    width: 1000,
    height: 64,
    scrollX: 0,
    ppf: px / 10,
    offline: new Set(),
    ducking: null,
    levels: true,
    marks: { ...NO_MARKS, ...marks },
    ...init,
  };
  const painter = new LanePainter(media);
  painter.paint(on.canvas, picture);
  return { on, painter, picture, media };
}

/** The shapes of a colour, from where to where and how high. */
const shapes = (drawn: Drawn[], color: RegExp, call = 'fillRect'): string[] =>
  drawn
    .filter((d) => d.call === call && color.test(call === 'fillRect' ? d.fill : d.stroke))
    .map(({ args: [x, y, w, h] }) => `${x}-${x + w} ${y}+${h}`);

const BODY = /barBase|--bg-3/;
const BLUE_STRIP = /rgba\(0, 0, 158, 1\)/;

beforeEach(() => stubPage());
afterEach(() => vi.unstubAllGlobals());

describe('a clip too narrow for an element', () => {
  it('is one that is drawn less than eight pixels wide', () => {
    expect(isBar({ duration: 10 }, 0.89)).toBe(true);
    expect(isBar({ duration: 10 }, 0.9)).toBe(false);
  });

  it('is drawn on the canvas with a strip, and as one shape with those it touches', () => {
    const p = film(...[0, 10, 20, 40].map((start) => put(`c${start}`, 'video', 'v1', start)));
    const { on } = painted(p, 2);
    expect(shapes(on.drawn, BODY)).toEqual(['0-6 0+64', '8-10 0+64']);
    expect(shapes(on.drawn, BLUE_STRIP)).toEqual(['0-6 0+17', '8-10 0+17']);
    // None is painted once more as a clip that has an element.
    expect(on.of('roundRect')).toEqual([]);
  });

  it('keeps the space behind it from three pixels on', () => {
    const p = film(put('a', 'video', 'v1', 0), put('b', 'video', 'v1', 10));
    expect(shapes(painted(p, 5).on.drawn, BODY)).toEqual(['0-4 0+64', '5-9 0+64']);
    // Narrower than that nearly nothing would be left of it.
    expect(shapes(painted(p, 2.6).on.drawn, BODY)).toEqual(['0-5 0+64']);
  });

  it('is a shape of its own where it looks different: another colour, or switched off', () => {
    const p = film(
      put('a', 'video', 'v1', 0),
      put('b', 'video', 'v1', 10, { enabled: false }),
      put('c', 'video', 'v1', 20),
      put('d', 'video', 'v1', 30, { label: GREEN }),
    );
    const { on } = painted(p, 2);
    expect(shapes(on.drawn, BODY)).toEqual(['0-2 0+64', '2-4 0+64', '4-6 0+64', '6-8 0+64']);
    const alphas = on.of('fillRect').filter((d) => BODY.test(d.fill));
    expect(alphas.map((d) => d.alpha)).toEqual([1, 0.35, 1, 1]);
  });

  it('has an edge and no strip when it is a title, as its element has', () => {
    const p = film(put('t', 'text', 'v1', 0, { assetId: null }));
    const { on } = painted(p, 6);
    expect(shapes(on.drawn, BODY)).toEqual(['0-5 0+64']);
    expect(shapes(on.drawn, BLUE_STRIP)).toEqual([]);
    expect(shapes(on.drawn, /0\.7/, 'strokeRect')).toEqual(['0.5-4.5 0.5+63']);
  });

  it('has no strip in a lane that is too low for one', () => {
    const { on } = painted(film(put('a', 'video', 'v1', 0)), 5, {}, { height: 30 });
    expect(shapes(on.drawn, BODY)).toEqual(['0-4 0+30']);
    expect(shapes(on.drawn, BLUE_STRIP)).toEqual([]);
  });

  it('is left to its element where it has one', () => {
    const p = film(put('a', 'video', 'v1', 0), put('t', 'text', 'v1', 20, { assetId: null }));
    const { on } = painted(p, 5, { built: new Set(['a', 't']) });
    expect(shapes(on.drawn, BODY)).toEqual([]);
    // Under the element of a video the canvas has its picture, whatever its width.
    expect(on.of('roundRect')).toHaveLength(1);
  });

  it('shows the middle of the picture that the pool has of its file, and no thumbnail', () => {
    const image = { naturalWidth: 160, naturalHeight: 90 };
    const p = film(put('a', 'video', 'v1', 0), put('b', 'video', 'v1', 20, { duration: 5 }));
    const { painter, picture, on, media } = painted(p, 5);
    vi.spyOn(media, 'poster').mockReturnValue(image as HTMLImageElement);
    const thumbs = vi.spyOn(media.film, 'get');
    on.drawn.length = 0;
    painter.arrived(null);
    // Four pixels of the lane's 47 are as much of the picture's 90, from its middle. The other is too narrow.
    const part = (4 * 90) / 47;
    expect(on.of('drawImage').map((d) => d.args)).toEqual([[(160 - part) / 2, 0, part, 90, 0, 17, 4, 47]]);
    expect(thumbs).not.toHaveBeenCalled();
    expect(picture.clips).toHaveLength(2);
  });

  it('keeps the waveform of a sound within itself', () => {
    // Where three pixels of the screen are two of the page, a bar begins and ends between those.
    vi.stubGlobal('window', { devicePixelRatio: 1.5 });
    const p = film(put('s', 'audio', 'a1', 0), put('u', 'audio', 'a1', 10));
    const { painter, on, media } = painted(p, 6.5, {}, { clips: clipsOnTrack(p, 'a1') });
    vi.spyOn(media.wave, 'get').mockReturnValue({
      peaks: new Float32Array(6000).fill(0.5),
      perSecond: 100,
      loaded: 6000,
      done: true,
    } as never);
    on.drawn.length = 0;
    painter.arrived(null);
    const bars = shapes(on.drawn, BODY).map((s) => s.split(' ')[0].split('-').map(Number));
    // The first two shapes of `rect` are the stretch that is painted.
    const columns = on
      .of('rect')
      .slice(1)
      .map((d) => [d.args[0], d.args[0] + d.args[2]]);
    expect(bars.flat().some((x) => x % 1)).toBe(true);
    expect(columns.length).toBeGreaterThan(8);
    for (const [from, to] of columns)
      expect(
        bars.some(([a, b]) => from >= a - 1e-9 && to <= b + 1e-9),
        `${from} to ${to}`,
      ).toBe(true);
  });

  it('has the waveforms of another colour over its own or under it, whatever stretch is painted', () => {
    // A pixel holds several of them here, so it is the one that is painted last that is seen.
    const sounds = Array.from({ length: 400 }, (_, i) =>
      put(`s${i}`, 'audio', 'a1', i * 10, { label: i % 40 && i !== 199 ? BLUE : GREEN }),
    );
    const p = film(...sounds);
    const { painter, picture, on, media } = painted(p, 0.25, {}, { clips: clipsOnTrack(p, 'a1') });
    const wave = { peaks: new Float32Array(6000).fill(0.5), perSecond: 100, loaded: 6000, done: true };
    vi.spyOn(media.wave, 'get').mockReturnValue(wave as never);
    const order = (): string[] => on.of('fill').map((d) => d.fill);
    on.drawn.length = 0;
    painter.arrived(null);
    const whole = order();
    expect(new Set(whole).size).toBe(2);
    // In the lane a green one comes first, and in this stretch a blue one.
    on.drawn.length = 0;
    painter.paint(on.canvas, { ...picture, marks: { ...picture.marks, selected: new Set(['s199']) } });
    expect(order()).toEqual(whole);
  });
});

describe('a contrast theme', () => {
  it('gives every narrow clip an edge, and says of the lanes that they are to be painted anew', () => {
    const p = film(
      ...[0, 10, 20, 40].map((start) => put(`c${start}`, 'video', 'v1', start)),
      put('wide', 'video', 'v1', 60, { duration: 30 }),
    );
    const EDGE = /--tl-bar-edge/;
    expect(shapes(painted(p, 2).on.drawn, EDGE, 'strokeRect')).toEqual([]);

    let switched = (): void => {};
    const theme = {
      addEventListener: (_: string, fn: () => void) => (switched = fn),
      removeEventListener() {},
    };
    vi.stubGlobal('matchMedia', () => theme);
    const again = vi.fn();
    const off = onContrast(again);
    stubPage(true);
    switched();
    expect(again).toHaveBeenCalledTimes(1);
    const { on } = painted(p, 2, { selected: new Set(['c0']) });
    // Those that touch are one shape, and one that is too narrow for two lines is one.
    expect(shapes(on.drawn, EDGE, 'strokeRect')).toEqual(['0.5-5.5 0.5+63', '12.5-16.5 0.5+63']);
    expect(shapes(on.drawn, EDGE)).toEqual(['8-10 0+64']);
    // The colour that marks can be as dark as the lane. The other one goes along with it.
    expect(shapes(on.drawn, /--tl-bar-selected-edge/)).toEqual(['0-2 0+64']);

    stubPage();
    switched();
    expect(shapes(painted(p, 2).on.drawn, EDGE, 'strokeRect')).toEqual([]);
    off();
  });
});

describe('what is marked on bars', () => {
  const p = film(...Array.from({ length: 40 }, (_, i) => put(`c${i}`, 'video', 'v1', i * 10)));

  it('is a ring around the selected ones that touch, and somebody else’s under it', () => {
    const selected = new Set(['c0', 'c1', 'c2', 'c10']);
    const peers = new Map([['c5', { color: '#ff00ff' }]]);
    const { on } = painted(p, 2, { selected, peers });
    // Six pixels wide: an outline and a wash. Two: filled.
    expect(shapes(on.drawn, /--tl-bar-selected/, 'strokeRect')).toEqual(['0.75-5.25 0.75+62.5']);
    expect(shapes(on.drawn, /--tl-bar-selected/)).toEqual(['0-6 0+64', '20-22 0+64']);
    expect(shapes(on.drawn, /#ff00ff/)).toEqual(['10-12 0+64']);
    // One that both have is ringed in the colour of whoever looks.
    const both = painted(p, 2, { selected: new Set(['c5']), peers }).on;
    const rings = both.of('fillRect').filter((d) => /--tl-bar-selected|#ff00ff/.test(d.fill));
    expect(rings.map((d) => d.fill)).toEqual(['#ff00ff', expect.stringContaining('--tl-bar-selected')]);
  });

  it('is what is wrong with one, at least two pixels wide', () => {
    const faults = new Map([
      ['c3', 'gone' as const],
      ['c20', 'warn' as const],
    ]);
    const { on } = painted(p, 0.5, { faults });
    expect(shapes(on.drawn, /offline/)).toEqual(['2-4 0+17']);
    expect(shapes(on.drawn, /--amber/)).toEqual(['10-12 0+17']);
    const low = painted(p, 0.5, { faults }, { height: 30 }).on;
    expect(shapes(low.drawn, /--amber/)).toEqual(['10-12 0+4']);
  });

  it('is the same however little of the lane is painted', () => {
    const selected = new Set(Array.from({ length: 10 }, (_, i) => `c${i}`));
    const { on, painter, picture } = painted(p, 2, { selected });
    on.drawn.length = 0;
    // The ring is as long as the ones it is around, although only its end is painted.
    painter.paint(on.canvas, {
      ...picture,
      marks: { ...picture.marks, selected: new Set([...selected, 'c10']) },
    });
    expect(shapes(on.drawn, /--tl-bar-selected/, 'strokeRect')).toEqual(['0.75-21.25 0.75+62.5']);
  });
});

describe('what is wrong with a bar', () => {
  it('is that its media is gone, or that it plays and is not as it should be', () => {
    const p = film(
      file('away', 'video'),
      file('broken', 'video'),
      file('dented', 'video'),
      file('short', 'video', { videoEnds: 0.1 }),
      put('fine', 'video', 'v1', 0),
      put('noFile', 'video', 'v1', 20, { assetId: 'nobody' }),
      put('offline', 'video', 'v1', 40, { assetId: 'away' }),
      put('undecodable', 'video', 'v1', 60, { assetId: 'broken' }),
      put('damaged', 'video', 'v1', 80, { assetId: 'dented' }),
      put('cut', 'video', 'v1', 100, { assetId: 'short' }),
      put('under', 'video', 'v1', 120),
      put('over', 'video', 'v1', 125),
      put('picture', 'video', 'v1', 140, { linkId: 'pair' }),
      put('sound', 'audio', 'a1', 143, { linkId: 'pair' }),
      file('faint', 'audio', { hasAudio: true, audioEnds: 0.1 }),
      put('silent', 'audio', 'a1', 180, { assetId: 'faint' }),
      put('title', 'text', 'v1', 160, { assetId: null }),
      put('wide', 'video', 'v1', 200, { assetId: 'nobody', duration: 500 }),
    );
    const media = new TimelineMedia(async () => null);
    media.pictures.files.lose('dented', { from: 0.05, to: 0.2 });
    vi.spyOn(media, 'fault').mockImplementation((id) =>
      id === 'broken' ? ({ picture: 'no', sound: null } as never) : null,
    );
    const faults = barFaults(p, new Set(['away']), media, overlappingClips(p), 0.2);
    expect(Object.fromEntries(faults)).toEqual({
      noFile: 'gone',
      offline: 'gone',
      undecodable: 'gone',
      damaged: 'warn',
      cut: 'warn',
      under: 'warn',
      over: 'warn',
      picture: 'warn',
      sound: 'warn',
      silent: 'warn',
    });
  });
});

describe('a step of a drag among two hundred bars', () => {
  it('paints the bar that moved and those beside it', () => {
    const many = Array.from({ length: 200 }, (_, i) => put(`c${i}`, 'video', 'v1', i * 20));
    const p = film(...many);
    const { on, painter, picture } = painted(p, 5, {}, { width: 2000 });
    const whole = on.drawn.length;
    on.drawn.length = 0;
    const moved = applyEdits(p, [{ op: 'updateClip', id: 'c50', patch: { start: 1003 } }]);
    painter.paint(on.canvas, { ...picture, project: moved, clips: clipsOnTrack(moved, 'v1') });
    expect(on.drawn.length).toBeLessThan(60);
    expect(whole).toBeGreaterThan(600);
  });
});
