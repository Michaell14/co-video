/**
 * How the whole picture has moved from one frame to another: shifted, turned and grown. Following and
 * steadying both go by it (`tracker.ts`, `steady.ts`).
 *
 * Many small pieces of the first frame are looked for in the second, each by itself, and what most of
 * them agree on is what the camera did. Somebody who walks through the picture carries a part of the
 * pieces along, and those are outvoted. Nothing here knows of files or of the browser, and nothing is
 * left to chance: the same two pictures always give the same motion.
 */

/** A frame of a film in greys, small enough to be looked at quickly. */
export interface Grey {
  /** Seconds from the beginning of the file. */
  t: number;
  w: number;
  h: number;
  px: Uint8Array | Float32Array;
}

/** A picture and its smaller copies, each half the size of the one before. */
export interface Level {
  w: number;
  h: number;
  px: Float32Array;
}

const LEVELS = 5;

function halved({ w, h, px }: Level): Level {
  const W = w >> 1;
  const H = h >> 1;
  const out = new Float32Array(W * H);
  // One two one in both directions, taken at every second pixel: what is finer than the copy can hold
  // is gone from it and does not come back as something else.
  for (let y = 0; y < H; y++) {
    const at = 2 * y * w;
    const up = y > 0 ? -w : 0;
    const down = 2 * y + 1 < h ? w : 0;
    for (let x = 0; x < W; x++) {
      const i = at + 2 * x;
      const l = x > 0 ? -1 : 0;
      out[y * W + x] =
        (px[i + up + l] +
          2 * px[i + up] +
          px[i + up + 1] +
          2 * (px[i + l] + 2 * px[i] + px[i + 1]) +
          px[i + down + l] +
          2 * px[i + down] +
          px[i + down + 1]) /
        16;
    }
  }
  return { w: W, h: H, px: out };
}

export function levelsOf({ w, h, px }: Pick<Grey, 'w' | 'h' | 'px'>): Level[] {
  const out: Level[] = [{ w, h, px: Float32Array.from(px) }];
  while (out.length < LEVELS && Math.min(out[out.length - 1].w, out[out.length - 1].h) >= 16)
    out.push(halved(out[out.length - 1]));
  return out;
}

/**
 * Where a point of level 0 lies on the copy `level`. Pixel `x` of a copy stands over pixel `2x` of the
 * one before, because of the way they are halved.
 */
const down = (v: number, level: number): number => v / (1 << level);

/** A piece of a picture that can be found again: it has edges in more than one direction. */
interface Feature {
  x: number;
  y: number;
}

/** A frame made ready for being compared with others. */
export interface Looked {
  t: number;
  levels: Level[];
  features: Feature[];
  /** The smallest copy that is searched whole, without what is large and even in it: light goes by. */
  coarse: Level;
}

/** The size of the pieces: this many pixels to every side of the middle. */
const HALF = 4;
/** One piece is chosen in each field of a grid of this many. */
const ACROSS = 16;

/** The copy that pieces are chosen on. */
const CHOSEN_ON = 1;

function featuresOf(level: Level): Feature[] {
  const { w, h, px } = level;
  const DOWN = Math.max(6, Math.round((ACROSS * h) / w));
  const across = w >= h ? ACROSS : Math.max(6, Math.round((ACROSS * w) / h));
  const down2 = w >= h ? DOWN : ACROSS;
  const xx = new Float32Array(w * h);
  const xy = new Float32Array(w * h);
  const yy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = px[i + 1] - px[i - 1];
      const gy = px[i + w] - px[i - w];
      xx[i] = gx * gx;
      xy[i] = gx * gy;
      yy[i] = gy * gy;
    }
  const out: Feature[] = [];
  const edge = HALF + 2;
  const step = 2;
  for (let j = 0; j < down2; j++)
    for (let i = 0; i < across; i++) {
      const x0 = Math.max(edge, Math.floor((i * w) / across));
      const x1 = Math.min(w - edge, Math.floor(((i + 1) * w) / across));
      const y0 = Math.max(edge, Math.floor((j * h) / down2));
      const y1 = Math.min(h - edge, Math.floor(((j + 1) * h) / down2));
      let best = 60;
      let at: Feature | null = null;
      for (let y = y0; y < y1; y += step)
        for (let x = x0; x < x1; x += step) {
          let a = 0;
          let b = 0;
          let c = 0;
          for (let v = -2; v <= 2; v++)
            for (let u = -2; u <= 2; u++) {
              const o = (y + v) * w + x + u;
              a += xx[o];
              b += xy[o];
              c += yy[o];
            }
          const least = (a + c - Math.sqrt((a - c) * (a - c) + 4 * b * b)) / 2;
          if (least > best) {
            best = least;
            at = { x, y };
          }
        }
      if (at) out.push({ x: at.x * (1 << CHOSEN_ON), y: at.y * (1 << CHOSEN_ON) });
    }
  return out;
}

/** The picture less what is large and even in it. */
function detail(level: Level): Level {
  const { w, h, px } = level;
  const R = 3;
  const soft = new Float32Array(w * h);
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let u = -R; u <= R; u++) sum += px[y * w + Math.min(w - 1, Math.max(0, x + u))];
      tmp[y * w + x] = sum / (2 * R + 1);
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let v = -R; v <= R; v++) sum += tmp[Math.min(h - 1, Math.max(0, y + v)) * w + x];
      soft[y * w + x] = px[y * w + x] - sum / (2 * R + 1);
    }
  return { w, h, px: soft };
}

export function look(frame: Grey): Looked {
  const levels = levelsOf(frame);
  let small = levels.length - 1;
  while (small > 0 && Math.max(levels[small].w, levels[small].h) < 56) small--;
  return {
    t: frame.t,
    levels,
    features: featuresOf(levels[Math.min(CHOSEN_ON, levels.length - 1)]),
    coarse: detail(levels[small]),
  };
}

/**
 * What the picture did: a point `p` of the first frame, counted in pixels from its middle, is at
 * `size · turned(p) + (x, y)` in the second.
 */
export interface Motion {
  x: number;
  y: number;
  /** Radians, clockwise as it is seen. */
  turn: number;
  size: number;
}

export const NO_MOTION: Motion = { x: 0, y: 0, turn: 0, size: 1 };

/** First `a`, then `b`. */
export function after(a: Motion, b: Motion): Motion {
  const [c, s] = [Math.cos(b.turn) * b.size, Math.sin(b.turn) * b.size];
  return {
    x: c * a.x - s * a.y + b.x,
    y: s * a.x + c * a.y + b.y,
    turn: a.turn + b.turn,
    size: a.size * b.size,
  };
}

/** The way back. */
export function undone(m: Motion): Motion {
  const [c, s] = [Math.cos(m.turn) / m.size, Math.sin(m.turn) / m.size];
  return { x: -(c * m.x + s * m.y), y: s * m.x - c * m.y, turn: -m.turn, size: 1 / m.size };
}

export const moved = (m: Motion, x: number, y: number): [number, number] => {
  const [c, s] = [Math.cos(m.turn) * m.size, Math.sin(m.turn) * m.size];
  return [c * x - s * y + m.x, s * x + c * y + m.y];
};

export interface Found {
  motion: Motion;
  /** How much of what was found agrees on it, 0 to 1, with more weight on what lies towards the edges. */
  share: number;
  /** Whether it is to be gone by. Not so in the dark, over a plain wall, in a blur, and across a cut. */
  sure: boolean;
  /** Where the pieces were in the first frame and in the second, that agree: from the middle, in pixels. */
  agree: Float32Array;
}

/** The shift of the whole that fits best on the small copies, in pixels of level 0. */
function shiftOf(a: Level, b: Level, scale: number, guess: Motion): { x: number; y: number; left: number } {
  const { w, h } = a;
  const [gx, gy] = [Math.round(guess.x / scale), Math.round(guess.y / scale)];
  const [rx, ry] = [Math.ceil(w * 0.27), Math.ceil(h * 0.3)];
  // What differs by more than this differs whether by much or by little: another thing is there.
  let level = 0;
  for (let i = 0; i < a.px.length; i++) level += Math.abs(a.px[i]);
  const most = Math.max(2, (2 * level) / a.px.length);
  let best = Infinity;
  let at = [0, 0];
  const cost = (dx: number, dy: number): number => {
    const x0 = Math.max(0, -dx);
    const x1 = Math.min(w, w - dx);
    const y0 = Math.max(0, -dy);
    const y1 = Math.min(h, h - dy);
    const n = (x1 - x0) * (y1 - y0);
    if (n < 0.35 * w * h) return Infinity;
    let sum = 0;
    for (let y = y0; y < y1; y++) {
      let i = y * w + x0;
      let j = (y + dy) * w + x0 + dx;
      for (let x = x0; x < x1; x++, i++, j++) {
        const d = Math.abs(a.px[i] - b.px[j]);
        sum += d < most ? d : most;
      }
    }
    // Of two that fit alike, the one nearer to how it was going.
    return sum / n / most + 0.0015 * Math.hypot(dx - gx, dy - gy);
  };
  for (let dy = -ry; dy <= ry; dy++)
    for (let dx = -rx; dx <= rx; dx++) {
      const c = cost(dx, dy);
      if (c < best) {
        best = c;
        at = [dx, dy];
      }
    }
  const part = (l: number, m: number, r: number): number => {
    const bend = l + r - 2 * m;
    return Number.isFinite(bend) && bend > 1e-9 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * bend))) : 0;
  };
  const [dx, dy] = at;
  return {
    x: (dx + part(cost(dx - 1, dy), best, cost(dx + 1, dy))) * scale,
    y: (dy + part(cost(dx, dy - 1), best, cost(dx, dy + 1))) * scale,
    left: best,
  };
}

const PIECE = (2 * HALF + 1) ** 2;
const piece = new Float32Array(PIECE * 3);

/**
 * Where the piece of `a` around (x, y) is in `b`, begun at (x + u, y + v): by taking the small step that
 * the difference and the slopes of the picture ask for, again and again. `null` when it leads nowhere.
 */
function pieceAt(
  a: Level,
  b: Level,
  x: number,
  y: number,
  u: number,
  v: number,
): [number, number, number] | null {
  const { w, h } = a;
  if (x < HALF + 1 || y < HALF + 1 || x > w - HALF - 3 || y > h - HALF - 3) return null;
  const i0 = Math.floor(x);
  const j0 = Math.floor(y);
  const [p, q] = [x - i0, y - j0];
  const [c00, c10, c01, c11] = [(1 - p) * (1 - q), p * (1 - q), (1 - p) * q, p * q];
  let gxx = 0;
  let gxy = 0;
  let gyy = 0;
  let mean = 0;
  for (let j = -HALF, n = 0; j <= HALF; j++)
    for (let i = -HALF; i <= HALF; i++, n += 3) {
      const o = (j0 + j) * w + i0 + i;
      const at = (k: number): number =>
        a.px[k] * c00 + a.px[k + 1] * c10 + a.px[k + w] * c01 + a.px[k + w + 1] * c11;
      const gx = (at(o + 1) - at(o - 1)) / 2;
      const gy = (at(o + w) - at(o - w)) / 2;
      const m = at(o);
      piece[n] = gx;
      piece[n + 1] = gy;
      piece[n + 2] = m;
      mean += m;
      gxx += gx * gx;
      gxy += gx * gy;
      gyy += gy * gy;
    }
  mean /= PIECE;
  const det = gxx * gyy - gxy * gxy;
  if (det < 1) return null;
  let left = 0;
  for (let it = 0; it < 7; it++) {
    const X = x + u;
    const Y = y + v;
    const i1 = Math.floor(X);
    const j1 = Math.floor(Y);
    if (i1 < HALF || j1 < HALF || i1 > w - HALF - 2 || j1 > h - HALF - 2) return null;
    const [s, t] = [X - i1, Y - j1];
    const [d00, d10, d01, d11] = [(1 - s) * (1 - t), s * (1 - t), (1 - s) * t, s * t];
    let bx = 0;
    let by = 0;
    let sum = 0;
    let gx = 0;
    let gy = 0;
    let square = 0;
    for (let j = -HALF, n = 0; j <= HALF; j++) {
      let o = (j1 + j) * w + i1 - HALF;
      for (let i = -HALF; i <= HALF; i++, n += 3, o++) {
        const d =
          piece[n + 2] - (b.px[o] * d00 + b.px[o + 1] * d10 + b.px[o + w] * d01 + b.px[o + w + 1] * d11);
        sum += d;
        square += d * d;
        gx += piece[n];
        gy += piece[n + 1];
        bx += d * piece[n];
        by += d * piece[n + 1];
      }
    }
    // Light that has changed is the same difference all over the piece, and not to be followed.
    const even = sum / PIECE;
    bx -= even * gx;
    by -= even * gy;
    left = Math.sqrt(Math.max(0, square / PIECE - even * even));
    const du = (gyy * bx - gxy * by) / det;
    const dv = (gxx * by - gxy * bx) / det;
    u += du;
    v += dv;
    if (Math.abs(du) + Math.abs(dv) < 0.015) break;
  }
  return [u, v, left];
}

/** The motion that takes the pairs `ids` of `at` (four numbers each) from the first place to the second. */
function fitted(at: Float32Array, ids: ArrayLike<number>, weight?: Float32Array): Motion | null {
  let [n, mx, my, mu, mv] = [0, 0, 0, 0, 0];
  for (let k = 0; k < ids.length; k++) {
    const i = ids[k] * 4;
    const w = weight ? weight[ids[k]] : 1;
    n += w;
    mx += w * at[i];
    my += w * at[i + 1];
    mu += w * at[i + 2];
    mv += w * at[i + 3];
  }
  if (!(n > 0)) return null;
  mx /= n;
  my /= n;
  mu /= n;
  mv /= n;
  let [c, s, e] = [0, 0, 0];
  for (let k = 0; k < ids.length; k++) {
    const i = ids[k] * 4;
    const w = weight ? weight[ids[k]] : 1;
    const x = at[i] - mx;
    const y = at[i + 1] - my;
    const X = at[i + 2] - mu;
    const Y = at[i + 3] - mv;
    c += w * (x * X + y * Y);
    s += w * (x * Y - y * X);
    e += w * (x * x + y * y);
  }
  if (e < 1) return null;
  c /= e;
  s /= e;
  return { x: mu - c * mx + s * my, y: mv - s * mx - c * my, turn: Math.atan2(s, c), size: Math.hypot(c, s) };
}

const missed = (m: Motion, c: number, s: number, at: Float32Array, i: number): number => {
  const X = c * at[i] - s * at[i + 1] + m.x - at[i + 2];
  const Y = s * at[i] + c * at[i + 1] + m.y - at[i + 3];
  return X * X + Y * Y;
};

/** Pairs of pieces that are tried for what they say, one after the other. */
const TRIES = 140;

/** How the whole picture moved from `a` to `b`. `guess` is how it was going. */
export function motionBetween(a: Looked, b: Looked, guess: Motion = NO_MOTION): Found {
  const { w, h } = a.levels[0];
  const scale = w / a.coarse.w;
  const first = shiftOf(a.coarse, b.coarse, scale, guess);
  const pairs = new Float32Array(a.features.length * 4);
  const weights = new Float32Array(a.features.length);
  let n = 0;
  const top = Math.min(3, a.levels.length - 1);
  // A picture that turns or grows moves by other amounts at its edges than in the middle. How it was
  // going says something about that, once it is going on like that.
  const swing = { ...guess, x: 0, y: 0 };
  for (const f of a.features) {
    const [px, py] = [f.x - w / 2, f.y - h / 2];
    const [tx, ty] = moved(swing, px, py);
    let u = first.x + tx - px;
    let v = first.y + ty - py;
    let left = 0;
    let found = true;
    for (let l = top; l >= 0; l--) {
      const r = pieceAt(a.levels[l], b.levels[l], down(f.x, l), down(f.y, l), down(u, l), down(v, l));
      if (!r) {
        // On a small copy it can lie too near to the edge, and be found on a larger one.
        if (l === 0) found = false;
        continue;
      }
      u = r[0] * (1 << l);
      v = r[1] * (1 << l);
      left = r[2];
    }
    if (!found || left > 26 || Math.abs(u) > w * 0.4 || Math.abs(v) > h * 0.4) continue;
    pairs[n * 4] = px;
    pairs[n * 4 + 1] = py;
    pairs[n * 4 + 2] = px + u;
    pairs[n * 4 + 3] = py + v;
    // Whoever walks through the picture is mostly in the middle of it, and the room behind at its edges.
    const out = Math.max(Math.abs(px) / (w / 2), Math.abs(py) / (h / 2));
    weights[n] = 0.6 + 0.8 * out;
    n++;
  }
  const none: Found = {
    motion: { ...NO_MOTION, x: first.x, y: first.y },
    share: 0,
    sure: false,
    agree: new Float32Array(0),
  };
  if (n < 8) return none;
  let all = 0;
  for (let i = 0; i < n; i++) all += weights[i];
  const near = (0.0021 * w) ** 2;
  let seed = 12345;
  const pick = (): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  let best: Motion | null = null;
  let votes = 0;
  const two = [0, 0];
  const count = (m: Motion, within: number): number => {
    const c = Math.cos(m.turn) * m.size;
    const s = Math.sin(m.turn) * m.size;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const d = missed(m, c, s, pairs, i * 4) / within;
      if (d < 1) sum += weights[i] * (1 - d * d);
    }
    return sum;
  };
  const consider = (m: Motion | null, more = 1): void => {
    if (!m || Math.abs(m.turn) > 0.5 || m.size < 0.6 || m.size > 1.6) return;
    const v = count(m, near) * more;
    if (v > votes) {
      votes = v;
      best = m;
    }
  };
  for (let k = 0; k < TRIES; k++) {
    two[0] = pick();
    two[1] = pick();
    if (two[0] === two[1]) continue;
    const [i, j] = [two[0] * 4, two[1] * 4];
    // Two that lie close together say little about turn and size.
    if (Math.hypot(pairs[i] - pairs[j], pairs[i + 1] - pairs[j + 1]) < w * 0.12) continue;
    consider(fitted(pairs, two));
  }
  if (!best) return none;
  const held = new Float32Array(n);
  let motion: Motion = best;
  const ids = Array.from({ length: n }, (_, i) => i);
  for (let it = 0; it < 6; it++) {
    const c = Math.cos(motion.turn) * motion.size;
    const s = Math.sin(motion.turn) * motion.size;
    const within = it < 2 ? near * 2 : near;
    for (let i = 0; i < n; i++) {
      const d = missed(motion, c, s, pairs, i * 4) / within;
      held[i] = d < 1 ? weights[i] * (1 - d) * (1 - d) : 0;
    }
    const next = fitted(pairs, ids, held);
    if (!next) break;
    motion = next;
  }
  const c = Math.cos(motion.turn) * motion.size;
  const s = Math.sin(motion.turn) * motion.size;
  const agree: number[] = [];
  let sum = 0;
  let many = 0;
  let [lx, hx, ly, hy] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    if (missed(motion, c, s, pairs, i * 4) >= near) continue;
    const at = i * 4;
    agree.push(pairs[at], pairs[at + 1], pairs[at + 2], pairs[at + 3]);
    sum += weights[i];
    many++;
    lx = Math.min(lx, pairs[at]);
    hx = Math.max(hx, pairs[at]);
    ly = Math.min(ly, pairs[at + 1]);
    hy = Math.max(hy, pairs[at + 1]);
  }
  const share = sum / all;
  const spread = many ? ((hx - lx) / w) * ((hy - ly) / h) : 0;
  return { motion, share, sure: many >= 9 && share > 0.28 && spread > 0.15, agree: Float32Array.from(agree) };
}
