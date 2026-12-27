/** The kinds of file the export dialog offers, and what it says of those with the sound alone. */
import { CONTAINER_LABELS, isSoundFile, type CodecSupport, type ExportContainer } from '@tandem/engine';
import type { SelectOption } from '../../ui/core';

/** What a file needs to have its sound written as, where a browser may be without it. */
const NEEDS: Partial<Record<ExportContainer, { codec: 'aac' | 'opus'; why: string }>> = {
  m4a: { codec: 'aac', why: 'This browser can’t make M4A. Chrome on Windows or a Mac can.' },
  opus: { codec: 'opus', why: 'This browser can’t make Opus.' },
};

/** Why this browser makes no file of this kind, or null. `can` is what it writes, once that is known. */
export function whyNoFormat(container: ExportContainer, can: CodecSupport | null): string | null {
  const needs = NEEDS[container];
  return needs && can && !can.audio.includes(needs.codec) ? needs.why : null;
}

/** The list under "Format". */
export const formatOptions = (can: CodecSupport | null): SelectOption<ExportContainer>[] =>
  (Object.keys(CONTAINER_LABELS) as ExportContainer[]).map((value) => ({
    value,
    label: CONTAINER_LABELS[value],
    group: isSoundFile(value) ? 'Audio only' : 'Video',
    off: whyNoFormat(value, can),
  }));

/** The bitrates offered for the sound, in kbps. Of AAC no more than Windows makes, which is 192. */
export const soundRates = (container: ExportContainer): number[] =>
  isSoundFile(container) ? [96, 128, 192] : [96, 128, 192, 256, 320];

/** The one of them that comes nearest to `kbps`, for when another format is chosen. */
export const nearestRate = (container: ExportContainer, kbps: number): number =>
  Math.min(kbps, Math.max(...soundRates(container)));

/** What the sound is written as, for a file with the sound alone. Opus knows one sample rate. */
export const describeSound = (container: ExportContainer, sampleRate: number): string =>
  container === 'opus'
    ? 'Opus, 48 kHz stereo'
    : `${container === 'm4a' ? 'AAC' : 'PCM 16-bit'}, ${sampleRate / 1000} kHz stereo`;

/** What a file with the sound alone is good for. */
export const SOUND_SAYS: Partial<Record<ExportContainer, string>> = {
  m4a: 'The sound of the film as an M4A, small enough to send. It plays on phones, computers and websites.',
  opus: 'The sound of the film as an Opus file, small enough to send. Browsers and Android play it; many other programs don’t.',
  wav: 'The sound of the film as an uncompressed WAV. It plays everywhere and loses nothing, but it is large.',
};

/** Said beside the formats, because it is the one many look for. */
export const NO_MP3 = 'There is no MP3, because browsers can’t make one.';
