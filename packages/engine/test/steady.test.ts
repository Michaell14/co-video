import { describe, expect, it } from 'vitest';
import { outOfSteady, STEADY_ZOOM, zoomFor, zoomOver } from '@tandem/core';
import { FilmLost, type Film as Watched } from '../src/media/film';
import type { Steadied, SteadyJob } from '../src/media/steady';
import { doJob } from '../src/media/watchJobs';
import { dice, pattern, seenAt, shoot, type Film } from './scenes';

const [W, H, FPS] = [256, 144, 30];
const ASPECT = W / H;
const world = pattern(3);

/** A hand that trembles by about `much` pixels, between once and six times a second. */
function hand(seed: number, much = 2.2): (t: number) => { x: number; y: number; turn: number; zoom: number } {
  const r = dice(seed);
  const waves = Array.from({ length: 32 }, () => ({ f: 6 ** r(), p: r() * 7, a: 0.4 + r() }));
  const sum = (t: number, k: number): number =>
    waves
      .slice(k * 8, k * 8 + 8)
      .reduce((v, w) => v + w.a * Math.sin(w.p + (2 * Math.PI * w.f * t) / FPS), 0) / 2;
  return (t) => ({
    ...{ x: much * sum(t, 0), y: much * sum(t, 1) },
    ...{ turn: 0.003 * much * sum(t, 2), zoom: 1 + 0.001 * much * sum(t, 3) },
  });
}
/** Along a room with a hand that trembles. */
const along = (t: number, seed = 5, much?: number): ReturnType<ReturnType<typeof hand>> => {
  const h = hand(seed, much)(t);
  return { ...h, x: h.x + t * 1.5 };
};
const film = (more: Partial<Film> = {}): Film => ({
  ...{ W, H, world, camera: (t: number) => along(t), shutter: 0.4, noise: 4 },
  ...more,
});

interface Reel {
  film: Film;
  frames: number;
  /** Which moment of the film a frame shows, and when it is shown. */
  shows?: (n: number) => number;
  at?: (n: number) => number;
  /** A frame that is something else, and from which on nothing can be read. */
  instead?: (n: number) => Uint8Array | null;
  broken?: number;
}

function watched({ film: f, frames, shows = (n) => n, at = (n) => n / FPS, instead, broken }: Reel): Watched {
  const kept = new Map<number, Uint8Array>();
  return {
    aspect: ASPECT,
    async *greys({ from, to }) {
      for (let n = 0; n < frames; n++) {
        if (n === broken) throw new FilmLost('unreadable');
        if ((n + 1 < frames && at(n + 1) <= from + 0.002) || at(n) > to + 0.002) continue;
        const t = shows(n);
        if (!kept.has(t)) kept.set(t, shoot(f, t));
        yield { t: at(n), w: W, h: H, px: instead?.(n) ?? kept.get(t)!.slice() };
      }
    },
  };
}
const run = (reel: Reel, job: Partial<SteadyJob> = {}): Promise<Steadied> =>
  doJob({ what: 'steady', from: 0, to: 60, ...job }, watched(reel), () => {});

/**
 * Where things of the room are seen, frame by frame, as the picture came and as it is drawn, and by how
 * much their way bends from frame to frame, in pixels: that is what is seen as shaking.
 */
function shaking({ film: f, shows = (n) => n }: Reel, r: Steadied, a: number, b: number) {
  const half = (f.shutter ?? 0) / 2;
  const way = (steady: boolean, x: number, y: number, n: number): [number, number] => {
    let g = seenAt(f, shows(n) + half, { x, y });
    // Read row by row, a thing is seen at the moment its own row is read.
    if (f.rolling)
      for (let k = 0; k < 4; k++) g = seenAt(f, shows(n) + half + f.rolling * (g.y / H - 0.5), { x, y });
    if (!steady) return [g.x, g.y];
    const step = r.path.frames.find((s) => Math.abs(s.t - n / FPS) < 1e-6)!;
    const [u, v] = outOfSteady({ ...step, zoom: 1 }, ASPECT, [g.x / W, g.y / H]);
    return [u * W, v * H];
  };
  const bends = (steady: boolean): number => {
    let sum = 0;
    let n = 0;
    for (let i = a + 1; i < b - 1; i++)
      for (const [x, y] of [
        [-90, -45],
        [90, -45],
        [0, 0],
        [-90, 45],
        [90, 45],
      ]) {
        const c = f.camera!(shows(i) + half);
        const [p, q, s] = [-1, 0, 1].map((k) => way(steady, c.x + x, c.y + y, i + k));
        sum += Math.hypot(p[0] - 2 * q[0] + s[0], p[1] - 2 * q[1] + s[1]) ** 2;
        n++;
      }
    return Math.sqrt(sum / n);
  };
  return { before: bends(false), after: bends(true), way };
}

describe('taking the shaking out', () => {
  it('leaves nothing of a hand that trembles, and leaves the pan as it is meant', async () => {
    const reel = { film: film(), frames: 80 };
    const r = await run(reel);
    const { before, after, way } = shaking(reel, r, 0, 80);
    expect(before).toBeGreaterThan(1.2);
    expect(after).toBeLessThan(0.1);
    expect(r).toMatchObject({ cuts: [], blind: 0, held: 0, damaged: null });
    // A thing at the side goes through the picture as fast as the camera goes along.
    const [x0, x1] = [20, 60].map((n) => way(true, 60, 0, n)[0]);
    expect((x0 - x1) / 40).toBeCloseTo(1.5, 1);
    expect(r.path).toMatchObject({ from: 0, to: 60 });
    expect(zoomOver(r.path.frames, ASPECT)).toBeLessThan(1.09);
  });

  it('goes by the room and not by somebody who walks through it close by', async () => {
    const reel = {
      film: film({
        things: [
          {
            looks: pattern(70, { edges: 90 }),
            a: 36,
            b: 90,
            kind: 'oval',
            at: (t) => ({ x: -110 + t * 4, y: 24 }),
          },
        ],
      }),
      frames: 60,
    };
    const { before, after } = shaking(reel, await run(reel), 0, 60);
    expect(after).toBeLessThan(before / 8);
  });

  it('does nothing to a picture that stands still, and nothing where there is nothing to see', async () => {
    const still = await run({ film: film({ camera: () => ({ x: 0, y: 0 }) }), frames: 40 });
    for (const f of still.path.frames) expect(Math.hypot(f.x, f.y) * W).toBeLessThan(0.1);
    expect(zoomOver(still.path.frames, ASPECT)).toBeLessThan(1.006);
    const dark = await run({ film: film({ light: () => ({ gain: 0, lift: 6 }) }), frames: 30 });
    expect(dark.blind).toBeGreaterThan(0.9);
    for (const f of dark.path.frames) expect(f).toMatchObject({ x: 0, y: 0, turn: 0, size: 1 });
  });

  it('keeps two scenes in one file apart, and goes over a flash', async () => {
    const reel = {
      film: film({ camera: (t) => (t < 30 ? along(t) : { ...along(t, 9), x: 4000 + along(t, 9).x }) }),
      frames: 60,
    };
    const r = await run(reel);
    expect(r.cuts).toEqual([1]);
    expect(shaking(reel, r, 0, 30).after).toBeLessThan(0.15);
    expect(shaking(reel, r, 30, 60).after).toBeLessThan(0.15);
    const flash = {
      film: film(),
      frames: 60,
      instead: (n: number) => (n === 25 ? new Uint8Array(W * H).fill(250) : null),
    };
    const over = await run(flash);
    expect(over.cuts).toEqual([]);
    expect(shaking(flash, over, 0, 60).after).toBeLessThan(0.4);
  });

  it('goes by the time and not by the count: with frames that are there twice, and with gaps', async () => {
    // 24 pictures a second in a file of 30.
    const twice = { film: film(), frames: 75, shows: (n: number) => Math.floor((n * 4) / 5) };
    const r = await run(twice);
    expect(r.cuts).toEqual([]);
    const { way } = shaking(twice, r, 0, 75);
    const bend = (n: number): number =>
      way(true, 60, 0, n - 1)[0] - 2 * way(true, 60, 0, n)[0] + way(true, 60, 0, n + 1)[0];
    for (let n = 10; n < 65; n++) expect(Math.abs(bend(n))).toBeLessThan(0.35);
    // A phone that leaves frames out: what is seen moves with the time.
    const kept = Array.from({ length: 90 }, (_, n) => n).filter((n) => n % 7 !== 3 && n % 11 !== 5);
    const gaps = {
      film: film(),
      frames: kept.length,
      shows: (n: number) => kept[n],
      at: (n: number) => kept[n] / FPS,
    };
    const g = await run(gaps);
    const seen = g.path.frames.map((f, i) => {
      const at = seenAt(gaps.film, kept[i] + 0.2, { x: 60, y: 0 });
      return outOfSteady({ ...f, zoom: 1 }, ASPECT, [at.x / W, at.y / H])[0] * W;
    });
    for (let i = 10; i < kept.length - 10; i++)
      expect(Math.abs((seen[i + 1] - seen[i]) / (kept[i + 1] - kept[i]) + 1.5)).toBeLessThan(0.35);
  });

  it('comes to the same wherever one begins to look', async () => {
    const reel = { film: film(), frames: 170 };
    const all = await run(reel);
    const part = await run(reel, { from: 2, to: 3 });
    expect(part.path.frames.map((f) => f.t)).toEqual(all.path.frames.slice(60, 91).map((f) => f.t));
    part.path.frames.forEach((f, i) => {
      const g = all.path.frames[60 + i];
      expect(Math.hypot(f.x - g.x, f.y - g.y) * W).toBeLessThan(0.1);
      expect(Math.abs(f.turn - g.turn) * W).toBeLessThan(0.1);
    });
  });

  it('finds out how the camera reads its rows, and sets its picture upright', async () => {
    const reel = {
      film: film({ rolling: 0.7, shutter: 0, camera: (t) => ({ ...along(t, 5, 3), turn: 0, zoom: 1 }) }),
      frames: 70,
    };
    const r = await run(reel);
    expect(r.path.rows * FPS).toBeGreaterThan(0.5);
    expect(r.path.rows * FPS).toBeLessThan(0.9);
    const without = await run(reel, { rows: 0 });
    expect(shaking(reel, r, 0, 70).after).toBeLessThan(shaking(reel, without, 0, 70).after * 0.4);
    expect((await run({ film: film({ shutter: 0 }), frames: 70 })).path.rows).toBe(0);
  });

  it('takes no more out than the zoom hides, says so, and leaves the trembling out all the same', async () => {
    const reel = { film: film({ camera: (t) => along(t, 5, 7) }), frames: 80 };
    const r = await run(reel);
    for (const f of r.path.frames) expect(zoomFor(f, ASPECT)).toBeLessThan(STEADY_ZOOM);
    expect(r.held).toBeGreaterThan(0.3);
    const { before, after } = shaking(reel, r, 0, 80);
    expect(after).toBeLessThan(before / 3);
  });

  it('keeps what it has when the file cannot be read any further', async () => {
    const r = await run({ film: film(), frames: 60, broken: 40 }, { to: 2 });
    expect(r.path.frames).toHaveLength(40);
    expect(r.damaged).toBeCloseTo(39 / FPS);
    await expect(run({ film: film(), frames: 60, broken: 40 }, { from: 1.5, to: 2 })).rejects.toBeInstanceOf(
      FilmLost,
    );
  });
});
