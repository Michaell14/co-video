import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  type Project,
} from '@tandem/core';
import { barFaults } from '../src/features/timeline/laneBars';
import { drawLane } from '../src/features/timeline/laneCanvas';
import { TimelineMedia } from '../src/features/timeline/mediaCache';

/** Thirty frames a second: the picture of `take` over the frames 60 to 300, and its sound, from a file of 20 s. */
function project(ends: { videoEnds?: number; audioEnds?: number } = {}): Project {
  const clip = { assetId: 'file', start: 60, duration: 240, sourceIn: 2 };
  const base = { ...ASSET_DEFAULTS, id: 'file', name: 'take.mp4', kind: 'video' as const, duration: 20 };
  return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
    { op: 'addAsset', asset: { ...base, ...ends } },
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
    { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1' } },
    { op: 'addClip', clip: makeClip('video', 'v1', { ...clip, id: 'take' }) },
    { op: 'addClip', clip: makeClip('audio', 'a1', { ...clip, id: 'snd' }) },
  ]);
}

describe('the marks on a clip where its file has nothing', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('document', { createElement: () => ({ style: {}, remove() {} }) });
    // Every colour is known by the name it has in the style sheet.
    vi.stubGlobal('getComputedStyle', (el: { style: { color?: string } }) => ({
      get color() {
        return el.style?.color ?? '';
      },
      getPropertyValue: () => '1',
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  /** From where to where the marks are painted on `track`, in pixels. */
  const marked = (p: Project, media: TimelineMedia, track: string, ppf = 2, scrollX = 0): string[] => {
    const found: string[] = [];
    const ctx: Record<string | symbol, unknown> = {
      canvas: { appendChild() {} },
      fillRect(x: number, _y: number, w: number) {
        if (/lost|amber/.test(String(ctx.fillStyle))) found.push(`${x}-${x + w}`);
      },
    };
    const canvas = new Proxy(ctx, { get: (t, key) => t[key] ?? (() => {}) });
    const offline = new Set<string>();
    const faults = barFaults(p, offline, media, new Set(), ppf);
    const marks = { selected: new Set<string>(), peers: new Map(), faults, built: new Set<string>() };
    const view = { scrollX, ppf, width: 1000, height: 64, dpr: 1, offline, marks };
    drawLane(canvas as unknown as CanvasRenderingContext2D, p, clipsOnTrack(p, track), view, media);
    return found;
  };
  const media = () => new TimelineMedia(async () => null);

  it('lie over the damaged part of the picture, and move with the clip', () => {
    const p = project();
    const known = media();
    expect(marked(p, known, 'v1')).toEqual([]);
    known.pictures.files.lose('file', { from: 5, to: 6.5 });
    expect(marked(p, known, 'v1')).toEqual(['300-390']);
    expect(marked(p, known, 'v1', 2, 200)).toEqual(['100-190']);
    // The sound of it is all there.
    expect(marked(p, known, 'a1')).toEqual([]);
  });

  it('can be seen however far away the timeline is looked at from', () => {
    const known = media();
    known.pictures.files.lose('file', { from: 5, to: 5.3 });
    const wide = (mark: string): number =>
      mark
        .split('-')
        .map(Number)
        .reduce((from, to) => to - from);
    const [mark, ...rest] = marked(project(), known, 'v1', 0.05);
    expect(rest).toEqual([]);
    expect(wide(mark)).toBeGreaterThan(1);
    // And from where the clip is too narrow for an element: then all of it has a warning.
    const bar = marked(project(), known, 'v1', 0.01);
    expect(bar).toHaveLength(1);
    expect(wide(bar[0])).toBeGreaterThan(1);
  });

  it('lie over everything behind the place where a file was cut off, on the picture and on the sound', () => {
    const p = project({ videoEnds: 7, audioEnds: 7.5 });
    expect(marked(p, media(), 'v1')).toEqual(['420-600']);
    expect(marked(p, media(), 'a1')).toEqual(['450-600']);
  });
});
