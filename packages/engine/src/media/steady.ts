/**
 * Finding out what a camera did, and by how much each frame has to be moved for it to seem to have gone
 * smoothly. What comes out is kept with the clip: see `steady.ts` of packages/core.
 *
 * How the picture moves from one frame to the next is told by `motionBetween`, which goes by the room and
 * not by those who walk through it. From that follows, for each frame, where its picture would lie in the
 * second before and after it. The smooth way is the straight line that fits those best, near ones counting
 * more: so a pan, a zoom and a turn that are meant stay what they are, and a hand that trembles does not
 * go into it. What the frame is moved by is how far it lies beside that line.
 *
 * Every frame goes by its own surroundings only. So it does not matter where one begins to look, and
 * what is worked out later for a clip that was pulled out fits what is there already.
 */
import { STEADY_ZOOM, zoomFor, type SteadyFrame, type SteadyPath } from '@tandem/core';
import type { Film } from './film';
import {
  after,
  look,
  motionBetween,
  NO_MOTION,
  undone,
  type Found,
  type Grey,
  type Looked,
  type Motion,
} from './motion';
import type { Tell } from './watchJobs';

export interface SteadyJob {
  what: 'steady';
  /** The stretch of the file, in seconds. */
  from: number;
  to: number;
  /** See `SteadyPath.rows`: when it was found out before for the same file. */
  rows?: number;
}

export interface Steadied {
  path: SteadyPath;
  /** Where another scene begins inside the stretch, in seconds. Each scene is smooth for itself. */
  cuts: number[];
  /** Which share of the stretch nothing could be told of: it is dark, blurred or a plain wall. */
  blind: number;
  /** Which share of it shook by so much that a part of the shaking had to stay in. */
  held: number;
  /** From where on the file cannot be read, in seconds. */
  damaged: number | null;
}

/** How wide the pictures are that are looked at. Finer ones say no more and take longer. */
const WIDTH = 480;
/**
 * The spread of the bell by which the frames around one count, in seconds, and how far around they are
 * looked at. A camera that shakes by more than the zoom can hide goes by the narrow one, as far as it has
 * to: it is let sway then, and still does not tremble.
 */
const WIDE = 0.55;
const NARROW = 0.16;
const REACH = 1.6;
/** Past this turn or size, as a logarithm, the picture is another one, and its shift says nothing any more. */
const OTHER = 0.6;
/** How far around a frame that shook too much less is taken out, in seconds. */
const EASE = 0.5;
/** So far a flash or a blur is gone over, in frames, when the picture before and after it is of one scene. */
const BRIDGE = 8;

/** The motion that is this share of `m`: for steps so small that turn, size and shift do not get mixed up. */
const share = (m: Motion, k: number): Motion => ({
  x: m.x * k,
  y: m.y * k,
  turn: m.turn * k,
  size: m.size ** k,
});

interface Seen {
  t: number[];
  /** How the picture moves from the frame before to this one. Null where another scene begins. */
  link: (Motion | null)[];
  /** Whether that was told, or taken for standing still. */
  told: boolean[];
  /** What tells how the rows were read, see `rowsOf`: how much more the lower part went along, by link. */
  lean: Lean[];
  /** See `Found.agree`. */
  agree: (Float32Array | null)[];
  /** The size of the pictures. */
  w: number;
  h: number;
}

/** Goes through the frames of the stretch, and as far around it as they count for the smooth way. */
async function see(film: Film, from: number, to: number, tell: Tell): Promise<Seen & { broke: unknown }> {
  const seen: Seen & { broke: unknown } = {
    ...{ t: [], link: [], told: [], lean: [], agree: [], w: 1, h: 1 },
    broke: null,
  };
  const { t, link, told, lean, agree } = seen;
  let last: Looked | null = null;
  let was: Grey['px'] | null = null;
  let going: Motion = NO_MOTION;
  /** The last frame before one that nothing could be told of, until it is clear what that was. */
  let before: { look: Looked; i: number; going: Motion } | null = null;
  const start = Math.max(0, from - REACH);
  const end = to + REACH;
  try {
    for await (const grey of film.greys({ from: start, to: end, width: WIDTH })) {
      const i = t.length;
      [seen.w, seen.h] = [grey.w, grey.h];
      t.push(grey.t);
      tell(Math.min(1, (grey.t - start) / Math.max(1e-6, end - start)));
      if (last && same(was!, grey.px)) {
        // A frame that is there twice. The picture stood still, and is looked at no more than once.
        link.push(NO_MOTION);
        told.push(true);
        lean.push(null);
        agree.push(null);
        continue;
      }
      const now = look(grey);
      const found: Found | null = last && motionBetween(last, now, going);
      link.push(found?.sure ? found.motion : i ? NO_MOTION : null);
      told.push(!found || found.sure);
      lean.push(found?.sure ? leanOf(found) : null);
      agree.push(found?.sure ? found.agree : null);
      if (found && !found.sure && !before) before = { look: last!, i: i - 1, going };
      else if (before && i - before.i > 1) {
        const steps = i - before.i;
        const whole = steps <= BRIDGE ? motionBetween(before.look, now, share(before.going, steps)) : null;
        if (whole?.sure) {
          for (let k = before.i + 1; k <= i; k++) {
            link[k] = share(whole.motion, (t[k] - t[k - 1]) / (t[i] - t[before.i]));
            told[k] = true;
            lean[k] = null;
            agree[k] = null;
          }
          before = null;
        } else if (told[i] && told[i - 1]) {
          // It goes on, and is not what it was before: another scene. After a long time in the dark
          // nobody can say that, and it is taken for the same one. And a camera that is swung round is
          // too fast to be followed for a moment, but goes the same way before that moment and after it.
          const on = alike(before.going, link[i]!, grey.w);
          if (on) for (let k = before.i + 1; k < i - 1; k++) link[k] = on;
          else if (steps <= BRIDGE + 2) link[before.i + 1] = null;
          before = null;
        }
      }
      going = told[i] ? (link[i] ?? NO_MOTION) : NO_MOTION;
      last = now;
      was = grey.px;
    }
  } catch (err) {
    // What there is up to there is worth having.
    if (!t.length || t[t.length - 1] <= from) throw err;
    seen.broke = err;
  }
  return seen;
}

/** What two steps of a camera have in common when both are large and go the same way, or null. */
function alike(a: Motion, b: Motion, w: number): Motion | null {
  const long = Math.max(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y));
  if (long < 0.02 * w || Math.hypot(a.x - b.x, a.y - b.y) > 0.5 * long) return null;
  return share(after(a, b), 0.5);
}

/** Whether two frames are one that is there twice. An encoder writes it anew, and a trace of that is seen. */
function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 7, n++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > 12) return false;
    sum += d;
  }
  return sum / n < 0.15;
}

// ───────────────────────────────────────────── how a camera reads its rows ──

/**
 * Most cameras read their picture row by row, and what they see goes on moving meanwhile: the lower rows
 * are of a later moment. While the camera shakes the picture leans to and fro for it, like jelly. How far it
 * leans hangs on how fast it goes and on how long the camera takes for its rows, which is the same all
 * along: so that can be told from many frames together, where no single one says anything.
 */
type Lean = { x: number; y: number } | null;

/** By how much more the lower part of the picture went along between two frames than the upper one, for each pixel down. */
function leanOf({ agree }: Found): Lean {
  const n = agree.length / 4;
  if (n < 12) return null;
  const mean = [0, 0, 0, 0];
  for (let i = 0; i < agree.length; i++) mean[i % 4] += agree[i] / n;
  let [xx, xy, yy, xu, yu, xv, yv] = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < agree.length; i += 4) {
    const [x, y, u, v] = [0, 1, 2, 3].map((k) => agree[i + k] - mean[k]);
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xu += x * u;
    yu += y * u;
    xv += x * v;
    yv += y * v;
  }
  const det = xx * yy - xy * xy;
  if (!(det > 0)) return null;
  // What is left of any way of going over that is neither a turn nor a size.
  const [a, b] = [(xu * yy - yu * xy) / det, (yu * xx - xu * xy) / det];
  const [d, e] = [(xv * yy - yv * xy) / det, (yv * xx - xv * xy) / det];
  return { x: b + d, y: e - a };
}

/**
 * How fast the picture went at each frame, in pixels a second. What lies between two frames is the mean
 * over that time. Two of those on either side say more exactly how it was at the frame itself than one,
 * which matters for a quick tremble.
 */
function speeds({ t, link }: Seen): { x: number; y: number }[] {
  const rate = (i: number): { x: number; y: number } | null => {
    const m = i > 0 && i < t.length ? link[i] : null;
    const dt = m ? t[i] - t[i - 1] : 0;
    return m && dt > 0 ? { x: m.x / dt, y: m.y / dt } : null;
  };
  return t.map((_, i) => {
    const [a, b, c, d] = [rate(i - 1), rate(i), rate(i + 1), rate(i + 2)];
    if (!b || !c) return b ?? c ?? { x: 0, y: 0 };
    if (!a || !d) return { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
    return { x: (7 * (b.x + c.x) - a.x - d.x) / 12, y: (7 * (b.y + c.y) - a.y - d.y) / 12 };
  });
}

/** How the picture went from one frame to the next, had the camera read all of its rows at once. */
function upright(
  pairs: Float32Array,
  down: number,
  before: { x: number; y: number },
  now: { x: number; y: number },
): Motion {
  const n = pairs.length / 4;
  const set = new Float64Array(pairs.length);
  const mean = [0, 0, 0, 0];
  for (let i = 0; i < pairs.length; i += 4) {
    const [x, y, u, v] = pairs.subarray(i, i + 4);
    set.set(
      [x - down * before.x * y, y - down * before.y * y, u - down * now.x * v, v - down * now.y * v],
      i,
    );
    for (let k = 0; k < 4; k++) mean[k] += set[i + k] / n;
  }
  let [along, across, all] = [0, 0, 0];
  for (let i = 0; i < set.length; i += 4) {
    const [x, y, u, v] = [0, 1, 2, 3].map((k) => set[i + k] - mean[k]);
    along += x * u + y * v;
    across += x * v - y * u;
    all += x * x + y * y;
  }
  const [c, s] = [along / all, across / all];
  return {
    x: mean[2] - c * mean[0] + s * mean[1],
    y: mean[3] - s * mean[0] - c * mean[1],
    turn: Math.atan2(s, c),
    size: Math.hypot(c, s),
  };
}

/** How many seconds the camera takes for its rows, or 0 when the frames do not say so clearly. */
function rowsOf(seen: Seen): number {
  const v = speeds(seen);
  let [sum, all, lean, n] = [0, 0, 0, 0];
  for (let i = 1; i < seen.t.length; i++) {
    const l = seen.lean[i];
    if (!l) continue;
    // One that is far out is an error and no camera.
    if (Math.hypot(l.x, l.y) > 0.05) continue;
    const [dx, dy] = [v[i].x - v[i - 1].x, v[i].y - v[i - 1].y];
    sum += l.x * dx + l.y * dy;
    all += dx * dx + dy * dy;
    lean += l.x * l.x + l.y * l.y;
    n++;
  }
  if (n < 20 || !(all > 0 && lean > 0)) return 0;
  const rows = (sum / all) * seen.h;
  const step = (seen.t[seen.t.length - 1] - seen.t[0]) / (seen.t.length - 1);
  // It has to go with the speed clearly, and no camera takes longer than its frames last.
  return (sum * sum) / (all * lean) > 0.2 && rows > 0.1 * step && rows <= 1.1 * step ? rows : 0;
}

// ─────────────────────────────────────────────────────────── the smooth way ──

/** The value at the frame itself of the straight line that fits what is seen around it best. */
class Line {
  private s0 = 0;
  private s1 = 0;
  private s2 = 0;
  private readonly sv: number[] = [0, 0, 0, 0];
  private readonly sd: number[] = [0, 0, 0, 0];

  constructor(private readonly spread: number) {}

  add(d: number, values: readonly number[]): void {
    const w = Math.exp((-d * d) / (2 * this.spread * this.spread));
    this.s0 += w;
    this.s1 += w * d;
    this.s2 += w * d * d;
    values.forEach((v, i) => {
      this.sv[i] += w * v;
      this.sd[i] += w * v * d;
    });
  }

  get here(): number[] {
    const { s0, s1, s2, sv, sd } = this;
    const det = s0 * s2 - s1 * s1;
    return det > 1e-9 * s0 * s0 ? sv.map((v, i) => (v * s2 - sd[i] * s1) / det) : sv.map(() => 0);
  }
}

/** What each frame is to be moved by, in pixels from the middle of the picture: by the wide bell and by the narrow one. */
function smooth(t: readonly number[], link: readonly (Motion | null)[]): [Motion[], Motion[]] {
  const lines = t.map((here, i) => {
    const two = [new Line(WIDE), new Line(NARROW)];
    const add = (d: number, m: Motion): void => {
      for (const line of two) line.add(d, [m.x, m.y, m.turn, Math.log(m.size)]);
    };
    add(0, NO_MOTION);
    for (const way of [-1, 1]) {
      let far = NO_MOTION;
      for (let k = i; ; k += way) {
        const step = way > 0 ? link[k + 1] : link[k];
        const next = k + way;
        if (!step || next < 0 || next >= t.length || Math.abs(t[next] - here) > REACH) break;
        far = after(far, way > 0 ? step : undone(step));
        if (Math.abs(far.turn) > OTHER || Math.abs(Math.log(far.size)) > OTHER) break;
        add(t[next] - here, far);
      }
    }
    return two.map((line): Motion => {
      const [x, y, turn, size] = line.here;
      return { x, y, turn, size: Math.exp(size) };
    });
  });
  return [lines.map((l) => l[0]), lines.map((l) => l[1])];
}

/** So much of `b` and the rest of `a`. */
const between = (a: SteadyFrame, b: SteadyFrame, k: number): SteadyFrame => {
  const at = (key: 'x' | 'y' | 'turn' | 'leanX' | 'leanY'): number => a[key] * (1 - k) + b[key] * k;
  return {
    ...{ t: a.t, x: at('x'), y: at('y'), turn: at('turn'), size: a.size ** (1 - k) * b.size ** k },
    ...{ leanX: at('leanX'), leanY: at('leanY') },
  };
};

/** How far one can go from `a` to `b` without a larger zoom than there is to be, 0 to 1. */
function roomFor(a: SteadyFrame, b: SteadyFrame, aspect: number): number {
  const fits = (k: number): boolean => zoomFor(between(a, b, k), aspect) <= STEADY_ZOOM - 0.004;
  if (fits(1)) return 1;
  let [lo, hi] = [0, 1];
  for (let n = 0; n < 12; n++) {
    const k = (lo + hi) / 2;
    if (fits(k)) lo = k;
    else hi = k;
  }
  return lo;
}

/**
 * From `least` towards `most`, frame by frame, as far as the zoom hides it. Where there is little room
 * the frames around have to do with less as well: it goes down to that and up again, since a picture that
 * is held at one frame and let go at the next jumps. Also says how far it went at each frame.
 */
function eased(least: SteadyFrame[], most: SteadyFrame[], aspect: number): [SteadyFrame[], number[]] {
  const room = most.map((f, i) => roomFor(least[i], f, aspect));
  if (room.every((k) => k === 1)) return [most, room];
  const around = (i: number, visit: (k: number) => void): void => {
    for (let k = i; k >= 0 && most[i].t - most[k].t <= EASE; k--) visit(k);
    for (let k = i + 1; k < most.length && most[k].t - most[i].t <= EASE; k++) visit(k);
  };
  const low = room.map((_, i) => {
    let m = 1;
    around(i, (k) => (m = Math.min(m, room[k])));
    return m;
  });
  const far = room.map((_, i) => {
    let [sum, n] = [0, 0];
    around(i, (k) => {
      sum += low[k];
      n++;
    });
    return sum / n;
  });
  return [most.map((f, i) => between(least[i], f, far[i])), far];
}

export async function steady(job: SteadyJob, film: Film, tell: Tell): Promise<Steadied> {
  const { from, to } = job;
  const seen = await see(film, from, to, (done) => tell(done * 0.99));
  const { t, w, h, told } = seen;
  const rows = job.rows ?? rowsOf(seen);
  const v = speeds(seen);
  const down = rows / h;
  const link = seen.link.map((m, i) => {
    const pairs = seen.agree[i];
    return m && rows && pairs ? upright(pairs, down, v[i - 1], v[i]) : m;
  });
  const [wide, narrow] = smooth(t, link).map((moves) =>
    moves.map((m, i): SteadyFrame => ({
      ...{ t: t[i], x: m.x / w, y: m.y / w, turn: m.turn, size: m.size },
      ...{ leanX: down * v[i].x, leanY: down * v[i].y },
    })),
  );
  const none = t.map((at): SteadyFrame => ({ t: at, x: 0, y: 0, turn: 0, size: 1, leanX: 0, leanY: 0 }));
  const [least, trembles] = eased(none, narrow, w / h);
  const [frames, sways] = eased(least, wide, w / h);
  // Only now are the frames around the stretch of no use any more.
  let first = 0;
  while (first + 1 < t.length && t[first + 1] <= from + 0.002) first++;
  let last = t.length;
  while (last > first + 1 && t[last - 1] > to + 0.002) last--;
  const cuts = t.filter((_, i) => i > first && i < last && !link[i]);
  const among = (is: (i: number) => boolean): number =>
    t.filter((_, i) => i >= first && i < last && is(i)).length / (last - first);
  tell(1);
  return {
    path: { from, to, rows, frames: frames.slice(first, last) },
    ...{ cuts, damaged: seen.broke ? t[t.length - 1] : null },
    blind: among((i) => !told[i]),
    held: among((i) => trembles[i] < 0.9 || sways[i] < 0.5),
  };
}
