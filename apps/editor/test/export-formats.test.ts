import { describe, expect, it } from 'vitest';
import { CONTAINER_LABELS, isSoundFile, type CodecSupport, type ExportContainer } from '@tandem/engine';
import {
  describeSound,
  formatOptions,
  nearestRate,
  SOUND_SAYS,
  soundRates,
  whyNoFormat,
} from '../src/features/export/formats';

const ALL: CodecSupport = { video: ['avc'], audio: ['aac', 'opus'] };
const NO_AAC: CodecSupport = { video: ['avc'], audio: ['opus', 'flac'] };
const NOTHING: CodecSupport = { video: [], audio: ['pcm-s16'] };

const kinds = Object.keys(CONTAINER_LABELS) as ExportContainer[];
const off = (can: CodecSupport | null) =>
  formatOptions(can)
    .filter((o) => o.off)
    .map((o) => o.value);

describe('the formats that are offered', () => {
  it('are all there, and those this browser cannot make say so', () => {
    for (const can of [null, ALL, NO_AAC, NOTHING])
      expect(formatOptions(can).map((o) => o.value)).toEqual(kinds);
    // While it has not answered nothing is taken from anybody.
    expect(off(null)).toEqual([]);
    expect(off(ALL)).toEqual([]);
    expect(off(NO_AAC)).toEqual(['m4a']);
    expect(whyNoFormat('m4a', NO_AAC)).toBe('This browser can’t make M4A. Chrome on Windows or a Mac can.');
    // A WAV needs no encoder at all.
    expect(off(NOTHING)).toEqual(['m4a', 'opus']);
  });

  it('stand under what is in them', () => {
    for (const { value, group } of formatOptions(ALL))
      expect(group, value).toBe(isSoundFile(value) ? 'Audio only' : 'Video');
    expect(kinds.filter(isSoundFile)).toEqual(['m4a', 'opus', 'wav']);
    for (const kind of kinds.filter(isSoundFile)) expect(SOUND_SAYS[kind]).toBeTruthy();
  });

  it('keep the bitrate as near as they can to the one that was chosen', () => {
    expect(nearestRate('m4a', 320)).toBe(192);
    expect(nearestRate('opus', 128)).toBe(128);
    expect(nearestRate('mp4', 320)).toBe(320);
    for (const kind of kinds)
      for (const from of kinds)
        for (const rate of soundRates(from)) expect(soundRates(kind)).toContain(nearestRate(kind, rate));
  });

  it('say what the sound is written as', () => {
    expect(describeSound('wav', 44100)).toBe('PCM 16-bit, 44.1 kHz stereo');
    expect(describeSound('m4a', 44100)).toBe('AAC, 44.1 kHz stereo');
    // Opus is always 48, whatever the project has.
    expect(describeSound('opus', 44100)).toBe('Opus, 48 kHz stereo');
  });
});
