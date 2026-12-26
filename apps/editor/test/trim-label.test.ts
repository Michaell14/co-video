/** Lengths and what a drag does, in words. */
import { describe, expect, it } from 'vitest';
import { applyEdits, type Edit } from '@tandem/core';
import {
  signed,
  slipOf,
  slippedClip,
  spell,
  trimText,
  wasOrWere,
  whyNoSlip,
} from '../src/features/timeline/trimLabel';
import { plain } from './compound-stage';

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

describe('what a drag does, in words', () => {
  it('has a sign, and none for nothing', () => {
    expect([12, -12, 0, 95, -30].map((frames) => signed(frames, AT))).toEqual([
      '+12 frames',
      '−12 frames',
      '0 frames',
      '+3 s 5 frames',
      '−1 s',
    ]);
  });

  it('says by how much an edge is trimmed and how long the clip is then', () => {
    expect(trimText({ how: 'trim', length: 95 }, 12, AT, false)).toBe('+12 frames, now 3 s 5 frames');
    expect(trimText({ how: 'ripple', length: 60 }, -5, AT, false)).toBe('Ripple: −5 frames, now 2 s');
    expect(trimText({ how: 'trim', length: 1 }, -59, AT, true)).toBe(
      '−1 s 29 frames, now 1 frame, as far as it goes',
    );
  });

  it('says where a cut and a clip between two cuts go', () => {
    expect(trimText({ how: 'roll' }, 12, AT, false)).toBe('Cut: +12 frames');
    expect(trimText({ how: 'slide' }, -31, AT, false)).toBe('Slide: −1 s 1 frame');
    expect(trimText({ how: 'slide' }, 0, AT, true)).toBe('Slide: 0 frames, as far as it goes');
  });

  it('tells a slip by what comes into view of the file', () => {
    const forwards = { how: 'slip', backwards: false, compound: false } as const;
    expect(trimText(forwards, 12, AT, false)).toBe('Slip: 12 frames later in the file');
    expect(trimText(forwards, -30, AT, true)).toBe('Slip: 1 s earlier in the file, as far as it goes');
    expect(trimText(forwards, 0, AT, false)).toBe('Slip: 0 frames');
    // Going on in a clip that runs backwards is going back in its file.
    expect(trimText({ ...forwards, backwards: true }, 12, AT, false)).toBe(
      'Slip: 12 frames earlier in the file',
    );
    expect(trimText({ ...forwards, compound: true }, 12, AT, false)).toBe(
      'Slip: 12 frames later in the compound clip',
    );
  });

  it('knows which clip a slip is told by, and why there is none', () => {
    const p = (...edits: Edit[]) => applyEdits(plain(), edits);
    expect(slippedClip(p(), ['s', 'b'])?.id).toBe('b');
    expect(slippedClip(p(), ['t', 's'])?.id).toBe('s');
    expect(slipOf(p().clips.b)).toEqual({ how: 'slip', backwards: false, compound: false });
    expect(whyNoSlip(p(), ['b', 't'])).toBeNull();
    expect(whyNoSlip(p(), ['t'])).toBe('Only a clip with a file or a compound clip can be slipped.');
    const frozen = p({ op: 'updateClip', id: 'b', patch: { freeze: true } });
    expect(whyNoSlip(frozen, ['b', 't'])).toBe('A frozen frame has nothing to slip.');
    // Beside one that can be slipped it only stays as it is.
    expect(slippedClip(frozen, ['b', 'c'])?.id).toBe('c');
  });
});
