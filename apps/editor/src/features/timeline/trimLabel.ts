/**
 * Lengths in words, as they are said beside the pointer and in a notice: by the count of the
 * timeline, so that a second is as many frames as its timecode has.
 */
import { fpsOf, type Fps } from '@tandem/core';

const inFrames = (n: number): string => `${n} frame${n === 1 ? '' : 's'}`;

/** `12 frames`, `1 frame`, `3 s`, `3 s 5 frames`, `1 min 4 s`. From a minute on the frames are left out. */
export function spell(frames: number, s: Fps): string {
  const rate = Math.round(fpsOf(s));
  const n = Math.abs(Math.round(frames));
  if (n < rate) return inFrames(n);
  const [seconds, rest] = [Math.floor(n / rate), n % rate];
  if (seconds < 60) return rest ? `${seconds} s ${inFrames(rest)}` : `${seconds} s`;
  const [minutes, left] = [Math.floor(seconds / 60), seconds % 60];
  return left ? `${minutes} min ${left} s` : `${minutes} min`;
}

/** The verb that goes with a length: “1 frame was”, “3 s 5 frames were”. */
export const wasOrWere = (length: string): string => (/^1 \w+$/.test(length) ? 'was' : 'were');
