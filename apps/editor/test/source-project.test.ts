/** A file as a project of its own, which is what the source monitor plays, and marks in its frames. */
import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  clipsOnTrack,
  emptyProject,
  fpsOf,
  resolveFrame,
  sequenceEnd,
  tracksOf,
  type Asset,
} from '@tandem/core';
import {
  frameShownAt,
  marksOfRange,
  rangeOfFile,
  secondsOfFrame,
  sourceProject,
  sourceRate,
} from '../src/features/viewer/sourceProject';

const VIDEO: Asset = {
  ...ASSET_DEFAULTS,
  id: 'file',
  name: 'beach.mp4',
  kind: 'video',
  hasVideo: true,
  hasAudio: true,
  duration: 4,
  width: 1080,
  height: 1920,
  fps: 25,
};
const { settings } = emptyProject({ fpsNum: 30, fpsDen: 1, width: 1920, height: 1080 });
const clips = (asset: Asset) => {
  const p = sourceProject(asset, settings);
  const { video, audio } = tracksOf(p);
  return [...video, ...audio].flatMap((t) => clipsOnTrack(p, t.id));
};

describe('the rate a file is stepped through at', () => {
  it('is its own, and a rate that has a name is that one exactly', () => {
    expect(sourceRate(VIDEO, settings)).toEqual({ fpsNum: 25, fpsDen: 1 });
    expect(sourceRate({ ...VIDEO, fps: 29.97 }, settings)).toEqual({ fpsNum: 30000, fpsDen: 1001 });
    expect(sourceRate({ ...VIDEO, fps: 23.976 }, settings)).toEqual({ fpsNum: 24000, fpsDen: 1001 });
    expect(fpsOf(sourceRate({ ...VIDEO, fps: 27.5 }, settings))).toBe(27.5);
  });

  it('is that of the project for sound, and where the file says nothing of use', () => {
    const own = { fpsNum: 30, fpsDen: 1 };
    expect(sourceRate({ ...VIDEO, fps: 0 }, settings)).toEqual(own);
    expect(sourceRate({ ...VIDEO, fps: 1000 }, settings)).toEqual(own);
    expect(sourceRate({ ...VIDEO, kind: 'audio', hasVideo: false }, settings)).toEqual(own);
  });
});

describe('the project of one file', () => {
  it('has the size of the file and one frame for each of its frames', () => {
    const p = sourceProject(VIDEO, settings);
    expect(p.settings).toMatchObject({ width: 1080, height: 1920, fpsNum: 25, masterVolume: 0 });
    expect(p.settings.limiter).toBe(false);
    expect(sequenceEnd(p)).toBe(100);
    expect(clips(VIDEO).map((c) => [c.type, c.start, c.duration])).toEqual([
      ['video', 0, 100],
      ['audio', 0, 100],
    ]);
    // The whole picture at its own size: nothing is cut off, and there is no border.
    const [layer] = resolveFrame(p, 0).layers;
    expect(layer.kind === 'clip' && [layer.layer.v.scaleX, layer.layer.v.x]).toEqual([1, 0]);
  });

  it('is made once, and has the same clips after something else is known of the file', () => {
    expect(sourceProject(VIDEO, settings)).toBe(sourceProject(VIDEO, settings));
    const after = { ...VIDEO, uploaded: true };
    expect(sourceProject(after, settings)).not.toBe(sourceProject(VIDEO, settings));
    expect(clips(after).map((c) => c.id)).toEqual(clips(VIDEO).map((c) => c.id));
  });

  it('is one frame for a still, and has a size also for sound', () => {
    const still: Asset = { ...VIDEO, kind: 'image', duration: 0, hasAudio: false, fps: 0 };
    expect(sequenceEnd(sourceProject(still, settings))).toBe(1);
    const sound: Asset = { ...VIDEO, kind: 'audio', hasVideo: false, width: 0, height: 0, fps: 0 };
    const p = sourceProject(sound, settings);
    expect([p.settings.width, p.settings.height]).toEqual([1280, 720]);
    expect(sequenceEnd(p)).toBe(120);
  });

  it('gives a drawing a ground it can be seen on', () => {
    const drawing: Asset = { ...VIDEO, kind: 'image', name: 'logo.svg', mime: 'image/svg+xml' };
    expect(sourceProject(drawing, settings).settings.background).toBe('#777777');
    expect(sourceProject(VIDEO, settings).settings.background).toBe('#000000');
  });
});

describe('marks and places of a file', () => {
  const file = sourceProject(VIDEO, settings);

  it('are frames of the file, and come back from seconds as they were', () => {
    const odd = sourceProject({ ...VIDEO, fps: 29.97 }, settings);
    for (let frame = 0; frame < 100; frame++) {
      expect(frameShownAt(secondsOfFrame(frame, odd, VIDEO), odd)).toBe(frame);
      const marks = { ...marksOfRange({ in: frame, out: frame + 1 }, odd, VIDEO), at: null };
      expect(rangeOfFile(marks, odd)).toEqual({ in: frame, out: frame + 1 });
    }
  });

  it('can be of one end only', () => {
    expect(marksOfRange({ in: null, out: 50 }, file, VIDEO)).toEqual({ in: null, out: 2 });
    expect(rangeOfFile({ in: null, out: 2, at: null }, file)).toEqual({ in: null, out: 50 });
    expect(rangeOfFile({ in: 1, out: null, at: 3 }, file)).toEqual({ in: 25, out: null });
    expect(rangeOfFile(undefined, file)).toBeNull();
    expect(marksOfRange(null, file, VIDEO)).toEqual({ in: null, out: null });
  });

  it('mark nothing where the file is over', () => {
    expect(rangeOfFile({ in: 9, out: 12, at: null }, file)).toEqual({ in: null, out: 100 });
    expect(rangeOfFile({ in: 9, out: null, at: null }, file)).toBeNull();
    expect(rangeOfFile({ in: 3, out: 12, at: null }, file)).toEqual({ in: 75, out: 100 });
    // Its last frame is number 99: a mark right behind it is behind the file.
    expect(rangeOfFile({ in: 4, out: null, at: null }, file)).toBeNull();
    expect(rangeOfFile({ in: 2, out: 2, at: null }, file)).toEqual({ in: 50, out: null });
  });

  it('are at most as far as the file is long', () => {
    // A file that ends within a frame.
    const asset = { ...VIDEO, duration: 3.99 };
    const p = sourceProject(asset, settings);
    expect(marksOfRange({ in: 0, out: sequenceEnd(p) }, p, asset).out).toBeLessThanOrEqual(3.99);
  });

  it('are the frame that is on show at a moment, not the nearest one', () => {
    expect(frameShownAt(1.03, file)).toBe(25);
    expect(frameShownAt(1.039, file)).toBe(25);
    expect(frameShownAt(1.04, file)).toBe(26);
  });
});
