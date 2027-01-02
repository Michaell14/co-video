import { describe, expect, it } from 'vitest';
import { gifHeavy, gifRate, gifSize, gifTooLong, GIF_SIDES } from '../src/features/export/gif';
import { gives, presetsFor } from '../src/features/export/presets';

describe('the size of a GIF', () => {
  it('goes by the longer side, whichever that is', () => {
    expect(gifSize({ width: 1920, height: 1080 }, 480)).toEqual({ width: 480, height: 270 });
    expect(gifSize({ width: 1080, height: 1920 }, 480)).toEqual({ width: 270, height: 480 });
    expect(gifSize({ width: 1080, height: 1080 }, 640)).toEqual({ width: 640, height: 640 });
  });

  it('is never more than the project has', () => {
    for (const side of GIF_SIDES)
      expect(gifSize({ width: 320, height: 180 }, side)).toEqual({ width: 320, height: 180 });
    // However narrow it is, there is something to be seen of it.
    expect(gifSize({ width: 4000, height: 4 }, 320)).toEqual({ width: 320, height: 2 });
  });
});

describe('the time of a GIF', () => {
  it('has fifteen pictures in a second, or as many as the project', () => {
    expect(gifRate({ fpsNum: 30000, fpsDen: 1001 })).toEqual({ fpsNum: 15, fpsDen: 1 });
    expect(gifRate({ fpsNum: 12, fpsDen: 1 })).toEqual({ fpsNum: 12, fpsDen: 1 });
  });

  it('ends at thirty seconds, give or take a frame', () => {
    const fps = { fpsNum: 30000, fpsDen: 1001 };
    expect(gifTooLong(30, fps)).toBe(false);
    // The 900 frames that are called thirty seconds at this rate.
    expect(gifTooLong(900 * (1001 / 30000), fps)).toBe(false);
    expect(gifTooLong(901 * (1001 / 30000), fps)).toBe(true);
  });

  it('says when a file is too large to be sent, and not while that is not known', () => {
    expect(gifHeavy(null)).toBe(false);
    expect(gifHeavy(4e6)).toBe(false);
    expect(gifHeavy(30e6)).toBe(true);
  });
});

describe('the card of a GIF', () => {
  it('is there for every project, and lit by what makes the same file', () => {
    for (const native of ['sdr', 'pq'] as const) {
      const card = presetsFor({ width: 1920, height: 1080, native }).find((p) => p.id === 'gif')!;
      expect(gives(card, { container: 'gif', gifSide: 480, height: 1080, audioKbps: 96 })).toBe(true);
      expect(gives(card, { container: 'gif', gifSide: 640 })).toBe(false);
    }
  });
});
