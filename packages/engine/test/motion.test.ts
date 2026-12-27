import { describe, expect, it } from 'vitest';
import { after, look, motionBetween, moved, NO_MOTION, undone, type Motion } from '../src/media/motion';
import { dice, pattern, seenAt, shoot, type Film } from './scenes';

const [W, H] = [320, 180];

/** How far it is off for places all over the picture at the worst, in pixels, for a camera without a shutter. */
const off = (m: Motion, film: Film, a: number, b: number): number =>
  Math.max(
    ...[-W / 2, 0, W / 2].flatMap((x) =>
      [-H / 2, 0, H / 2].map((y) => {
        const [p, q] = [seenAt(film, a, { x, y }), seenAt(film, b, { x, y })];
        const [u, v] = moved(m, p.x - W / 2, p.y - H / 2);
        return Math.hypot(u - (q.x - W / 2), v - (q.y - H / 2));
      }),
    ),
  );
const shaken = (seed: number, much = 1): NonNullable<Film['camera']> => {
  const r = dice(seed);
  const way = Array.from({ length: 30 }, () => ({
    x: (r() - 0.5) * 12 * much,
    y: (r() - 0.5) * 9 * much,
    turn: (r() - 0.5) * 0.03 * much,
    zoom: 1 + (r() - 0.5) * 0.02 * much,
  }));
  return (t) => way[t];
};
const run = (film: Film, frames = 12): { off: number; sure: boolean }[] => {
  const looks = Array.from({ length: frames }, (_, t) => look({ t, w: W, h: H, px: shoot(film, t) }));
  return looks.slice(1).map((b, i) => {
    const found = motionBetween(looks[i], b, NO_MOTION);
    return { off: off(found.motion, film, i, i + 1), sure: found.sure };
  });
};

describe('how a picture moves', () => {
  it('is told to a fraction of a pixel, with shift, turn and size at once', () => {
    const steps = run({ W, H, world: pattern(3), camera: shaken(9), noise: 4 });
    expect(steps.every((s) => s.sure)).toBe(true);
    expect(Math.max(...steps.map((s) => s.off))).toBeLessThan(0.25);
  });

  it('is told by the room and not by somebody who walks through it close by', () => {
    const film: Film = {
      W,
      H,
      world: pattern(3),
      camera: shaken(9),
      noise: 4,
      things: [{ looks: pattern(70, { edges: 90 }), a: 42, b: 120, at: (t) => ({ x: -90 + t * 15, y: 20 }) }],
    };
    const steps = run(film);
    expect(steps.every((s) => s.sure)).toBe(true);
    expect(Math.max(...steps.map((s) => s.off))).toBeLessThan(0.35);
  });

  it('says that it cannot tell: another scene, or nothing to see', () => {
    const room = pattern(3);
    const other = pattern(8);
    const film: Film = { W, H, world: room, noise: 3 };
    const [a, b] = [film, { ...film, world: other }].map((f, t) => look({ t, w: W, h: H, px: shoot(f, t) }));
    expect(motionBetween(a, b, NO_MOTION).sure).toBe(false);
    const wall = { ...film, world: () => 120 };
    const [c, d] = [0, 1].map((t) => look({ t, w: W, h: H, px: shoot(wall, t) }));
    expect(motionBetween(c, d, NO_MOTION).sure).toBe(false);
  });

  it('is put together and taken back', () => {
    const m: Motion = { x: 5, y: -3, turn: 0.3, size: 1.2 };
    const n: Motion = { x: -8, y: 2, turn: -0.1, size: 0.9 };
    const [x, y] = moved(n, ...moved(m, 40, 25));
    const [u, v] = moved(after(m, n), 40, 25);
    expect(Math.hypot(u - x, v - y)).toBeLessThan(1e-9);
    const [s, t] = moved(undone(m), ...moved(m, 40, 25));
    expect(Math.hypot(s - 40, t - 25)).toBeLessThan(1e-9);
  });
});
