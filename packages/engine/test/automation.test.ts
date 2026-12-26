/** Values that change over time, as the straight ways they are written in: see `automation.ts`. */
import { describe, expect, it } from 'vitest';
import { dbToGain, duckLine, type Easing } from '@tandem/core';
import { Ways, gainOf, keysOf } from '../src/audio/automation';

/** All the ends of the ways from `from` on, up to the last. */
function ends(ways: Ways, from: number): number[] {
  const out: number[] = [];
  for (let at = ways.after(from); at !== null; at = ways.after(at)) {
    out.push(at);
    if (out.length > 10_000) throw new Error('it never gets to the end');
  }
  return out;
}

describe('the ways of a gain that goes down and comes back', () => {
  const line = duckLine([{ from: 2, to: 3 }], { enabled: true, amount: -12, down: 0.3, up: 0.6 });
  const ways = gainOf(line);

  it('are twelve for the way down and twelve for the way up, and one for what is level', () => {
    const all = ends(ways, -Infinity);
    const steps = all.filter((t) => t > 1.7 + 1e-9 && t <= 2 + 1e-9);
    expect(steps).toHaveLength(12);
    expect(all.filter((t) => t > 2 + 1e-9 && t <= 3 + 1e-9)).toHaveLength(1);
    expect(all.filter((t) => t > 3 + 1e-9)).toHaveLength(12);
    expect(all.at(-1)).toBeCloseTo(3.6, 9);
  });

  it('are nowhere more than a tenth of a decibel beside the line, straight as they are', () => {
    for (let t = 0; t < 5; t += 0.0071)
      expect(Math.abs(20 * Math.log10(ways.at(t)) - line.at(t)), `at ${t}`).toBeLessThan(0.1);
    expect(ways.at(2.5)).toBe(dbToGain(-12));
    expect(ways.at(0)).toBe(1);
    expect(ways.at(9)).toBe(1);
  });

  it('are the same ways wherever one begins', () => {
    const all = ends(ways, -Infinity);
    for (const from of [0, 1.7, 1.75, 1.999, 2, 2.4, 3, 3.33, 3.6, 7])
      expect(ends(ways, from), `from ${from}`).toEqual(all.filter((t) => t > from));
    // Also from the end of any of them, which is where whoever writes them on goes on.
    for (const [i, end] of all.entries()) expect(ways.after(end)).toBe(all[i + 1] ?? null);
  });

  it('are more for a longer way down', () => {
    const deep = gainOf(duckLine([{ from: 2, to: 3 }], { enabled: true, amount: -40, down: 0.3, up: 0.6 }));
    expect(ends(deep, 1.5).filter((t) => t > 1.7 + 1e-9 && t <= 2 + 1e-9)).toHaveLength(40);
  });
});

describe('the ways of keyframes', () => {
  const key = (t: number, v: number, e: Easing = 'linear') => ({ t, v, e });
  const linear = (a: ReturnType<typeof key>, b: ReturnType<typeof key>) => (f: number) =>
    f <= a.t ? a.v : f >= b.t ? b.v : a.v + ((b.v - a.v) * (f - a.t)) / (b.t - a.t);

  it('are one from each to the next where it goes straight there', () => {
    const [a, b] = [key(0, -1), key(120, 1)];
    expect(ends(keysOf([a, b], 30, linear(a, b)), 0)).toEqual([120]);
  });

  it('follow an easing in steps', () => {
    const [a, b] = [key(0, -1, 'ease'), key(120, 1)];
    const curve = (f: number): number => -1 + 2 * (Math.max(0, Math.min(120, f)) / 120) ** 2;
    const ways = keysOf([a, b], 30, curve);
    expect(ends(ways, 0)).toHaveLength(24);
    for (let f = 0; f <= 120; f += 0.7) expect(Math.abs(ways.at(f) - curve(f))).toBeLessThan(0.002);
  });

  it('stand still up to the next one after a hold, and get there within the last moment', () => {
    const [a, b] = [key(0, -1, 'hold'), key(30, 1)];
    const ways = keysOf([a, b], 30, (f) => (f < 30 ? -1 : 1));
    expect(ways.at(29.8)).toBe(-1);
    expect(ways.at(30)).toBe(1);
    expect(ends(ways, 0)).toEqual([30 - 0.15, 30]);
  });
});
