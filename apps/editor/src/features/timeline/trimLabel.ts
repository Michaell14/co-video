/**
 * Lengths in words, as they are said beside the pointer and in a notice: by the count of the
 * timeline, so that a second is as many frames as its timecode has. And with them what is said while
 * clips are trimmed.
 */
import { fpsOf, hasSourceTime, isCompound, type Clip, type Fps, type ID, type Project } from '@tandem/core';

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

/** With a sign in front: `+12 frames`, `−1 s 3 frames`, and `0 frames` without one. */
export const signed = (frames: number, s: Fps): string =>
  `${frames > 0 ? '+' : frames < 0 ? '−' : ''}${spell(frames, s)}`;

/** What a drag or a key does to the clips it is about. */
export type Trimming =
  /** One edge, with all that follows (`ripple`) or without. `length` is that of the clip in the end. */
  | { how: 'trim' | 'ripple'; length: number }
  | { how: 'roll' | 'slide' }
  /** `backwards` when the clip runs that way, `compound` when it shows a sequence and no file. */
  | { how: 'slip'; backwards: boolean; compound: boolean };

/**
 * What is said beside the pointer while clips are trimmed: by how much, and what comes of it. A slip is
 * told by what is seen of the file, since the clip itself stays where it is. `limited` when more was
 * asked for than there is room or material for.
 */
export function trimText(what: Trimming, frames: number, s: Fps, limited: boolean): string {
  const text = ((): string => {
    switch (what.how) {
      case 'trim':
        return `${signed(frames, s)}, now ${spell(what.length, s)}`;
      case 'ripple':
        return `Ripple: ${signed(frames, s)}, now ${spell(what.length, s)}`;
      case 'roll':
        return `Cut: ${signed(frames, s)}`;
      case 'slide':
        return `Slide: ${signed(frames, s)}`;
      case 'slip': {
        if (!frames) return `Slip: ${spell(0, s)}`;
        const way = frames > 0 !== what.backwards ? 'later' : 'earlier';
        return `Slip: ${spell(frames, s)} ${way} in the ${what.compound ? 'compound clip' : 'file'}`;
      }
    }
  })();
  return limited ? `${text}, as far as it goes` : text;
}

/** The one of `ids` that a slip can be told by, if any of them can be slipped: a picture before a sound. */
export function slippedClip(p: Project, ids: readonly ID[]): Clip | null {
  const all = ids.map((id) => p.clips[id]).filter((c) => c && hasSourceTime(c.type) && !c.freeze);
  return all.find((c) => c.type === 'video') ?? all[0] ?? null;
}

/** Why none of `ids` can be slipped, or null when one can. */
export function whyNoSlip(p: Project, ids: readonly ID[]): string | null {
  if (slippedClip(p, ids)) return null;
  return ids.some((id) => p.clips[id]?.freeze)
    ? 'A frozen frame has nothing to slip.'
    : 'Only a clip with a file or a compound clip can be slipped.';
}

/** What slipping `clip` is to `trimText`. */
export const slipOf = (clip: Clip): Trimming => ({
  how: 'slip',
  backwards: clip.reverse,
  compound: isCompound(clip),
});
