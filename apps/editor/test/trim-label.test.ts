/** Lengths and what a drag does, in words. */
import { describe, expect, it } from 'vitest';
import { spell, wasOrWere } from '../src/features/timeline/trimLabel';

const AT = { fpsNum: 30, fpsDen: 1 };

describe('a length in words', () => {
  it('counts frames up to a second, then both, and from a minute on seconds alone', () => {
    const said = [0, 1, 12, 29, 30, 31, 95, 1799, 1800, 1935].map((frames) => spell(frames, AT));
    expect(said).toEqual([
      '0 frames',
      '1 frame',
      '12 frames',
      '29 frames',
      '1 s',
      '1 s 1 frame',
      '3 s 5 frames',
      '59 s 29 frames',
      '1 min',
      '1 min 4 s',
    ]);
    expect(spell(-31, AT)).toBe('1 s 1 frame');
  });

  it('counts a second as the timecode does', () => {
    expect(spell(30, { fpsNum: 30000, fpsDen: 1001 })).toBe('1 s');
    expect(spell(24, { fpsNum: 24000, fpsDen: 1001 })).toBe('1 s');
  });

  it('takes a verb that fits', () => {
    expect(['1 frame', '1 s', '1 min', '1 s 1 frame', '2 s', '11 frames'].map(wasOrWere)).toEqual([
      'was',
      'was',
      'was',
      'were',
      'were',
      'were',
    ]);
  });
});
