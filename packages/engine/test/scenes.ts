/**
 * Made-up films for what looks at pictures: following something, and steadying. They are harder than a
 * patch on a wall. A camera shakes, turns and comes closer while its shutter is open, light changes,
 * things turn, pass behind others and have doubles, the sensor is noisy and read out line by line.
 * Where everything really is, is known for every frame.
 */

/** Numbers that look random and are the same each time. */
export function dice(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Noise with the spread of a bell curve, near enough: thrown once and gone through from different ends. */
const NOISE = ((): Float32Array => {
  const r = dice(4711);
  return Float32Array.from({ length: 65537 }, () => r() + r() + r() + r() - 2);
})();

const SIDE = 512;

/** A picture that goes on for ever in all directions. */
export type Pattern = (x: number, y: number) => number;

/**
 * A pattern of blotches of several sizes with `edges` hard-edged shapes on it, like walls, windows and
 * writing. `soft` is how strong the finest of it is: 0 is a face or a cloud, 1 is gravel.
 */
export function pattern(seed: number, { edges = 60, soft = 0.5, mean = 110, spread = 60 } = {}): Pattern {
  const r = dice(seed);
  const all = new Float32Array(SIDE * SIDE);
  for (const [cell, amp] of [
    [128, 1],
    [32, 0.7],
    [16, 0.5],
    [4, soft],
  ]) {
    const n = SIDE / cell;
    const grid = Float32Array.from({ length: n * n }, () => (r() - 0.5) * 2 * amp);
    for (let y = 0; y < SIDE; y++)
      for (let x = 0; x < SIDE; x++) {
        const [u, v] = [x / cell, y / cell];
        const [i, j] = [Math.floor(u), Math.floor(v)];
        const [a, b] = [u - i, v - j].map((t) => t * t * (3 - 2 * t));
        const g = (p: number, q: number): number => grid[(q % n) * n + (p % n)];
        all[y * SIDE + x] +=
          (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b;
      }
  }
  for (let e = 0; e < edges; e++) {
    const [x0, y0] = [r() * SIDE, r() * SIDE].map(Math.floor);
    const [w, h] = [4 + r() * r() * 90, 4 + r() * r() * 90].map(Math.floor);
    const by = (r() - 0.5) * 2.4;
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) all[(y % SIDE) * SIDE + (x % SIDE)] += by;
  }
  for (let i = 0; i < all.length; i++) all[i] = mean + spread * Math.tanh(all[i] * 0.7);
  return (x, y) => {
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [a, b] = [x - i, y - j];
    const x0 = i & (SIDE - 1);
    const y0 = (j & (SIDE - 1)) * SIDE;
    const x1 = (x0 + 1) & (SIDE - 1);
    const y1 = ((j + 1) & (SIDE - 1)) * SIDE;
    return (
      (all[y0 + x0] * (1 - a) + all[y0 + x1] * a) * (1 - b) + (all[y1 + x0] * (1 - a) + all[y1 + x1] * a) * b
    );
  };
}

/** Where a thing is: its middle in the world, how large it is, and how it is turned (radians). */
export interface Put {
  x: number;
  y: number;
  k?: number;
  turn?: number;
  /** Of a ball: how far it has turned away round its upright axis (radians). */
  spin?: number;
}

export interface Thing {
  looks: Pattern;
  /** Half its width and height at `k` 1. */
  a: number;
  b: number;
  kind?: 'box' | 'oval' | 'ball';
  at: (t: number) => Put;
}

export interface Film {
  W: number;
  H: number;
  world: Pattern;
  /** What the camera looks at, how it is turned and how close it is. `t` is in frames, and goes between them too. */
  camera?: (t: number) => { x: number; y: number; turn?: number; zoom?: number };
  /** The ones behind come first. */
  things?: Thing[];
  light?: (t: number) => { gain: number; lift?: number };
  /** How much of a frame the shutter is open. */
  shutter?: number;
  /** How much of a frame the lines from the first to the last are read out in. */
  rolling?: number;
  noise?: number;
}

const still = { x: 0, y: 0, turn: 0, zoom: 1 };

/** Where a point of the world is seen in the picture at the time `t`, and how large and how turned things look there. */
export function seenAt(f: Film, t: number, p: Put): Required<Omit<Put, 'spin'>> {
  const c = { ...still, ...f.camera?.(t) };
  const [cs, sn] = [Math.cos(c.turn), Math.sin(c.turn)];
  const [dx, dy] = [(p.x - c.x) * c.zoom, (p.y - c.y) * c.zoom];
  return {
    x: f.W / 2 + cs * dx - sn * dy,
    y: f.H / 2 + sn * dx + cs * dy,
    k: (p.k ?? 1) * c.zoom,
    turn: (p.turn ?? 0) + c.turn,
  };
}

/** The frame `t` of a film, in greys. */
export function shoot(f: Film, t: number, seed = 1): Uint8Array {
  const { W, H, world, things = [], shutter = 0, rolling = 0, noise = 4 } = f;
  const out = new Float32Array(W * H);
  const light = { gain: 1, lift: 0, ...f.light?.(t) };
  // The faster it goes, the more moments a blur is made of.
  const from = { ...still, ...f.camera?.(t) };
  const to = { ...still, ...f.camera?.(t + shutter) };
  const far = Math.max(
    Math.hypot(to.x - from.x, to.y - from.y) * from.zoom,
    Math.abs(to.turn - from.turn) * W * 0.5,
    ...things.map((th) => Math.hypot(th.at(t + shutter).x - th.at(t).x, th.at(t + shutter).y - th.at(t).y)),
  );
  const moments = shutter > 0 ? Math.min(12, 1 + Math.ceil(far / 1.5)) : 1;
  for (let m = 0; m < moments; m++) {
    const open = t + (moments > 1 ? (m / (moments - 1)) * shutter : 0);
    for (let y = 0; y < H; y++) {
      const now = open + (rolling ? (y / H - 0.5) * rolling : 0);
      if (y > 0 && !rolling) break;
      drawLines(out, f, now, rolling ? y : 0, rolling ? y + 1 : H, world, things);
    }
  }
  const grain = (seed * 7919 + Math.round(t * 64) * 10473) % NOISE.length;
  const px = new Uint8Array(W * H);
  for (let i = 0; i < px.length; i++) {
    const v = (out[i] / moments) * light.gain + light.lift + NOISE[(grain + i * 7) % NOISE.length] * noise;
    px[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return px;
}

function drawLines(
  out: Float32Array,
  f: Film,
  t: number,
  top: number,
  bottom: number,
  world: Pattern,
  things: Thing[],
): void {
  const { W, H } = f;
  const c = { ...still, ...f.camera?.(t) };
  const [cs, sn] = [Math.cos(c.turn) / c.zoom, Math.sin(c.turn) / c.zoom];
  const placed = things.map((th) => {
    const at = { k: 1, turn: 0, spin: 0, ...th.at(t) };
    return { th, at, cs: Math.cos(at.turn) / at.k, sn: Math.sin(at.turn) / at.k };
  });
  for (let y = top; y < bottom; y++)
    for (let x = 0; x < W; x++) {
      const [u, v] = [x + 0.5 - W / 2, y + 0.5 - H / 2];
      const wx = c.x + cs * u + sn * v;
      const wy = c.y - sn * u + cs * v;
      let value = NaN;
      for (let i = placed.length - 1; i >= 0; i--) {
        const { th, at, cs: tc, sn: ts } = placed[i];
        const [dx, dy] = [wx - at.x, wy - at.y];
        const px = tc * dx + ts * dy;
        const py = tc * dy - ts * dx;
        const [qx, qy] = [px / th.a, py / th.b];
        if (Math.abs(qx) > 1 || Math.abs(qy) > 1) continue;
        if (th.kind === 'oval' || th.kind === 'ball') {
          const out2 = qx * qx + qy * qy;
          if (out2 > 1) continue;
          if (th.kind === 'ball') {
            // Round, so that what is at its rim goes out of sight as it turns, and darker there.
            const across = Math.asin(Math.max(-1, Math.min(1, qx / Math.sqrt(1 - qy * qy + 1e-9))));
            value = th.looks((across + at.spin) * th.a + 300, py + 300) * (0.65 + 0.35 * Math.sqrt(1 - out2));
            break;
          }
        }
        value = th.looks(px + 300, py + 300);
        break;
      }
      out[y * W + x] += Number.isNaN(value) ? world(wx, wy) : value;
    }
}
