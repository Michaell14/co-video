/**
 * Values that change over time, as they are written to a parameter of the mixer: straight ways
 * between places that hang on what the value is and on nothing else. Whoever begins in the middle,
 * after a jump or with the next chunk of an export, goes along the same ways as whoever began at the
 * start, and the two sound the same.
 */
import {
  clipGainAt,
  dbToGain,
  gainBreakpoints,
  HOLD_GLIDE,
  type Clip,
  type Easing,
  type Line,
} from '@tandem/core';

/**
 * Whether one would hear that a gain goes straight from `a` to `b`: on the way there it is a quarter of a
 * decibel beside what it should be, or more. What is quieter than -60 dB is silence. A way that takes no
 * longer than `least` is as good as a jump and stays one.
 */
function isBent(gain: (place: number) => number, a: number, b: number, least: number): boolean {
  if (b - a <= least) return false;
  const [from, to] = [gain(a), gain(b)];
  return [0.25, 0.5, 0.75].some((k) => {
    const is = gain(a + (b - a) * k);
    return Math.abs(from + (to - from) * k - is) > 0.03 * is + 0.001;
  });
}

export class Ways {
  /**
   * `marks` are the places at which the value bends, in order; before the first and after the last it
   * is level. `steps` says into how many straight ways the stretch from the mark `i` to the one after
   * it is divided. One of those is halved for as long as `bent` says that it is not straight enough.
   */
  constructor(
    private readonly marks: readonly number[],
    private readonly value: (place: number) => number,
    private readonly steps: (i: number) => number,
    private readonly bent: (from: number, to: number) => boolean = () => false,
  ) {}

  /** The first mark after `place`: `marks.length` when there is none. */
  private next(place: number): number {
    let lo = 0;
    let hi = this.marks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.marks[mid] > place) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** The straight way that `place` lies on, for a place between the first mark and the last. */
  private way(i: number, place: number): [from: number, to: number] {
    const [a, b] = [this.marks[i - 1], this.marks[i]];
    const n = this.steps(i - 1);
    const at = (k: number): number => (k >= n ? b : a + ((b - a) * k) / n);
    let k = Math.min(n, Math.floor(((place - a) / (b - a)) * n) + 1);
    // Rounding must not name the place itself, or whoever goes on from there would never get on.
    if (at(k) <= place) k++;
    else if (k > 1 && at(k - 1) > place) k--;
    let [from, to] = [at(k - 1), at(k)];
    while (this.bent(from, to)) {
      const mid = (from + to) / 2;
      if (mid > place) to = mid;
      else from = mid;
    }
    return [from, to];
  }

  /** The end of the way that `place` lies on, or null where nothing changes any more. */
  after(place: number): number | null {
    const i = this.next(place);
    if (i === this.marks.length) return null;
    return i === 0 ? this.marks[0] : this.way(i, place)[1];
  }

  /** The value at `place`, on the straight way it lies on. */
  at(place: number): number {
    const { marks } = this;
    if (!marks.length) return this.value(place);
    const i = this.next(place);
    if (i === 0) return this.value(marks[0]);
    if (i === marks.length) return this.value(marks[marks.length - 1]);
    const [from, to] = this.way(i, place);
    const [a, b] = [this.value(from), this.value(to)];
    return a === b ? a : a + ((b - a) * (place - from)) / (to - from);
  }
}

/** A line of decibels as a gain, in seconds of the timeline: ways short enough that nobody hears that they are straight. */
export function gainOf(line: Line): Ways {
  const { marks } = line;
  const gain = (sec: number): number => dbToGain(line.at(sec));
  return new Ways(
    marks,
    gain,
    (i) => {
      const by = Math.abs(line.at(marks[i + 1]) - line.at(marks[i]));
      return by === 0 ? 1 : Math.max(12, Math.ceil(by));
    },
    (from, to) => isBent(gain, from, to, HOLD_GLIDE),
  );
}

/** Keyframes of a value that is not a gain, in frames of their clip; `value` is what they come to at a frame. */
export function keysOf(
  keys: readonly { t: number; v: number; e: Easing }[],
  fps: number,
  value: (frame: number) => number,
): Ways {
  const marks: number[] = [];
  const steps: number[] = [];
  keys.forEach((k, i) => {
    const before = keys[i - 1];
    if (before?.e === 'hold') {
      marks.push(Math.max(before.t, k.t - HOLD_GLIDE * fps));
      steps.push(1);
    }
    marks.push(k.t);
    const next = keys[i + 1];
    // Straight is what a way is. Every other easing is followed in as many as nobody can tell from it.
    steps.push(!next || k.e === 'linear' || k.e === 'hold' || next.v === k.v ? 1 : 24);
  });
  return new Ways(marks, value, (i) => steps[i]);
}

/**
 * The frames of a clip to which its volume is written in straight ways, its fades with it: so many that
 * nobody hears that they are straight, and the closer together the steeper the curve is there. A volume that is held stays where it is up to the last moment
 * before the next keyframe. In as many ways as the others it would be on its way there long before.
 */
export function levelFrames(clip: Clip, fps: number): number[] {
  const bends = gainBreakpoints(clip);
  const keys = clip.keyframes.volume ?? [];
  const frames: number[] = [];
  const gain = (frame: number): number => clipGainAt(clip, frame);
  /** The ways from `a` to `b`, in halves for as long as they bend. */
  const go = (a: number, b: number): void => {
    if (isBent(gain, a, b, HOLD_GLIDE * fps)) {
      go(a, (a + b) / 2);
      go((a + b) / 2, b);
    } else frames.push(b);
  };
  for (let i = 1; i < bends.length; i++) {
    const [a, b] = [bends[i - 1], bends[i]];
    const after = keys.findIndex((k) => k.t > a);
    const [key, next] = after > 0 ? [keys[after - 1], keys[after]] : [];
    const jumps = key?.e === 'hold' && next?.t === b;
    const to = jumps ? Math.max(a, b - HOLD_GLIDE * fps) : b;
    const curved = key !== undefined && key.e !== 'linear' && key.e !== 'hold';
    const steps = to - a > 1 ? Math.min(curved ? 24 : 12, Math.ceil(to - a)) : 1;
    const way = (k: number): number => a + ((to - a) * k) / steps;
    if (to > a) for (let k = 1; k <= steps; k++) go(way(k - 1), way(k));
    if (jumps) frames.push(b);
  }
  return frames;
}
