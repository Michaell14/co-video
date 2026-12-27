/**
 * The beats of a song, kept with its file.
 *
 * They are found once by listening (`findBeats` in packages/engine), and are in the project from then
 * on: everybody sees the same ones, nobody has to listen again, and what somebody has put right is
 * right for all. How fast a foot goes with a song is a matter of taste, so they can be made half and
 * twice as many here, and told where a bar begins, without listening again. What they do on the
 * timeline is in `beatPlan.ts`.
 */
import type { Beats } from './types';

/** More than there are in five hours of a quick song. */
const MOST_BEATS = 60_000;
/** Milliseconds: no two beats are closer than this. */
const CLOSEST = 100;
/** A step from one beat to the next that is so much longer than the one beside it is a pause. */
const PAUSE = 1.6;

/** What a project holds as beats, or null where that is none. */
export function readBeats(json: unknown): Beats | null {
  if (typeof json !== 'object' || json === null) return null;
  const { at, ones } = json as Partial<Record<keyof Beats, unknown>>;
  if (!Array.isArray(at) || !at.length || at.length > MOST_BEATS) return null;
  if (!at.every((ms, k) => Number.isSafeInteger(ms) && ms >= (k ? at[k - 1] + CLOSEST : 0))) return null;
  const first = Array.isArray(ones)
    ? ones.filter((k, i) => Number.isSafeInteger(k) && k >= 0 && k < at.length && (!i || k > ones[i - 1]))
    : [];
  return { at, ones: first };
}

// ───────────────────────────────────────────────────────── putting them right ──

/** The beats from one pause to the next: the index of the first and the one after the last. */
function stretches({ at }: Beats): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let k = 1; k < at.length; k++) {
    const step = at[k] - at[k - 1];
    const beside = Math.min(
      k > 1 && k - 1 > from ? at[k - 1] - at[k - 2] : Infinity,
      (at[k + 1] ?? Infinity) - at[k],
    );
    if (beside < Infinity && step > PAUSE * beside) {
      out.push([from, k]);
      from = k;
    }
  }
  if (at.length) out.push([from, at.length]);
  return out;
}

/** Twice as many beats, one more half way between every two. The bars stay as they are. */
export function doubleBeats(beats: Beats): Beats {
  const at: number[] = [];
  const now: number[] = [];
  for (const [from, to] of stretches(beats)) {
    for (let k = from; k < to; k++) {
      now[k] = at.length;
      at.push(beats.at[k]);
      const half = Math.round((beats.at[k] + beats.at[k + 1]) / 2);
      if (k + 1 < to && half - beats.at[k] >= CLOSEST && beats.at[k + 1] - half >= CLOSEST) at.push(half);
    }
  }
  return { at, ones: beats.ones.map((k) => now[k]) };
}

/**
 * Every second beat: those on which the bars begin, or where that is not known those with the first.
 * With `other` it is the ones between them.
 */
export function halfBeats(beats: Beats, other = false): Beats {
  const at: number[] = [];
  const now = new Map<number, number>();
  for (const [from, to] of stretches(beats)) {
    const ones = beats.ones.filter((k) => k >= from && k < to);
    const odd = ones.filter((k) => (k - from) % 2).length > ones.length / 2;
    for (let k = from + (odd !== other ? 1 : 0); k < to; k += 2) {
      now.set(k, at.length);
      at.push(beats.at[k]);
    }
  }
  return { at, ones: beats.ones.flatMap((k) => now.get(k) ?? []) };
}

/** How many beats most bars have; 4 where it is not known where they begin. */
export function beatsInBar({ ones }: Beats): number {
  const many = new Map<number, number>();
  for (let i = 1; i < ones.length; i++) {
    const n = ones[i] - ones[i - 1];
    many.set(n, (many.get(n) ?? 0) + 1);
  }
  return Array.from(many).reduce((best, one) => (one[1] > best[1] ? one : best), [4, 0])[0];
}

/** The beats with a bar that begins on the one nearest to `ms`, and one every `inBar` beats before and after it. */
export function barsFrom(beats: Beats, ms: number, inBar = beatsInBar(beats)): Beats {
  const near = nearest(beats.at, ms);
  if (near < 0) return beats;
  const ones: number[] = [];
  for (const [from, to] of stretches(beats)) {
    // After a pause the counting begins again, as the players do.
    const first = near >= from && near < to ? from + ((near - from) % inBar) : from;
    for (let k = first; k < to; k += inBar) ones.push(k);
  }
  return { at: beats.at, ones };
}

function nearest(at: readonly number[], ms: number): number {
  let best = -1;
  for (let k = 0; k < at.length; k++)
    if (best < 0 || Math.abs(at[k] - ms) < Math.abs(at[best] - ms)) best = k;
  return best;
}

/** Beats a minute, as most of them go, and whether nearly all of them go so. */
export function tempoOf({ at }: Beats): { bpm: number; steady: boolean } {
  const steps = at.slice(1).map((ms, k) => ms - at[k]);
  if (!steps.length) return { bpm: 0, steady: false };
  const usual = steps.slice().sort((a, b) => a - b)[steps.length >> 1];
  // From its first beat to its last it says it more finely than one step in whole milliseconds.
  const like = steps.filter((step) => Math.abs(step / usual - 1) < 0.05);
  const mean = like.reduce((sum, step) => sum + step, 0) / like.length;
  return { bpm: 60_000 / mean, steady: like.length > 0.9 * steps.length };
}

/** Which beats are counted when every `every`th is: from where the bars begin, where that is known. */
export function countedBeats(beats: Beats, every: number): boolean[] {
  const inBar = beatsInBar(beats);
  const ones = new Set(beats.ones);
  const bars = Math.max(1, Math.round(every / inBar));
  // Before the first bar that is known they are counted back from it.
  let since = beats.ones.length ? -beats.ones[0] : 0;
  let bar = -1;
  return beats.at.map((_, k) => {
    if (ones.has(k)) [since, bar] = [0, bar + 1];
    const place = since++;
    if (!ones.size || every <= inBar) return ((place % every) + every) % every === 0;
    return place === 0 && bar % bars === 0;
  });
}
