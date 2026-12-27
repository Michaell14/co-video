import { describe, expect, it } from 'vitest';
import type { Film as Watched, Wanted } from '../src/media/film';
import type { Grey } from '../src/media/motion';
import { doJob, type Followed } from '../src/media/watchJobs';
import { dice, pattern, seenAt, shoot, type Film, type Thing } from './scenes';

const W = 320;
const H = 180;
const FPS = 30;

/** A hand that holds the camera. */
function hand(seed: number, much = 2): NonNullable<Film['camera']> {
  const r = dice(seed);
  const waves = Array.from({ length: 12 }, () => ({ f: 0.1 + r() * 0.5, p: r() * 7, a: 0.3 + r() * 0.7 }));
  const sum = (t: number, k: number): number =>
    waves.slice(k * 4, k * 4 + 4).reduce((v, w) => v + w.a * Math.sin(w.p + t * w.f), 0) / 1.5;
  return (t) => ({ x: much * sum(t, 0), y: much * sum(t, 1), turn: 0.004 * sum(t, 2) });
}
const world = pattern(1);
const car = pattern(50, { edges: 120 });
const wall = pattern(60, { edges: 20, mean: 60, spread: 20 });
const film = (things: Thing[], more: Partial<Film> = {}): Film => ({
  W,
  H,
  world,
  things,
  camera: hand(5),
  shutter: 0.5,
  noise: 5,
  ...more,
});
const going = (at: Thing['at'], more: Partial<Thing> = {}): Thing => ({
  looks: car,
  a: 22,
  b: 15,
  at,
  ...more,
});

/** A film as something that is watched: `at` says which moment of it each frame shows. */
function watched(f: Film, frames: number, at = (n: number): number => n): Watched & { asked: Wanted[] } {
  const asked: Wanted[] = [];
  const shots = new Map<number, Uint8Array>();
  const shot = (n: number): Grey => {
    const moment = at(n);
    if (!shots.has(moment)) shots.set(moment, shoot(f, moment));
    return { t: n / FPS, w: W, h: H, px: shots.get(moment)! };
  };
  return {
    aspect: W / H,
    asked,
    async *greys(wanted) {
      asked.push(wanted);
      const [a, b] = [Math.round(wanted.from * FPS), Math.round(wanted.to * FPS)];
      const step = b < a ? -1 : 1;
      for (let n = a; step > 0 ? n <= Math.min(b, frames - 1) : n >= Math.max(0, b); n += step) yield shot(n);
    },
  };
}

interface Look {
  /** How far off it is at each frame at which it was sure, in shares of the shorter side of the thing. */
  off: Map<number, number>;
  /** The frames at which it was not. */
  unsure: number[];
  r: Followed;
}

async function follow(
  f: Film,
  frames: number,
  { from = 0, thing = f.things![0], at = (n: number): number => n } = {},
): Promise<Look> {
  const middle = (f.shutter ?? 0) / 2;
  const seen = (n: number) => seenAt(f, at(n) + middle, thing.at(at(n) + middle));
  const s = seen(from);
  const box = { x: s.x / W, y: s.y / H, w: (2 * thing.a * s.k) / W, h: (2 * thing.b * s.k) / H, turn: 0 };
  const job = { what: 'follow' as const, box, at: from / FPS, from: 0, to: (frames - 1) / FPS };
  const r = await doJob(job, watched(f, frames, at), () => {});
  const off = new Map<number, number>();
  const unsure: number[] = [];
  for (const step of r.steps) {
    const n = Math.round(step.t * FPS);
    const g = seen(n);
    if (step.sure)
      off.set(n, Math.hypot(step.x * W - g.x, step.y * H - g.y) / (2 * Math.min(thing.a, thing.b)));
    else unsure.push(n);
  }
  return { off, unsure, r };
}
const worst = (l: Look): number => Math.max(...l.off.values());

describe('following a thing through a film', () => {
  it('stays on it from a frame in the middle, to the end and back to the beginning, and in the order of time', async () => {
    const f = film([going((t) => ({ x: -90 + t * 3, y: 14 * Math.sin(t / 8) }))]);
    const l = await follow(f, 60, { from: 25 });
    expect(l.r.steps.map((s) => Math.round(s.t * FPS))).toEqual(Array.from({ length: 60 }, (_, n) => n));
    expect(l.unsure).toEqual([]);
    expect(worst(l)).toBeLessThan(0.05);
    expect(l.r.lost).toEqual({ before: null, after: null });
  });

  it('says how it turns and how much larger it gets', async () => {
    const f = film([going((t) => ({ x: -60 + t * 1.6, y: 0, turn: t * 0.03, k: Math.exp(t * 0.008) }))]);
    const l = await follow(f, 55);
    expect(worst(l)).toBeLessThan(0.07);
    const last = l.r.steps[l.r.steps.length - 1];
    expect(last.size).toBeCloseTo(Math.exp(54 * 0.008), 1);
    expect(Math.abs(last.turn - (54 * 0.03 * 180) / Math.PI)).toBeLessThan(5);
    expect(l.r.told).toEqual({ size: true, turn: true });
  });

  it('is not thrown off by a light that changes, nor by a blur', async () => {
    const f = film([going((t) => ({ x: 80 * Math.sin(t / 9), y: 20 * Math.sin(t / 6) }))], {
      light: (t) => ({ gain: 1 + 0.5 * Math.sin(t / 7), lift: 15 * Math.sin(t / 5) }),
      shutter: 0.7,
    });
    const l = await follow(f, 60);
    expect(l.unsure.length).toBeLessThan(3);
    expect(worst(l)).toBeLessThan(0.16);
  });

  it('is not sure while it is behind something, and finds it again when it comes out', async () => {
    const behind = film([
      going((t) => ({ x: -110 + t * 3, y: 0 })),
      { looks: wall, a: 40, b: 200, at: () => ({ x: 0, y: 0 }) },
    ]);
    const l = await follow(behind, 74);
    // It is all behind the wall from frame 31 to 42. From frame 16 to 57 a part of it is.
    for (let n = 32; n <= 42; n++) expect(l.unsure).toContain(n);
    for (const n of l.unsure) expect(n > 16 && n < 58).toBe(true);
    expect(worst(l)).toBeLessThan(0.3);
    expect(l.r.lost.after).toBeNull();
    expect(l.r.steps[73].sure).toBe(true);
  });

  it('looks for what it lost in plain sight once more from where it found it again', async () => {
    const looking = (looks: Thing['looks']): Film =>
      film([going((t) => ({ x: -80 + t * 3, y: 0 }), { looks })]);
    const [one, other] = [looking(car), looking(pattern(51, { edges: 120 }))].map((f) => watched(f, 56));
    // It turns into something else from one frame to the next, and back again little by little.
    const share = (n: number): number => (n < 20 ? 0 : Math.max(0, 0.75 - (n - 20) * 0.03));
    const mixed: Watched = {
      ...one,
      async *greys(wanted) {
        const others = other.greys(wanted)[Symbol.asyncIterator]();
        for await (const grey of one.greys(wanted)) {
          const { px } = (await others.next()).value as Grey;
          const k = share(Math.round(grey.t * FPS));
          yield { ...grey, px: Uint8Array.from(grey.px, (v, i) => v * (1 - k) + px[i] * k) };
        }
      },
    };
    const at = (n: number) => seenAt(looking(car), n + 0.25, { x: -80 + (n + 0.25) * 3, y: 0 });
    const box = { x: at(0).x / W, y: at(0).y / H, w: 44 / W, h: 30 / H };
    const r = await doJob({ what: 'follow', box, at: 0, from: 0, to: 55 / FPS }, mixed, () => {});
    expect(r.lost.after).toBeNull();
    for (const s of r.steps) {
      const { x, y } = at(Math.round(s.t * FPS));
      expect(s.sure, `at ${s.t * FPS}`).toBe(true);
      expect(Math.hypot(s.x * W - x, s.y * H - y)).toBeLessThan(3);
    }
  });

  it('ends where it was seen last when it does not come back, and does not go along with something else', async () => {
    const f = film([
      going((t) => ({ x: -90 + t * 3, y: 0 })),
      { looks: wall, a: 200, b: 200, at: () => ({ x: 140, y: 0 }) },
    ]);
    const l = await follow(f, 105);
    expect(l.r.lost.after?.why).toBe('gone');
    // The first of it is behind the wall at frame 3, the last at 17.
    const end = Math.round(l.r.lost.after!.at * FPS);
    expect(end).toBeGreaterThan(2);
    expect(end).toBeLessThan(20);
    expect(Math.round(l.r.steps[l.r.steps.length - 1].t * FPS)).toBe(end);
    expect(worst(l)).toBeLessThan(0.3);
  });

  it('says that it left the picture, and that another scene began', async () => {
    const out = await follow(film([going((t) => ({ x: 60 + t * 4, y: 0 }))]), 50);
    expect(out.r.lost.after?.why).toBe('left');
    expect(worst(out)).toBeLessThan(0.1);
    const still = hand(5);
    const cut = film([going((t) => ({ x: -40 + t, y: 0 }))], {
      camera: (t) => (t < 20 ? still(t) : { x: 3000, y: 900 }),
    });
    const l = await follow(cut, 40);
    expect(l.r.lost.after).toEqual({ at: 19 / FPS, why: 'cut' });
  });

  it('says so as well when the film ends before it has come back', async () => {
    const f = film([
      going((t) => ({ x: -90 + t * 3, y: 0 })),
      { looks: wall, a: 200, b: 200, at: () => ({ x: 140, y: 0 }) },
    ]);
    const l = await follow(f, 50);
    expect(l.r.lost.after?.why).toBe('gone');
    expect(l.r.steps[l.r.steps.length - 1]).toMatchObject({ t: l.r.lost.after!.at, sure: true });
    expect(worst(l)).toBeLessThan(0.3);
  });

  it('does not go over to another one that looks the same, not even where the two meet', async () => {
    const f = film([
      going((t) => ({ x: -72 + t * 2.4, y: 9 }), { a: 18, b: 13 }),
      going((t) => ({ x: 72 - t * 2.4, y: -9 }), { a: 18, b: 13 }),
    ]);
    const l = await follow(f, 62);
    expect(worst(l)).toBeLessThan(0.35);
    expect(l.off.get(61)!).toBeLessThan(0.1);
  });

  it('takes a frame that is there twice for what it is', async () => {
    const f = film([going((t) => ({ x: -90 + t * 4, y: 0 }))]);
    // As a film of 24 frames a second lies in a file of 30.
    const l = await follow(f, 50, { at: (n) => Math.floor((n * 4) / 5) });
    expect(l.unsure).toEqual([]);
    expect(worst(l)).toBeLessThan(0.06);
  });

  it('follows what creeps by so little that no frame differs from the one before it', async () => {
    const f: Film = {
      ...{ W, H, noise: 0, world: pattern(6, { mean: 110, spread: 4, edges: 0, soft: 0 }) },
      things: [going((t) => ({ x: -10 + t * 0.05, y: 0 }), { looks: pattern(5, { spread: 20, soft: 0.2 }) })],
    };
    const l = await follow(f, 100, { from: 50 });
    expect(l.r.steps).toHaveLength(100);
    // It goes five pixels in all.
    expect(worst(l) * 30).toBeLessThan(0.7);
  });

  it('says where it was in the frames that were left out, too', async () => {
    const f = film([going((t) => ({ x: -90 + t * 1.5, y: 0 }))], { camera: undefined });
    const { greys, ...all } = watched(f, 60);
    // A file of 60 frames a second: of two there is time to look at one.
    const half: Watched = {
      ...all,
      async *greys(wanted) {
        let leftOut: number[] = [];
        for await (const grey of greys(wanted)) {
          const n = Math.round(grey.t * FPS);
          if (n % 2 && n < 59) leftOut.push(grey.t);
          else {
            yield { ...grey, leftOut };
            leftOut = [];
          }
        }
      },
    };
    const [a, b] = [2 * 22, 2 * 15];
    const box = { x: 0.5 + (-90 + 30.25 * 1.5) / W, y: 0.5, w: a / W, h: b / H };
    const r = await doJob({ what: 'follow', box, at: 30 / FPS, from: 0, to: 59 / FPS }, half, () => {});
    expect(r.steps.map((s) => Math.round(s.t * FPS))).toEqual(Array.from({ length: 60 }, (_, n) => n));
    for (const s of r.steps)
      expect(Math.abs((s.x - 0.5) * W - (-90 + (s.t * FPS + 0.25) * 1.5))).toBeLessThan(1);
  });

  it('says that there is nothing to go by, before it goes anywhere', async () => {
    const flat = pattern(3, { edges: 0, soft: 0, spread: 0.5 });
    const f = film([going(() => ({ x: 0, y: 0 }), { looks: flat, a: 40, b: 30 })], { world: flat });
    const l = await follow(f, 10);
    expect(l.r.plain).toBe(true);
    expect(l.r.steps).toEqual([]);
    // A line that looks the same all along can be told from its sides and not along it.
    const line = film([], { world: (_x, y) => (Math.abs(y) < 6 ? 200 : 90) });
    const l2 = await follow(line, 10, { thing: going(() => ({ x: 0, y: 0 })) });
    expect(l2.r.plain).toBe(true);
  });
});
