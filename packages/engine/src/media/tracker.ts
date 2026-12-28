/**
 * Following one thing through a film: where it is in every frame, how large, and how it is turned.
 *
 * Whoever wants something followed draws a box round it in one frame. What the box shows is looked for
 * in the next frame, near to where it should be by now, and so on from frame to frame. Two things make
 * that hard, and pull in opposite directions. What a thing looks like changes, because it turns, the
 * light changes or it comes closer, so the picture that is looked for has to change with it. And with
 * every change it can slip a little, until it is the wall behind that is followed. So there are two
 * kinds of pictures here: the last one, which finds the thing, and a few kept ones, the first above all,
 * which say exactly where it is. A picture is kept only when none of the kept ones fits any more, and
 * slipping can happen only then and not at every frame.
 *
 * It says at every frame whether it is sure. When the thing goes behind something, its place is guessed
 * from how it moved and how the camera does, and it has to look like one of the kept pictures to be
 * found again. When it stays away it is lost, and that is the end: a path that goes on along something
 * else is worse than one that ends.
 *
 * Nothing here knows of files or of the browser (`looking.ts` does), and nothing is left to chance.
 */

import {
  type Grey,
  type Level,
  levelsOf,
  look,
  type Looked,
  type Motion,
  moved,
  motionBetween,
  NO_MOTION,
  undone,
} from './motion';

/** A box in the picture of a file: its middle and its size in shares of the picture, turned clockwise by degrees. */
export interface FollowBox {
  x: number;
  y: number;
  w: number;
  h: number;
  turn?: number;
}

/** Where the thing is in one frame. */
export interface FollowStep {
  /** Seconds from the beginning of the file. */
  t: number;
  /** The middle of the box in shares of the picture. */
  x: number;
  y: number;
  /** How large it is beside the box that was drawn. */
  size: number;
  /** How far it is turned from the box that was drawn, in degrees, clockwise. */
  turn: number;
  /** Whether it was seen there. Where not, the place is guessed. */
  sure: boolean;
}

/**
 * Why it ends before the film does: it was not to be seen any more, it went out of the picture, or the
 * film went over to another scene.
 */
export type LostWhy = 'gone' | 'left' | 'cut';

/** Samples along the longer side of the box, when it is looked at closely. */
const FINE = 26;
/** And when it is searched for. */
const ROUGH = 13;
/** The box is judged in this many fields each way: something in front of it covers some and not others. */
const FIELDS = 4;
/** So many pictures of the thing are kept, the first among them. */
const KEPT = 8;

/** Seconds that it may be out of sight before it is lost. */
const PATIENCE = 2.5;

interface Pose {
  /** In pixels of the frame. */
  x: number;
  y: number;
  size: number;
  /** Radians. */
  turn: number;
}

/** What the box shows, on a grid of samples, evened out: its mean is 0 and its spread 1. */
interface Picture {
  px: Float32Array;
  /** How it changes with a step to the right, a step down, growing and turning. */
  slopes: Float32Array;
  /** Its spread in greys: how much there is to be seen. */
  contrast: number;
  /** The same on the rough grid. */
  rough: Float32Array;
}

interface Grid {
  nx: number;
  ny: number;
  /** Pixels between two samples, at size 1. */
  step: number;
  weight: Float32Array;
}

function gridFor(w: number, h: number, n: number): Grid {
  const step = Math.max(w, h) / n;
  const nx = Math.max(5, Math.round(w / step));
  const ny = Math.max(5, Math.round(h / step));
  const weight = new Float32Array(nx * ny);
  // Few things are boxes. What is in the corners is the wall behind, more often than not.
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [u, v] = [(2 * (i + 0.5)) / nx - 1, (2 * (j + 0.5)) / ny - 1];
      weight[j * nx + i] = Math.max(0.08, 1 - 0.75 * (u * u + v * v) * 0.8);
    }
  return { nx, ny, step, weight };
}

/** Which copy of the frame has pixels as large as the steps between the samples. */
function levelFor(levels: Level[], step: number): number {
  let l = 0;
  while (l < levels.length - 1 && 1.5 * 2 ** l < step) l++;
  return l;
}

/** The box at `pose` on the samples of `grid`, `margin` samples wider on every side. */
function sample(levels: Level[], pose: Pose, grid: Grid, margin = 0): Float32Array {
  const step = grid.step * pose.size;
  const l = levelFor(levels, step);
  const { w, h, px } = levels[l];
  const scale = 1 / (1 << l);
  const nx = grid.nx + 2 * margin;
  const ny = grid.ny + 2 * margin;
  const [c, s] = [Math.cos(pose.turn) * step * scale, Math.sin(pose.turn) * step * scale];
  // Frames count their pixels from the middle of the first one.
  const [ox, oy] = [pose.x * scale - 0.5 * scale, pose.y * scale - 0.5 * scale];
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    const v = j - (ny - 1) / 2;
    for (let i = 0; i < nx; i++) {
      const u = i - (nx - 1) / 2;
      let x = ox + c * u - s * v;
      let y = oy + s * u + c * v;
      x = x < 0 ? 0 : x > w - 1.001 ? w - 1.001 : x;
      y = y < 0 ? 0 : y > h - 1.001 ? h - 1.001 : y;
      const x0 = x | 0;
      const y0 = y | 0;
      const a = x - x0;
      const b = y - y0;
      const o = y0 * w + x0;
      out[j * nx + i] =
        (px[o] * (1 - a) + px[o + 1] * a) * (1 - b) + (px[o + w] * (1 - a) + px[o + w + 1] * a) * b;
    }
  }
  return out;
}

/** Evens `px` out in place, and answers what its spread was. */
function evened(px: Float32Array, weight: Float32Array): number {
  let [n, sum, square] = [0, 0, 0];
  for (let i = 0; i < px.length; i++) {
    n += weight[i];
    sum += weight[i] * px[i];
    square += weight[i] * px[i] * px[i];
  }
  const mean = sum / n;
  const spread = Math.sqrt(Math.max(1e-6, square / n - mean * mean));
  for (let i = 0; i < px.length; i++) px[i] = (px[i] - mean) / spread;
  return spread;
}

function pictureAt(levels: Level[], pose: Pose, fine: Grid, rough: Grid): Picture {
  const px = sample(levels, pose, fine);
  const contrast = evened(px, fine.weight);
  const small = sample(levels, pose, rough);
  evened(small, rough.weight);
  return { px, slopes: slopesOf(px, fine), contrast, rough: small };
}

function slopesOf(px: Float32Array, { nx, ny }: Grid): Float32Array {
  const slopes = new Float32Array(nx * ny * 4);
  const at = (i: number, j: number): number =>
    px[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const gx = (at(i + 1, j) - at(i - 1, j)) / (i > 0 && i < nx - 1 ? 2 : 1);
      const gy = (at(i, j + 1) - at(i, j - 1)) / (j > 0 && j < ny - 1 ? 2 : 1);
      const [u, v] = [i - (nx - 1) / 2, j - (ny - 1) / 2];
      const o = (j * nx + i) * 4;
      slopes[o] = gx;
      slopes[o + 1] = gy;
      slopes[o + 2] = gx * u + gy * v;
      slopes[o + 3] = gy * u - gx * v;
    }
  return slopes;
}

/** What `picture` looks like while it goes `du` to the right and `dv` down, in samples, with the shutter open. */
function smeared(picture: Picture, du: number, dv: number, grid: Grid): Picture {
  const { nx, ny, weight } = grid;
  const n = Math.min(12, Math.ceil(Math.hypot(du, dv)) + 1);
  const px = new Float32Array(nx * ny);
  for (let m = 0; m < n; m++) {
    const p = m / (n - 1) - 0.5;
    for (let j = 0; j < ny; j++) {
      const y = Math.min(ny - 1, Math.max(0, j - p * dv));
      const y0 = Math.min(ny - 2, Math.floor(y));
      const b = y - y0;
      for (let i = 0; i < nx; i++) {
        const x = Math.min(nx - 1, Math.max(0, i - p * du));
        const x0 = Math.min(nx - 2, Math.floor(x));
        const a = x - x0;
        const o = y0 * nx + x0;
        const { px: from } = picture;
        px[j * nx + i] +=
          (from[o] * (1 - a) + from[o + 1] * a) * (1 - b) +
          (from[o + nx] * (1 - a) + from[o + nx + 1] * a) * b;
      }
    }
  }
  evened(px, weight);
  return { ...picture, px, slopes: slopesOf(px, grid) };
}

/** How well a picture fits at a place. */
interface Fit {
  pose: Pose;
  /** How alike the two are where they are alike, up to 1. */
  alike: number;
  /** How much of the box that is, 0 to 1. The rest is covered, or has changed. */
  seen: number;
  /** How alike they are all over. */
  whole: number;
  contrast: number;
}

/** Solves four equations. `null` when they do not say. */
function solved(m: Float64Array, r: Float64Array): boolean {
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let j = i + 1; j < 4; j++) if (Math.abs(m[j * 4 + i]) > Math.abs(m[p * 4 + i])) p = j;
    if (Math.abs(m[p * 4 + i]) < 1e-9) return false;
    if (p !== i) {
      for (let k = 0; k < 4; k++) [m[i * 4 + k], m[p * 4 + k]] = [m[p * 4 + k], m[i * 4 + k]];
      [r[i], r[p]] = [r[p], r[i]];
    }
    for (let j = i + 1; j < 4; j++) {
      const f = m[j * 4 + i] / m[i * 4 + i];
      for (let k = i; k < 4; k++) m[j * 4 + k] -= f * m[i * 4 + k];
      r[j] -= f * r[i];
    }
  }
  for (let i = 3; i >= 0; i--) {
    for (let k = i + 1; k < 4; k++) r[i] -= m[i * 4 + k] * r[k];
    r[i] /= m[i * 4 + i];
  }
  return true;
}

/** By how much a thing grows and turns from one frame to the next, as a rule. */
const SWELL = 0.02;
const SWING = 0.06;
/** How much is made of that. */
const HOLD = 25;

/** What can be told of the thing: not everything looks different when it is turned, or comes closer. */
interface Tells {
  turn: boolean;
  size: boolean;
}

/**
 * Moves, turns and grows the box from `start` until `picture` fits as well as it can. How large it is and
 * how it is turned stays near to `like`, the more so the worse it fits: from one frame to the next neither
 * changes by much, and what is in front of a thing or behind it pulls at the box.
 */
function fitTo(
  levels: Level[],
  picture: Picture,
  start: Pose,
  grid: Grid,
  tells: Tells,
  like: Pose,
  trust?: Float32Array,
): Fit {
  const { nx, ny, step, weight } = grid;
  const n = nx * ny;
  const pose = { ...start };
  const field = new Uint8Array(n);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      field[j * nx + i] = Math.floor((j * FIELDS) / ny) * FIELDS + Math.floor((i * FIELDS) / nx);
  const count = FIELDS * FIELDS;
  const held = weight.map((w, i) => w * (trust ? trust[field[i]] : 1));
  const off = new Float64Array(count);
  const mass = new Float64Array(count);
  const open = new Float64Array(count).fill(1);
  let best: Fit | null = null;
  const H = new Float64Array(16);
  const R = new Float64Array(4);
  const ROUNDS = 12;
  for (let round = 0; round < ROUNDS; round++) {
    const now = sample(levels, pose, grid);
    const flat = Float32Array.from(now);
    const contrast = evened(flat, weight);
    // The light: which gain and lift bring the frame nearest to the picture, where the two agree.
    let [w0, wi, wt, wii, wit, wtt] = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const w = held[i];
      const a = flat[i];
      const b = picture.px[i];
      w0 += w;
      wi += w * a;
      wt += w * b;
      wii += w * a * a;
      wit += w * a * b;
      wtt += w * b * b;
    }
    const vi = wii - (wi * wi) / w0;
    const vt = wtt - (wt * wt) / w0;
    const both = wit - (wi * wt) / w0;
    const gain = Math.max(0.25, Math.min(4, both / Math.max(1e-6, vi)));
    const lift = (wt - gain * wi) / w0;
    off.fill(0);
    mass.fill(0);
    let whole = 0;
    let all = 0;
    for (let i = 0; i < n; i++) {
      const d = gain * flat[i] + lift - picture.px[i];
      off[field[i]] += weight[i] * d * d;
      mass[field[i]] += weight[i];
      whole += weight[i] * flat[i] * picture.px[i];
      all += weight[i];
    }
    let seen = 0;
    let left = 0;
    let agreed = 0;
    for (let f = 0; f < count; f++) {
      // A field that something else is in front of differs by as much as two pictures that have
      // nothing to do with each other.
      const bad = off[f] / Math.max(1e-6, mass[f]);
      open[f] = bad < 0.35 ? 1 : bad > 1.1 ? 0.02 : 1 - ((bad - 0.35) / 0.75) * 0.98;
      if (bad < 0.7) seen += mass[f];
      left += open[f] * off[f];
      agreed += open[f] * mass[f];
    }
    const alike = both / Math.sqrt(Math.max(1e-6, vi * vt));
    const fit = { pose: { ...pose }, alike, seen: seen / all, whole: whole / all, contrast };
    if (!best || fit.alike * (0.4 + fit.seen) > best.alike * (0.4 + best.seen)) best = fit;
    if (round === ROUNDS - 1) break;
    H.fill(0);
    R.fill(0);
    for (let i = 0; i < n; i++) {
      const d = gain * flat[i] + lift - picture.px[i];
      const w =
        weight[i] *
        open[field[i]] *
        (trust ? trust[field[i]] : 1) *
        (Math.abs(d) < 0.8 ? 1 : 0.8 / Math.abs(d));
      held[i] = w;
      const o = i * 4;
      for (let a = 0; a < 4; a++) {
        const g = picture.slopes[o + a] * w;
        R[a] += g * d;
        for (let b = a; b < 4; b++) H[a * 4 + b] += g * picture.slopes[o + b];
      }
    }
    for (let a = 0; a < 4; a++) for (let b = 0; b < a; b++) H[a * 4 + b] = H[b * 4 + a];
    const pull = (HOLD * (left / Math.max(1e-6, agreed))) / Math.max(0.2, seen / all) ** 3;
    H[10] += pull / SWELL ** 2;
    H[15] += pull / SWING ** 2;
    // What the steps ask for is taken away from the box, so the pull has its sign turned round as well.
    R[2] += (pull / SWELL ** 2) * Math.log(pose.size / like.size);
    R[3] += (pull / SWING ** 2) * (pose.turn - like.turn);
    for (let a = 0; a < 4; a++) H[a * 5] *= 1.0005;
    if (!tells.size) hold(2);
    if (!tells.turn) hold(3);
    function hold(k: number): void {
      for (let b = 0; b < 4; b++) H[k * 4 + b] = H[b * 4 + k] = 0;
      H[k * 5] = 1;
      R[k] = 0;
    }
    if (!solved(H, R)) break;
    const most = 2.5;
    const [du, dv] = [Math.max(-most, Math.min(most, R[0])), Math.max(-most, Math.min(most, R[1]))];
    const grow = Math.max(-0.08, Math.min(0.08, R[2]));
    const turn = Math.max(-0.12, Math.min(0.12, R[3]));
    // The step says how the picture would have to be moved to look like the frame: the box goes the other way.
    const [c, s] = [Math.cos(pose.turn) * step * pose.size, Math.sin(pose.turn) * step * pose.size];
    pose.x -= c * du - s * dv;
    pose.y -= s * du + c * dv;
    pose.size /= 1 + grow;
    pose.turn -= turn;
    if (Math.abs(du) + Math.abs(dv) < 0.01 && Math.abs(grow) < 0.0006 && Math.abs(turn) < 0.0006 && round > 2)
      break;
  }
  return best!;
}

interface Peak {
  pose: Pose;
  score: number;
  /** The score without anything taken off for the way there. */
  alike: number;
}

/**
 * The places round `at` where one of `pictures` could be, the best first, `reach` samples in every
 * direction. Half a box that fits well counts nearly as much as a whole one: the other half may be covered.
 */
function searched(
  levels: Level[],
  pictures: readonly Picture[],
  at: Pose,
  grid: Grid,
  reach: number,
  near: number,
): Peak[] {
  const { nx, ny, step, weight } = grid;
  const wide = nx + 2 * reach;
  const field = sample(levels, at, grid, reach);
  const span = 2 * reach + 1;
  const scores = new Float32Array(span * span).fill(-1);
  const [hx, hy] = [nx >> 1, ny >> 1];
  // Sums for the four quarters of the box: of the frame, of its square, and of it times the picture.
  const q = new Float64Array(12);
  for (const { rough, contrast } of pictures) {
    const [T1, T2] = [new Float64Array(4), new Float64Array(4)];
    const W = new Float64Array(4);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const k = (j < hy ? 0 : 2) + (i < hx ? 0 : 1);
        const w = weight[j * nx + i];
        W[k] += w;
        T1[k] += w * rough[j * nx + i];
        T2[k] += w * rough[j * nx + i] * rough[j * nx + i];
      }
    const alike = (ks: readonly number[]): number => {
      let [w, a, aa, ab, b, bb] = [0, 0, 0, 0, 0, 0];
      for (const k of ks) {
        w += W[k];
        a += q[k];
        aa += q[4 + k];
        ab += q[8 + k];
        b += T1[k];
        bb += T2[k];
      }
      const va = aa / w - (a / w) ** 2;
      const vb = bb / w - (b / w) ** 2;
      // Where there is next to nothing to be seen, the noise of the sensor can look like anything.
      return (ab / w - (a * b) / (w * w)) / Math.sqrt((va + 3 + 0.01 * contrast * contrast) * (vb + 0.02));
    };
    for (let dy = 0; dy < span; dy++)
      for (let dx = 0; dx < span; dx++) {
        q.fill(0);
        for (let j = 0; j < ny; j++) {
          let o = (dy + j) * wide + dx;
          const half = j < hy ? 0 : 2;
          for (let i = 0; i < nx; i++, o++) {
            const k = half + (i < hx ? 0 : 1);
            const w = weight[j * nx + i];
            const v = field[o];
            q[k] += w * v;
            q[4 + k] += w * v * v;
            q[8 + k] += w * v * rough[j * nx + i];
          }
        }
        const whole = alike(ALL);
        let score = whole;
        if (whole > 0.1)
          for (const half of HALVES) {
            const part = alike(half) * 0.86;
            if (part > score) score = part;
          }
        const o = dy * span + dx;
        if (score > scores[o]) scores[o] = score;
      }
  }
  const [c, s] = [Math.cos(at.turn) * step * at.size, Math.sin(at.turn) * step * at.size];
  const peaks: Peak[] = [];
  for (let dy = 0; dy < span; dy++)
    for (let dx = 0; dx < span; dx++) {
      const v = scores[dy * span + dx];
      if (v < 0.3) continue;
      let top = true;
      for (let j = -1; j <= 1 && top; j++)
        for (let i = -1; i <= 1; i++) {
          const [X, Y] = [dx + i, dy + j];
          if (X < 0 || Y < 0 || X >= span || Y >= span || (!i && !j)) continue;
          if (scores[Y * span + X] > v) {
            top = false;
            break;
          }
        }
      if (!top) continue;
      const [u, w] = [dx - reach, dy - reach];
      peaks.push({
        pose: { ...at, x: at.x + c * u - s * w, y: at.y + s * u + c * w },
        score: v - 0.12 * Math.min(2, Math.hypot(u, w) / near),
        alike: v,
      });
    }
  return peaks.sort((a, b) => b.score - a.score);
}
const ALL = [0, 1, 2, 3];
const HALVES = [
  [0, 1],
  [2, 3],
  [0, 2],
  [1, 3],
];

interface Kept {
  picture: Picture;
  /** The step at which it fitted last. */
  used: number;
  /** And the one at which it was taken. */
  taken: number;
}

/** Where it was found, and the kept picture that says so. None: only the last one fits. */
interface Hit {
  fit: Fit;
  entry: Kept | null;
}

/** Something else that looks the same, and where it goes. */
interface Double {
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** For how many frames it has not been seen. */
  away: number;
}

/** The frame that is looked at, with what the camera did since the last. */
interface Seen {
  t: number;
  levels: Level[];
  looked: Looked;
}

/** How large the pictures should be that a box is followed on: a small box needs a closer look. */
export function followWidth(box: Pick<FollowBox, 'w' | 'h'>, aspect: number): number {
  const across = Math.min(box.w, box.h / aspect);
  return Math.round(Math.min(960, Math.max(480, 30 / Math.max(0.001, across))) / 8) * 8;
}

export class Follower {
  private readonly fine: Grid;
  private readonly rough: Grid;
  private readonly w: number;
  private readonly h: number;
  private readonly boxW: number;
  private readonly boxH: number;
  private readonly baseTurn: number;
  private readonly tells: Tells;
  private kept: Kept[] = [];
  private last: Picture;
  private pose: Pose;
  /** What it does by itself, beside what the camera does to it, in pixels a frame. */
  private own = { x: 0, y: 0 };
  private before: Seen;
  /** Seconds between the last two frames. */
  private gap = 0;
  private camera = NO_MOTION;
  /** When it was last seen. */
  private seenAt: number;
  private away = 0;
  private steps = 0;
  /**
   * What each field of the box was last seen to go along with, -1 for the room behind and 1 for the
   * thing. A wall that something goes behind is told from the thing by standing still.
   */
  private readonly goes = new Float32Array(FIELDS * FIELDS).fill(0.4);
  /** The same as long as the first picture fitted. */
  private readonly went = new Float32Array(FIELDS * FIELDS).fill(0.4);
  /** For how many frames it has looked different from how it looked in the box that was drawn. */
  private turned = 0;
  /** When it was last seen without a doubt, and for how many frames there has been one. */
  private firmAt: number;
  private roomFor = 0;
  /** How well it fits as a rule, where it fits. */
  private usual = 1;
  /** How fast it went by itself, while it looked as it did at first. */
  private pace = 0;
  /**
   * What came after this was not what is followed, as has turned out since: something that it went
   * behind held on to the box. The steps from there on are to be taken as not sure.
   */
  doubt: number | null = null;
  /** The places in this frame that look like it. */
  private peaks: Peak[] = [];
  /** What looks like it and is not, so that the box does not go over to one of them where they meet. */
  private doubles: Double[] = [];
  /** Whether another scene has begun since it was last seen. */
  private other = false;
  private readonly mass = new Float32Array(FIELDS * FIELDS);
  /** Whether there is something in the box to go by. */
  readonly plain: boolean;
  lost: LostWhy | null = null;

  constructor(first: Grey, box: FollowBox) {
    this.w = first.w;
    this.h = first.h;
    this.boxW = Math.max(6, box.w * first.w);
    this.boxH = Math.max(6, box.h * first.h);
    this.baseTurn = ((box.turn ?? 0) * Math.PI) / 180;
    this.fine = gridFor(this.boxW, this.boxH, FINE);
    this.rough = gridFor(this.boxW, this.boxH, ROUGH);
    this.pose = { x: box.x * first.w, y: box.y * first.h, size: 1, turn: this.baseTurn };
    this.before = this.see(first);
    this.seenAt = first.t;
    this.firmAt = first.t;
    this.last = pictureAt(this.before.levels, this.pose, this.fine, this.rough);
    this.kept.push({ picture: this.last, used: 0, taken: 0 });
    const like = (by: Partial<Pose>): number => {
      const px = sample(this.before.levels, { ...this.pose, ...by }, this.fine);
      evened(px, this.fine.weight);
      let [sum, n] = [0, 0];
      for (let i = 0; i < px.length; i++) {
        sum += this.fine.weight[i] * px[i] * this.last.px[i];
        n += this.fine.weight[i];
      }
      return sum / n;
    };
    const far = 0.12 * Math.min(this.boxW, this.boxH) + 1;
    const [c, s] = [Math.cos(this.pose.turn) * far, Math.sin(this.pose.turn) * far];
    const still = Math.max(
      like({ x: this.pose.x + c, y: this.pose.y + s }),
      like({ x: this.pose.x - s, y: this.pose.y + c }),
      like({ x: this.pose.x + (c - s) * 0.7, y: this.pose.y + (s + c) * 0.7 }),
      like({ x: this.pose.x + (c + s) * 0.7, y: this.pose.y + (s - c) * 0.7 }),
    );
    for (let i = 0; i < this.fine.weight.length; i++) this.mass[this.fieldOf(i)] += this.fine.weight[i];
    this.plain = this.last.contrast < 2.5 || still > 0.985;
    this.tells = {
      turn: like({ turn: this.pose.turn + 0.2 }) < 0.985,
      size: like({ size: 1.15 }) < 0.99,
    };
  }

  /** Whether its size and its turn can be told from what the box shows. */
  get told(): Readonly<Tells> {
    return this.tells;
  }

  private see(frame: Grey): Seen {
    const levels = levelsOf(frame);
    // How the camera moves only helps to guess: half the size is enough for it.
    const half = levels[Math.min(1, levels.length - 1)];
    return { t: frame.t, levels, looked: look({ t: frame.t, w: half.w, h: half.h, px: half.px }) };
  }

  /** The place in the frame that is given next. Nothing is to be asked for once it is `lost`. */
  next(frame: Grey): FollowStep {
    const now = this.see(frame);
    // Frames need not be the same time apart, and what goes on goes further in a longer time.
    const gap = Math.abs(now.t - this.before.t);
    const longer = this.gap > 0 ? Math.max(0.25, Math.min(4, gap / this.gap)) : 1;
    this.gap = gap;
    this.own = { x: this.own.x * longer, y: this.own.y * longer };
    const found = motionBetween(this.before.looked, now.looked, this.camera);
    const scale = this.w / this.before.looked.levels[0].w;
    const camera = found.sure
      ? { ...found.motion, x: found.motion.x * scale, y: found.motion.y * scale }
      : null;
    this.camera = found.sure ? found.motion : NO_MOTION;
    const carried = camera ? moved(camera, this.pose.x - this.w / 2, this.pose.y - this.h / 2) : null;
    /** Where it would be if it had only gone along with the room. */
    const base = carried
      ? { x: carried[0] + this.w / 2, y: carried[1] + this.h / 2 }
      : { x: this.pose.x, y: this.pose.y };
    const hidden = camera && this.away ? camera : NO_MOTION;
    const guess: Pose = {
      x: base.x + this.own.x,
      y: base.y + this.own.y,
      size: this.pose.size * hidden.size,
      turn: this.pose.turn + hidden.turn,
    };
    this.steps++;
    const stride = this.rough.step * guess.size;
    const reach = Math.min(
      40,
      Math.ceil(
        ROUGH * (this.away ? 1 + Math.min(2, this.away * 0.12) : 0.8) +
          (Math.hypot(this.own.x, this.own.y) / stride) * 0.7,
      ),
    );
    const near = Math.max(5, reach * 0.4);
    if (camera)
      for (const d of this.doubles) {
        const [x, y] = moved(camera, d.x - this.w / 2, d.y - this.h / 2);
        d.x = x + this.w / 2;
        d.y = y + this.h / 2;
      }
    for (const d of this.doubles) {
      d.x += d.dx;
      d.y += d.dy;
    }
    let hit = this.away
      ? this.again(now.levels, guess, reach, near)
      : this.onwards(now.levels, guess, base, reach, near);
    if (hit && this.isDouble(hit.fit.pose, guess)) hit = null;
    // Another scene, from one frame to the next. Something in it can look a little like it.
    const cut = !found.sure && found.share < 0.2;
    if (hit && cut && !this.good(hit.fit, 0.92, 0.9)) hit = null;
    if (hit) {
      const { pose } = hit.fit;
      if (this.away) this.goes.fill(0.4);
      else if (camera) this.sort(now.levels, pose, camera, Math.hypot(pose.x - base.x, pose.y - base.y));
    }
    if (hit && (hit.entry === this.kept[0] || this.mine > 0.42)) {
      this.take(now.levels, hit, base);
      this.seenAt = now.t;
      if (!this.turned || this.mine > 0.9) {
        this.firmAt = now.t;
        this.roomFor = 0;
      } else this.roomFor++;
    } else {
      if (hit) {
        // It was the room that was followed, for a while already. The pictures from that while are of it.
        const since = this.steps - 1 - this.roomFor;
        this.kept = this.kept.filter((k, i) => i === 0 || k.taken <= since);
        this.doubt = this.firmAt;
      }
      this.away++;
      // It slows down in thought: what went behind something does not go on for ever as it did.
      this.own = { x: this.own.x * 0.93, y: this.own.y * 0.93 };
      this.pose = guess;
    }
    this.tellApart(this.peaks, this.away ? null : this.pose);
    this.before = now;
    this.other = this.away > 0 && (this.other || cut);
    if (this.away) this.lost = this.ended(now.t);
    return {
      t: now.t,
      x: this.pose.x / this.w,
      y: this.pose.y / this.h,
      size: this.pose.size,
      turn: ((this.pose.turn - this.baseTurn) * 180) / Math.PI,
      sure: !this.away,
    };
  }

  private ended(t: number): LostWhy | null {
    if (this.other && this.away > 3) return 'cut';
    const rim = 0.1 * Math.max(this.boxW, this.boxH) * this.pose.size;
    const { x, y } = this.pose;
    if (x < -rim || y < -rim || x > this.w + rim || y > this.h + rim) return 'left';
    return Math.abs(t - this.seenAt) > PATIENCE ? 'gone' : null;
  }

  /** Goes by what was found, and takes new pictures of it where the old ones do not fit any more. */
  private take(levels: Level[], { fit, entry }: Hit, base: { x: number; y: number }): void {
    const by = this.away ? 0 : this.steps < 3 ? 0.8 : 0.45;
    this.own = {
      x: this.own.x + by * (fit.pose.x - base.x - this.own.x),
      y: this.own.y + by * (fit.pose.y - base.y - this.own.y),
    };
    let pose = fit.pose;
    const first = entry === this.kept[0];
    this.turned = first ? 0 : this.turned + 1;
    if (entry) entry.used = this.steps;
    if (first) for (let f = 0; f < this.goes.length; f++) this.went[f] += 0.2 * (this.goes[f] - this.went[f]);
    else {
      // Without the first one it cannot be told well how large it is: one side of a thing that turns
      // away grows narrow, and it is no smaller for that.
      pose = this.backOn({ ...pose, size: this.pose.size * (pose.size / this.pose.size) ** 0.25 });
    }
    const back = Math.hypot(pose.x - fit.pose.x, pose.y - fit.pose.y) / (this.fine.step * pose.size);
    this.pose = pose;
    this.away = 0;
    if (this.covered(fit)) return;
    if (entry) this.usual += 0.1 * (fit.alike - this.usual);
    const open = fit.seen > 0.9 && this.mine > 0.8 * this.shareOf(this.went);
    if (!open) return;
    const still = Math.hypot(...this.rush(fit.pose)) < 4;
    if (still && entry && !first && back > 0.4)
      entry.picture = pictureAt(levels, pose, this.fine, this.rough);
    else if (still && (entry ? fit.alike < 0.91 : true)) this.keep(levels, pose);
    this.last = pictureAt(levels, pose, this.fine, this.rough);
  }

  /**
   * Whether there is something in front of it: a part of the box does not fit at all and the rest as
   * well as ever. When a thing turns, all of it fits less and less. A picture of it with something in
   * front is not one of the thing, and would hold on to what is in front.
   */
  private covered(f: Fit): boolean {
    return f.alike > this.usual - 0.025 && f.alike - f.whole > 0.1;
  }

  private fieldOf(i: number): number {
    const { nx, ny } = this.fine;
    return Math.floor((Math.floor(i / nx) * FIELDS) / ny) * FIELDS + Math.floor(((i % nx) * FIELDS) / nx);
  }

  /** How much of the box goes along with the thing, or is not known not to. */
  private get mine(): number {
    return this.shareOf(this.goes);
  }

  private shareOf(goes: Float32Array): number {
    let [sum, all] = [0, 0];
    for (let f = 0; f < goes.length; f++) {
      all += this.mass[f];
      sum += this.mass[f] * Math.max(0, Math.min(1, 0.5 + goes[f] * 1.5));
    }
    return sum / all;
  }

  /**
   * Looks at each field of the box, whether it came along with the box or with the room behind it.
   * That can be told only while the two go different ways, `apart` pixels in this frame.
   */
  private sort(levels: Level[], pose: Pose, camera: Motion, apart: number): void {
    if (!this.turned) this.pace += 0.1 * (apart - this.pace);
    if (apart < 0.6) {
      // It went by itself, a part of it has gone behind something already, and what is left stands as
      // still as the room does: that will be the edge of what it went behind.
      if (this.turned && this.pace > 1 && this.mine < 0.9)
        for (let f = 0; f < this.goes.length; f++) this.goes[f] += 0.08 * (-1 - this.goes[f]);
      return;
    }
    const back = undone(camera);
    const [x, y] = moved(back, pose.x - this.w / 2, pose.y - this.h / 2);
    const now = sample(levels, pose, this.fine);
    const thing = sample(this.before.levels, this.pose, this.fine);
    const room = sample(
      this.before.levels,
      { x: x + this.w / 2, y: y + this.h / 2, size: pose.size * back.size, turn: pose.turn + back.turn },
      this.fine,
    );
    const by = new Float64Array(this.goes.length);
    const other = new Float64Array(this.goes.length);
    const lift = [0, 0, 0];
    for (let i = 0; i < now.length; i++) {
      lift[0] += now[i];
      lift[1] += thing[i];
      lift[2] += room[i];
    }
    for (let i = 0; i < now.length; i++) {
      const f = this.fieldOf(i);
      const a = now[i] - thing[i] - (lift[0] - lift[1]) / now.length;
      const b = now[i] - room[i] - (lift[0] - lift[2]) / now.length;
      by[f] += a * a;
      other[f] += b * b;
    }
    const each = now.length / by.length;
    for (let f = 0; f < by.length; f++) {
      const noise = 6 * each;
      const says = (other[f] - by[f]) / (other[f] + by[f] + noise);
      this.goes[f] += 0.4 * Math.min(1, (other[f] + by[f]) / (6 * noise)) * (says - this.goes[f]);
    }
  }

  /**
   * The first picture does not fit any more, so the box may slip. It is drawn back to where the fields
   * that go along with the thing lie in it as they did at first.
   */
  private backOn(pose: Pose): Pose {
    const at = (goes: Float32Array): [number, number] => {
      let [x, y, all] = [0, 0, 1e-6];
      for (let f = 0; f < goes.length; f++) {
        const w = this.mass[f] * Math.max(0, Math.min(1, 0.5 + goes[f] * 1.5));
        x += w * ((f % FIELDS) + 0.5 - FIELDS / 2);
        y += w * (Math.floor(f / FIELDS) + 0.5 - FIELDS / 2);
        all += w;
      }
      return [x / all / FIELDS, y / all / FIELDS];
    };
    const [a, b] = [at(this.goes), at(this.went)];
    const u = 0.6 * (a[0] - b[0]) * this.boxW * pose.size;
    const v = 0.6 * (a[1] - b[1]) * this.boxH * pose.size;
    const [c, s] = [Math.cos(pose.turn), Math.sin(pose.turn)];
    return { ...pose, x: pose.x + c * u - s * v, y: pose.y + s * u + c * v };
  }

  /** Whether what is at `pose` is one of the doubles, and not what should be at `guess` by now. */
  private isDouble(pose: Pose, guess: Pose): boolean {
    const near = 0.4 * Math.min(this.boxW, this.boxH) * guess.size;
    const own = Math.hypot(pose.x - guess.x, pose.y - guess.y);
    return this.doubles.some((d) => {
      const far = Math.hypot(pose.x - d.x, pose.y - d.y);
      return far < near && far < own;
    });
  }

  /** Goes on with the doubles by what was found alike, and takes up new ones while it is known which is which. */
  private tellApart(peaks: readonly Peak[], sure: Pose | null): void {
    const near = 0.4 * Math.min(this.boxW, this.boxH) * this.pose.size;
    const free = peaks.filter(
      (p) => p.alike > 0.6 && !(sure && Math.hypot(p.pose.x - sure.x, p.pose.y - sure.y) < near),
    );
    for (const d of this.doubles) {
      let best: Peak | null = null;
      let least = near;
      for (const p of free) {
        const far = Math.hypot(p.pose.x - d.x, p.pose.y - d.y);
        if (far < least) {
          least = far;
          best = p;
        }
      }
      if (best) {
        free.splice(free.indexOf(best), 1);
        d.dx += 0.3 * (best.pose.x - d.x);
        d.dy += 0.3 * (best.pose.y - d.y);
        d.x = best.pose.x;
        d.y = best.pose.y;
        d.away = 0;
      } else d.away++;
    }
    this.doubles = this.doubles.filter((d) => d.away < 12);
    if (!sure) return;
    for (const p of free)
      if (p.alike > 0.75 && this.doubles.length < 6)
        this.doubles.push({ x: p.pose.x, y: p.pose.y, dx: 0, dy: 0, away: 0 });
  }

  /** While it is in sight: the last picture finds it, and the kept ones say where exactly. */
  private onwards(
    levels: Level[],
    guess: Pose,
    base: { x: number; y: number },
    reach: number,
    near: number,
  ): Hit | null {
    const starts: Pose[] = [guess, { ...guess, ...base }];
    // What stands in front of it is on the last picture as well, and would hold on to the box.
    const trust = this.goes.map((g) => Math.max(0.02, Math.min(1, 0.6 + g)));
    const peaks = searched(levels, [this.last, this.kept[0].picture], guess, this.rough, reach, near);
    this.peaks = peaks;
    for (const p of peaks.filter((q) => !this.isDouble(q.pose, guess)).slice(0, 3)) starts.push(p.pose);
    let best: Fit | null = null;
    let worth = -Infinity;
    for (const start of starts) {
      const f = fitTo(levels, this.last, start, this.fine, this.tells, guess, trust);
      const v = this.worth(f, guess, near);
      if (v > worth) {
        worth = v;
        best = f;
      }
    }
    if (!best || !this.good(best, 0.7, 0.45)) {
      // The last picture may have been taken in a blur, or with something in front of it.
      const kept = this.against(levels, starts.slice(0, 3), guess);
      return kept && this.good(kept.fit, 0.74, 0.5) ? kept : null;
    }
    const slip = 0.16 * Math.min(this.boxW, this.boxH) * best.pose.size;
    if (this.turned > 3) {
      // It may have turned back by now. Then the first picture fits again, where it is and not where
      // the box has slipped to.
      const [peak] = searched(levels, [this.kept[0].picture], guess, this.rough, reach, near);
      if (peak) {
        const fit = fitTo(levels, this.kept[0].picture, peak.pose, this.fine, this.tells, guess);
        const far = Math.hypot(fit.pose.x - best.pose.x, fit.pose.y - best.pose.y);
        if (this.good(fit, 0.85, 0.85) && far < 4 * slip) return { fit, entry: this.kept[0] };
      }
    }
    const kept = this.against(levels, [best.pose], guess);
    if (
      kept &&
      this.good(kept.fit, 0.74, 0.5) &&
      Math.hypot(kept.fit.pose.x - best.pose.x, kept.fit.pose.y - best.pose.y) < slip &&
      (kept.fit.seen > 0.9 || this.covered(kept.fit) || best.whole < 0.93 || best.seen < 0.97)
    )
      return kept;
    // None of the kept ones fits, and there was always one until now. When a thing turns, all of it
    // changes a little. When something comes before it, some of it is gone and the rest is as it was.
    return best.seen > 0.9 && best.whole > 0.85 ? { fit: best, entry: null } : null;
  }

  /** After it was out of sight: it has to look like one of the kept pictures, and clearly so. */
  private again(levels: Level[], guess: Pose, reach: number, near: number): Hit | null {
    const pictures = this.kept.map((k) => k.picture);
    const peaks = [1, 0.87, 1.15]
      .flatMap((size) =>
        searched(levels, pictures, { ...guess, size: guess.size * size }, this.rough, reach, near).slice(
          0,
          2,
        ),
      )
      .sort((a, b) => b.score - a.score);
    this.peaks = peaks;
    const starts = peaks
      .filter((p) => !this.isDouble(p.pose, guess))
      .slice(0, 3)
      .map((p) => p.pose);
    const kept = this.against(levels, starts, guess, near);
    const least = this.doubt === null ? 0.6 : 0.85;
    return kept && this.good(kept.fit, 0.86, least) ? kept : null;
  }

  /** What a fit is worth: how alike, how much of it, and how near to where it should be. */
  private worth(f: Fit, guess: Pose, near: number): number {
    const far = Math.hypot(f.pose.x - guess.x, f.pose.y - guess.y) / (near * this.rough.step * guess.size);
    return f.alike * (0.35 + 0.65 * f.seen) - 0.1 * Math.min(2, far);
  }

  /** How far it goes while the shutter is open, as far as can be guessed, in samples of the box. */
  private rush(like: Pose): [number, number] {
    const [x, y] = [0.6 * (like.x - this.pose.x), 0.6 * (like.y - this.pose.y)];
    const [c, s] = [Math.cos(like.turn), Math.sin(like.turn)];
    const step = this.fine.step * like.size;
    return [(c * x + s * y) / step, (c * y - s * x) / step];
  }

  /** The kept picture that fits best when begun at one of `starts`. */
  private against(levels: Level[], starts: readonly Pose[], guess: Pose, near = Infinity): Hit | null {
    let best: Hit | null = null;
    let worth = -Infinity;
    const attempt = (entry: Kept, picture: Picture, more: number): void => {
      for (const start of starts) {
        const fit = fitTo(levels, picture, start, this.fine, this.tells, guess);
        const v = this.worth(fit, guess, near) + more;
        if (v > worth) {
          worth = v;
          best = { fit, entry };
        }
      }
    };
    // The first one is right by definition. The others have slipped by as much as they have.
    for (const [i, entry] of this.kept.entries()) attempt(entry, entry.picture, i === 0 ? 0.06 : 0);
    // What goes fast is smeared by the shutter. The first picture smeared alike says better where it is
    // than another one that was taken on the way.
    const [du, dv] = this.rush(guess);
    if (Math.hypot(du, dv) > 1.5)
      attempt(this.kept[0], smeared(this.kept[0].picture, du, dv, this.fine), 0.06);
    return best;
  }

  private good(f: Fit, alike: number, seen: number): boolean {
    const { x, y, size } = f.pose;
    if (!(size > 0.05 && size < 20)) return false;
    const ratio = size / this.pose.size;
    const contrast = f.contrast / this.kept[0].picture.contrast;
    // More of the box than not has to lie in the picture: what is out of it is made up.
    const [hw, hh] = [(this.boxW * size) / 2, (this.boxH * size) / 2];
    const across = Math.min(this.w, x + hw) - Math.max(0, x - hw);
    const down = Math.min(this.h, y + hh) - Math.max(0, y - hh);
    if (across < hw || down < hh) return false;
    // A part that fits has to fit all the better.
    const least = f.seen > 0.9 ? alike : f.seen > 0.75 ? alike + 0.1 : alike + 0.18;
    return (
      f.alike >= least &&
      f.seen >= seen &&
      contrast > 0.12 &&
      contrast < 6 &&
      ratio > (this.away ? 0.5 : 0.75) &&
      ratio < (this.away ? 2 : 1.33)
    );
  }

  private keep(levels: Level[], pose: Pose): void {
    if (this.kept.length >= KEPT) {
      // The first one always stays. Of the others, the one that has been of no use for longest goes.
      let old = 1;
      for (let i = 2; i < this.kept.length; i++) if (this.kept[i].used < this.kept[old].used) old = i;
      this.kept.splice(old, 1);
    }
    this.kept.push({
      picture: pictureAt(levels, pose, this.fine, this.rough),
      used: this.steps,
      taken: this.steps,
    });
  }
}
