/** The lines of the beats on a song, and what snaps to them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Beats,
  type Clip,
  type Project,
} from '@tandem/core';
import { beatLines, beatNear, drawBeats } from '../src/features/timeline/beatMarks';
import type { CanvasTheme } from '../src/features/timeline/canvasTheme';

/** One every half second from the second 0.4 on, and a bar from every fourth: on frame 12, 27, 42 … of the file. */
const BEATS: Beats = {
  at: Array.from({ length: 40 }, (_, k) => 400 + 500 * k),
  ones: Array.from({ length: 10 }, (_, k) => 4 * k),
};

/** The song lies from frame 100 on, and begins with its second 0. */
function project(beats: Beats | undefined = BEATS, more: Partial<Clip> = {}): Project {
  const file = { ...ASSET_DEFAULTS, id: 'song', name: 'song.mp3', kind: 'audio' as const, hasAudio: true };
  return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
    { op: 'addAsset', asset: { ...file, duration: 20.4, ...(beats ? { beats } : {}) } },
    { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1' } },
    {
      op: 'addClip',
      clip: makeClip('audio', 'a1', { id: 'music', assetId: 'song', start: 100, duration: 600, ...more }),
    },
  ]);
}
const frames = (p: Project, ppf: number): number[] | null =>
  beatLines(p, p.clips.music, ppf)?.at.map(({ frame }) => frame) ?? null;

describe('the lines of the beats', () => {
  it('are there for every beat, and where these would touch only for the bars', () => {
    const p = project();
    expect(frames(p, 1)?.slice(0, 5)).toEqual([112, 127, 142, 157, 172]);
    // Fifteen frames from one to the next: six pixels at 0.4 of a pixel a frame.
    expect(frames(p, 0.4)).toHaveLength(40);
    expect(frames(p, 0.39)?.slice(0, 3)).toEqual([112, 172, 232]);
    expect(frames(p, 0.1)).toHaveLength(10);
    expect(frames(p, 0.09)).toBeNull();
  });

  it('are not there at all where no bar is known and the beats would touch', () => {
    const p = project({ at: BEATS.at, ones: [] });
    expect(frames(p, 1)).toHaveLength(40);
    expect(frames(p, 0.3)).toBeNull();
  });

  it('go with the clip: with where it lies, what it shows of the song, and how fast', () => {
    expect(frames(project(BEATS, { start: 0 }), 1)?.[0]).toBe(12);
    expect(frames(project(BEATS, { sourceIn: 1 }), 1)?.slice(0, 2)).toEqual([112, 127]);
    expect(frames(project(BEATS, { speed: 2, duration: 300 }), 1)?.slice(0, 3)).toEqual([106, 114, 121]);
  });

  it('are there only for a song whose beats were found', () => {
    const p = project(null as unknown as undefined);
    expect(frames(p, 1)).toBeNull();
    expect(beatNear(p, [112], 1)).toBeNull();
  });
});

describe('painting them', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'Path2D',
      class {
        at: number[] = [];
        rect(x: number) {
          this.at.push(x);
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('makes those stronger with which a bar begins, and paints no more than what is seen', () => {
    const painted: Record<string, number[]> = {};
    const ctx = {
      fillStyle: '',
      fill(path: { at: number[] }) {
        painted[ctx.fillStyle] = path.at;
      },
    };
    const p = project();
    // The clip begins 40 pixels left of the canvas, which is 200 wide.
    const body = { x0: -40, visL: 0, visR: 200, top: 0, bodyH: 40, ppf: 2 };
    const theme = { beat: 'thin', beatOne: 'strong' } as CanvasTheme;
    drawBeats(ctx as unknown as CanvasRenderingContext2D, p, p.clips.music, body, theme);
    expect(painted).toEqual({ thin: [14, 44, 74, 134, 164, 194], strong: [104] });
  });
});

describe('snapping to a beat', () => {
  it('takes the edge to the nearest one within reach', () => {
    const p = project();
    expect(beatNear(p, [145], 1)).toEqual({ adjust: -3, line: 142 });
    expect(beatNear(p, [139], 1)).toEqual({ adjust: 3, line: 142 });
    // Eight pixels are two frames here.
    expect(beatNear(p, [139], 4)).toBeNull();
    expect(beatNear(p, [140], 4)).toEqual({ adjust: 2, line: 142 });
  });

  it('leaves room between two beats, however near they lie to each other', () => {
    // Eight pixels would be sixteen frames, more than there are from one beat to the next.
    const p = project();
    expect(beatNear(p, [134], 0.5)).toBeNull();
    expect(beatNear(p, [130], 0.5)).toEqual({ adjust: -3, line: 127 });
  });

  it('snaps to no beat that is not seen', () => {
    const p = project();
    expect(beatNear(p, [128], 0.2)).toBeNull();
    expect(beatNear(p, [174], 0.2)).toEqual({ adjust: -2, line: 172 });
  });

  it('does not go by a song that moves along', () => {
    expect(beatNear(project(), [140], 1, new Set(['music']))).toBeNull();
  });
});
