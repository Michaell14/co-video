/**
 * What follows a thing in a video: a title, a picture, a mask or a hidden area that goes where the
 * thing goes.
 *
 * The engine looks where the thing is in each frame of the file (`tracker.ts`). That is a path through
 * the file, and what follows needs one through the film. Between the two lies the clip that was looked
 * at, with its place, its crop, its speed, its ramp, its direction and whatever moves it. So for each
 * frame of the timeline it is asked which frame of the file is seen there, and where the thing in it
 * lies in the film at that moment.
 *
 * The path is written as keyframes, few enough to be taken hold of afterwards: a new one only where a
 * straight line from the last would be off by more than can be seen.
 */
import { doubtPath, withSights, worthALook, type Sight } from './doubts';
import { isHiding } from './effects';
import { cutTransitionWindow } from './frame';
import { intoLayer, intoPicture, outOfPicture, pictureShape } from './hide';
import { animated, fxPath, maskPath } from './keyframes';
import { canMove, pictureBox } from './moves';
import { clipEnd, NEARLY, neighbors, sourceTimeAt } from './query';
import { fpsOf } from './time';
import type { Clip, Edit, ID, Keyframe, Project } from './types';
import { clamp } from './util';

/** Where the thing is in one frame of the file. The engine answers with these. */
export interface PathStep {
  /** Seconds from the beginning of the file. */
  t: number;
  /** Its middle, in shares of the picture as the file has it: before it is mirrored, cropped or placed. */
  x: number;
  y: number;
  /** How large it is beside the first frame that was looked at, and how it is turned from that, in degrees. */
  size: number;
  turn: number;
  /** Whether it was seen there, or the place was guessed. */
  sure: boolean;
}

/** What is to follow: a clip on top, the mask of a clip or of an adjustment layer, or a hidden area. */
export type FollowGoal =
  { kind: 'clip'; id: ID } | { kind: 'mask'; id: ID } | { kind: 'area'; id: ID; effectId: ID };

/** A box in the film: its middle and its size as shares of it. */
export interface FilmBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The same box in the picture of a file, turned as that lies in the film (degrees). */
export interface PictureBoxAt extends FilmBox {
  turn: number;
}

export interface FollowPathOptions {
  /** Whether it grows with the thing, and turns with it. A mask and a hidden area grow unless told not to. */
  size?: boolean;
  turn?: boolean;
  /** By how much the keyframes may be off, as a share of the width of the film. */
  error?: number;
}

/**
 * Why nothing can follow: the clip has no picture or no file of its own, the goal is not there, is on
 * a locked track, is the clip itself that is looked at, or the two are never seen together.
 */
export type NoFollow = 'no picture' | 'no goal' | 'locked' | 'itself' | 'apart' | 'nothing seen';

export interface FollowPlan {
  /** To be applied as one step. Empty when `why` says why. */
  edits: Edit[];
  why: NoFollow | null;
  /** The first frame of the timeline at which it follows, and the one after the last. */
  from: number;
  to: number;
  /** Stretches of the timeline in between in which its way is guessed: [from, to) each. They are marked on the clip. */
  guessed: { from: number; to: number }[];
  /** How many keyframes that took. */
  keyframes: number;
}

/** Two pixels in a film that is 1920 wide. What is looked at is about as exact as that. */
const ERROR = 0.0012;

type Point = [number, number];

/** Whether something can be followed in a clip: it has to show a video file of its own. */
export const canFollowIn = (p: Project, clip: Clip | undefined): boolean =>
  !!clip &&
  clip.type === 'video' &&
  !!clip.assetId &&
  !clip.seqId &&
  p.assets[clip.assetId]?.kind === 'video';

const goalClip = (p: Project, goal: FollowGoal): Clip | null => {
  const c = p.clips[goal.id];
  if (!c) return null;
  if (goal.kind === 'area') return c.effects.some((e) => e.id === goal.effectId && isHiding(e)) ? c : null;
  if (goal.kind === 'mask') return c.mask && (canMove(c) || c.type === 'adjustment') ? c : null;
  return c.type === 'audio' || c.type === 'adjustment' ? null : c;
};

/** Why nothing can follow, or null, before anything is looked at. */
export function mayFollow(p: Project, id: ID, goal: FollowGoal): NoFollow | null {
  const clip = p.clips[id];
  if (!canFollowIn(p, clip)) return 'no picture';
  const c = goalClip(p, goal);
  if (!c) return 'no goal';
  if (goal.kind === 'clip' && goal.id === id) return 'itself';
  if (p.tracks[c.trackId]?.locked) return 'locked';
  return Math.max(c.start, clip.start) < Math.min(clipEnd(c), clipEnd(clip)) ? null : 'apart';
}

/** What covers something in its own clip follows it so many seconds beyond the ends of the clip as well. */
const SPARE = 1;

/**
 * The frames over which `goal` is to follow something in the clip `id`: while both are there. A hidden
 * area or a mask of the clip itself goes on for a while before and after it, since a transition shows more
 * of the clip than lies on the timeline, and so does a clip that is made longer later on. What it covers
 * would come out from under it there.
 */
function followSpan(p: Project, clip: Clip, c: Clip, goal: FollowGoal | null) {
  const first = Math.max(c.start, clip.start);
  const last = Math.min(clipEnd(c), clipEnd(clip)) - 1;
  if (c !== clip || !goal || goal.kind === 'clip') return { first, last, head: first, tail: last };
  const { prev, next } = neighbors(p, clip);
  const over = Math.round(SPARE * fpsOf(p.settings));
  return {
    first,
    last,
    head: first - Math.max(over, (prev && cutTransitionWindow(prev, clip)?.duration) ?? 0),
    tail: last + Math.max(over, (next && cutTransitionWindow(clip, next)?.duration) ?? 0),
  };
}

/**
 * The part of the file that has to be looked at, in its own seconds, and the moment in it that is seen
 * at `frame`: what the clip `id` shows while the goal is there to follow, and not before the frame
 * `since` of the timeline.
 */
export function followStretch(
  p: Project,
  id: ID,
  goal: FollowGoal | null,
  frame: number,
  since = -Infinity,
): { at: number; from: number; to: number } | null {
  const clip = p.clips[id];
  if (!clip) return null;
  const c = goal ? p.clips[goal.id] : clip;
  if (!c) return null;
  const span = followSpan(p, clip, c, goal);
  const from = Math.min(since, frame);
  const first = Math.max(span.first, from);
  const { last } = span;
  if (last < first) return null;
  const end = p.assets[clip.assetId ?? '']?.duration || Infinity;
  const seen = (f: number): number => clamp(sourceTimeAt(clip, f - clip.start, p), 0, end);
  const [a, b] = [seen(from > span.first ? first : span.head), seen(span.tail)];
  return { at: seen(clamp(frame, first, last)), from: Math.min(a, b), to: Math.max(a, b) };
}

/** A box that lies in the film as `box` at `frame`, as the engine wants it: in the picture of the file. */
export function boxInPicture(p: Project, id: ID, frame: number, box: FilmBox): PictureBoxAt | null {
  const clip = p.clips[id];
  if (!clip) return null;
  const { width: W, height: H } = p.settings;
  const shape = pictureShape(p, clip);
  const into = (x: number, y: number): Point => {
    const [u, v] = intoPicture(p, clip, frame, [x, y]);
    return [u * shape.w, v * shape.h];
  };
  const [cx, cy] = into(box.x, box.y);
  const [ax, ay] = into(box.x + box.w / 2, box.y);
  const [bx, by] = into(box.x, box.y + box.h / 2);
  let turn = Math.atan2(ay - cy, ax - cx);
  // Of a box it is all the same which of its sides is called the right one.
  if (turn > Math.PI / 2) turn -= Math.PI;
  else if (turn <= -Math.PI / 2) turn += Math.PI;
  if (!(W > 0 && H > 0)) return null;
  return {
    x: cx / shape.w,
    y: cy / shape.h,
    w: (2 * Math.hypot(ax - cx, ay - cy)) / shape.w,
    h: (2 * Math.hypot(bx - cx, by - cy)) / shape.h,
    turn: (turn * 180) / Math.PI,
  };
}

/**
 * The last frame before `frame` at which something says already where the goal is: up to there a path
 * that is gone on with is there. Null when there is none.
 */
export function followedUntil(p: Project, goal: FollowGoal, frame: number): number | null {
  const c = p.clips[goal.id];
  const path = goal.kind === 'clip' ? 'x' : goal.kind === 'mask' ? maskPath('x') : fxPath(goal.effectId, 'x');
  const before = (c?.keyframes[path] ?? []).filter((k) => c.start + k.t < frame);
  return before.length > 1 ? c.start + before[before.length - 1].t : null;
}

/** Where a goal is as it is now, as a box in the film: what is followed when nobody draws another one. */
export function boxOfGoal(p: Project, goal: FollowGoal, frame: number): FilmBox | null {
  const c = goalClip(p, goal);
  if (!c || goal.kind === 'clip') return null;
  const { x, y, w, h, turn, space } = stateOf(p, c, goal, frame);
  const { width: W, height: H } = p.settings;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const far = (ax: number, ay: number): Point => {
    const px = x + (cos * ax * w) / 2 - (sin * ay * h) / 2;
    const py = y + (sin * ax * w) / 2 + (cos * ay * h) / 2;
    const [fx, fy] = space.out([px, py]);
    return [fx * W, fy * H];
  };
  const [m, r, b] = [far(0, 0), far(1, 0), far(0, 1)];
  return {
    x: m[0] / W,
    y: m[1] / H,
    w: (2 * Math.hypot(r[0] - m[0], r[1] - m[1])) / W,
    h: (2 * Math.hypot(b[0] - m[0], b[1] - m[1])) / H,
  };
}

/** What the place of a goal is counted in, in pixels of whatever it is a share of. */
interface Space {
  w: number;
  h: number;
  /** From the film (shares) into it (pixels), and back. */
  into: (at: Point) => Point;
  out: (at: Point) => Point;
}

function spaceOf(p: Project, c: Clip, goal: FollowGoal, frame: number): Space {
  if (goal.kind === 'area') {
    const { w, h } = pictureShape(p, c);
    return {
      w,
      h,
      into: (at) => scaled(intoPicture(p, c, frame, at), w, h),
      out: ([x, y]) => outOfPicture(p, c, frame, [x / w, y / h]),
    };
  }
  if (goal.kind === 'mask' && canMove(c)) {
    const { w, h } = pictureBox(p, c);
    const flip = ([u, v]: Point): Point => [c.flipH ? 1 - u : u, c.flipV ? 1 - v : v];
    return {
      w,
      h,
      into: (at) => scaled(intoLayer(p, c, frame, at), w, h),
      out: ([x, y]) => outOfPicture(p, c, frame, flip([x / w, y / h])),
    };
  }
  const { width: w, height: h } = p.settings;
  return { w, h, into: (at) => scaled(at, w, h), out: ([x, y]) => [x / w, y / h] };
}
const scaled = ([x, y]: Point, w: number, h: number): Point => [x * w, y * h];

const DEG = Math.PI / 180;

/** Where the goal is at `frame`, in pixels of its own space. Of a clip it is the point it turns round. */
function stateOf(p: Project, c: Clip, goal: FollowGoal, frame: number) {
  const t = frame - c.start;
  const space = spaceOf(p, c, goal, frame);
  if (goal.kind === 'clip')
    return {
      space,
      x: (0.5 + animated(c, 'x', t, c.x)) * space.w,
      y: (0.5 + animated(c, 'y', t, c.y)) * space.h,
      w: animated(c, 'scaleX', t, c.scaleX),
      h: animated(c, 'scaleY', t, c.scaleY),
      turn: animated(c, 'rotation', t, c.rotation) * DEG,
    };
  const at = (path: string, own: unknown, otherwise: number): number =>
    animated(c, path, t, typeof own === 'number' ? own : otherwise);
  const fx = goal.kind === 'area' ? c.effects.find((e) => e.id === goal.effectId) : undefined;
  const read = (key: 'x' | 'y' | 'w' | 'h', otherwise: number): number =>
    goal.kind === 'area'
      ? at(fxPath(goal.effectId, key), fx?.params[key], otherwise)
      : at(maskPath(key), c.mask?.[key], otherwise);
  const turn =
    goal.kind === 'area'
      ? at(fxPath(goal.effectId, 'turn'), fx?.params.turn, 0)
      : at(maskPath('rotation'), c.mask?.rotation, 0);
  return {
    space,
    x: read('x', 0.5) * space.w,
    y: read('y', 0.5) * space.h,
    w: read('w', 0.25) * space.w,
    h: read('h', 0.4) * space.h,
    turn: turn * DEG,
  };
}

/**
 * The path without guesses: between two places where the thing was seen it goes straight from one to the
 * other. What was guessed after it was seen last leads nowhere, and is left out.
 */
function seenPath(steps: readonly PathStep[]): PathStep[] {
  const sure = steps.filter((s) => s.sure);
  if (!sure.length) return [];
  const out: PathStep[] = [];
  let i = 0;
  for (const s of steps) {
    if (s.t < sure[0].t || s.t > sure[sure.length - 1].t) continue;
    if (s.sure) {
      out.push(s);
      i++;
      continue;
    }
    const [a, b] = [sure[i - 1], sure[i]];
    const u = (s.t - a.t) / (b.t - a.t);
    const mix = (x: number, y: number): number => x + (y - x) * u;
    out.push({
      ...s,
      x: mix(a.x, b.x),
      y: mix(a.y, b.y),
      size: mix(a.size, b.size),
      turn: mix(a.turn, b.turn),
    });
  }
  return out;
}

/**
 * Where the thing is at each frame of the timeline from `first` to `last`, in the path `steps`. A frame
 * shows the last one of the file that has begun by then. Where it stands for three frames and longer,
 * in slow motion, the path of what is `evenly` to follow goes on from one to the next: a title would jerk
 * otherwise. What covers the thing or is cut out round it has to stand while the picture does.
 */
function stepsAt(
  p: Project,
  clip: Clip,
  steps: readonly PathStep[],
  first: number,
  last: number,
  evenly: boolean,
) {
  const out: { frame: number; step: PathStep }[] = [];
  // The last one is seen for as long as the one before it was.
  const n = steps.length;
  const end = steps[n - 1].t + (n > 1 ? steps[n - 1].t - steps[n - 2].t : 1 / 30);
  const index: number[] = [];
  for (let frame = first; frame <= last; frame++) {
    const t = sourceTimeAt(clip, frame - clip.start, p) + NEARLY;
    if (t < steps[0].t || t >= end) continue;
    let lo = 0;
    let hi = steps.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (steps[mid].t <= t) lo = mid;
      else hi = mid;
    }
    out.push({ frame, step: steps[lo] });
    index.push(lo);
  }
  for (let i = 0; evenly && i < out.length;) {
    let j = i;
    while (j < out.length && index[j] === index[i]) j++;
    if (j - i >= 3 && j < out.length) {
      const [a, b] = [steps[index[i]], steps[index[j]]];
      for (let k = i + 1; k < j; k++) {
        const u = (k - i) / (j - i);
        const mix = (x: number, y: number): number => x + (y - x) * u;
        out[k] = {
          frame: out[k].frame,
          step: {
            ...a,
            x: mix(a.x, b.x),
            y: mix(a.y, b.y),
            size: mix(a.size, b.size),
            turn: mix(a.turn, b.turn),
          },
        };
      }
    }
    i = j;
  }
  return out;
}

/** One frame of what is to be written, each value with what a difference of one in it comes to in the film. */
interface Row {
  t: number;
  v: number[];
}

/**
 * Keyframes for `rows`: at none of them any value is off by more than `most`, with `weight` for what a
 * value counts. All values get theirs at the same moments, so that they are taken hold of as one.
 */
export function thinned(rows: readonly Row[], weight: readonly number[], most: number): Row[] {
  if (rows.length < 3) return [...rows];
  // The fewest there can be when they are chosen among the frames themselves: for each frame the least
  // number it takes to get there. From one frame on, every frame that is passed leaves the line less
  // room above and below, and once there is none left no line from there goes any further.
  const cost = new Float64Array(rows.length).fill(Infinity);
  const from = new Int32Array(rows.length);
  const low = new Float64Array(weight.length);
  const high = new Float64Array(weight.length);
  cost[0] = 0;
  for (let i = 0; i < rows.length - 1; i++) {
    low.fill(-Infinity);
    high.fill(Infinity);
    const a = rows[i];
    let open = true;
    for (let j = i + 1; j < rows.length && open; j++) {
      const dt = rows[j].t - a.t;
      let fits = true;
      for (let k = 0; k < weight.length; k++) {
        if (!weight[k]) continue;
        const slope = (rows[j].v[k] - a.v[k]) / dt;
        if (slope < low[k] - 1e-12 || slope > high[k] + 1e-12) fits = false;
        const room = most / weight[k] / dt;
        low[k] = Math.max(low[k], slope - room);
        high[k] = Math.min(high[k], slope + room);
        if (low[k] > high[k]) open = false;
      }
      if (fits && cost[i] + 1 < cost[j]) {
        cost[j] = cost[i] + 1;
        from[j] = i;
      }
    }
  }
  const out: Row[] = [];
  for (let j = rows.length - 1; ; j = from[j]) {
    out.push(rows[j]);
    if (j === 0) break;
  }
  return out.reverse();
}

/**
 * Has `goal` follow the thing whose path through the file of the clip `id` is `steps`. Where the goal
 * lies at `frame` beside the thing, there it stays beside it, also when it is moved by hand first: so a
 * path that was lost is gone on with from another frame, and what was there before that stays.
 */
export function followPath(
  p: Project,
  id: ID,
  steps: readonly PathStep[],
  goal: FollowGoal,
  frame: number,
  opts: FollowPathOptions = {},
): FollowPlan {
  const nothing = (why: NoFollow): FollowPlan => ({
    ...{ edits: [], why, from: 0, to: 0, guessed: [], keyframes: 0 },
  });
  const no = mayFollow(p, id, goal);
  if (no) return nothing(no);
  const clip = p.clips[id];
  const c = p.clips[goal.id];
  const grows = opts.size ?? goal.kind !== 'clip';
  const turns = opts.turn ?? false;
  const path = seenPath(steps);
  const { first, last, head, tail } = followSpan(p, clip, c, goal);
  const at = path.length ? stepsAt(p, clip, path, head, tail, goal.kind === 'clip') : [];
  const shown = at.filter((s) => s.frame >= first && s.frame <= last);
  if (!shown.length) return nothing('nothing seen');

  const shape = pictureShape(p, clip);
  // The thing as a point with a hand of a clock: how long that is says how large it is, and where it
  // points how it is turned. Both go through everything that lies between the file and the goal.
  const HAND = 0.1 * shape.w;
  const seen = (f: number, s: PathStep) => {
    const space = spaceOf(p, c, goal, f);
    const turn = s.turn * DEG;
    const [hx, hy] = [Math.cos(turn) * HAND * s.size, Math.sin(turn) * HAND * s.size];
    const [x, y] = space.into(outOfPicture(p, clip, f, [s.x, s.y]));
    const [ex, ey] = space.into(outOfPicture(p, clip, f, [s.x + hx / shape.w, s.y + hy / shape.h]));
    return { space, x, y, long: Math.hypot(ex - x, ey - y), turn: Math.atan2(ey - y, ex - x) };
  };
  const nearest = at.reduce((a, b) => (Math.abs(b.frame - frame) < Math.abs(a.frame - frame) ? b : a));
  // What lies in the picture of the clip itself lies there at `frame` too when the clip shows that no longer.
  const from = (c === clip && stepsAt(p, clip, path, frame, frame, false)[0]) || nearest;
  const then = seen(from.frame, from.step);
  const own = stateOf(p, c, goal, from.frame);
  const { width: W } = p.settings;
  const [bx, by] = [own.x - then.x, own.y - then.y];

  const rows: Row[] = [];
  let round = 0;
  let before: number | null = null;
  // The first frame from which the turn is counted lies in the middle, and it goes both ways from there.
  for (const { frame: f, step } of at) {
    const now = seen(f, step);
    // An angle comes back to where it was after a whole turn. The thing does not turn back for that.
    if (before !== null) round += Math.round((before - now.turn) / (2 * Math.PI)) * 2 * Math.PI;
    before = now.turn;
    const k = grows && then.long > 0 ? now.long / then.long : 1;
    const turn = turns ? now.turn + round - then.turn : 0;
    const [cos, sin] = [Math.cos(turn) * k, Math.sin(turn) * k];
    const x = now.x + cos * bx - sin * by;
    const y = now.y + sin * bx + cos * by;
    const { w, h } = now.space;
    rows.push({
      t: f - c.start,
      v:
        goal.kind === 'clip'
          ? [x / w - 0.5, y / h - 0.5, own.w * k, own.h * k, (own.turn + turn) / DEG]
          : [x / w, y / h, (own.w * k) / w, (own.h * k) / h, (own.turn + turn) / DEG],
    });
  }
  const here = rows[at.indexOf(nearest)].v[4];
  const whole = Math.round((here - own.turn / DEG) / 360) * 360;
  if (whole) for (const r of rows) r.v[4] -= whole;

  // What each value comes to in the film: a step of the middle, the half of a side, the end of a turn.
  const { w, h } = then.space;
  const reach = goal.kind === 'clip' ? 0.15 * W : Math.max(own.w, own.h) / 2;
  const across = filmPerPixel(p, c, goal, from.frame) / W;
  const weight =
    goal.kind === 'clip'
      ? [1, h / W, (0.15 / Math.max(0.01, own.w)) * (grows ? 1 : 0), 0, (turns ? 1 : 0) * DEG * (reach / W)]
      : [w * across, h * across, (w * across) / 2, (h * across) / 2, (turns ? 1 : 0) * DEG * reach * across];
  const knots = thinned(rows, weight, opts.error ?? ERROR);

  const paths =
    goal.kind === 'clip'
      ? ['x', 'y', 'scaleX', 'scaleY', 'rotation']
      : goal.kind === 'mask'
        ? (['x', 'y', 'w', 'h', 'rotation'] as const).map(maskPath)
        : ['x', 'y', 'w', 'h', 'turn'].map((key) => fxPath(goal.effectId, key));
  const written = [true, true, grows, grows, turns];
  const keyframes = { ...c.keyframes };
  const [a, b] = [rows[0].t, rows[rows.length - 1].t];
  paths.forEach((key, k) => {
    if (!written[k]) return;
    const kfs: Keyframe[] = knots.map((r) => ({ t: r.t, v: limited(goal, k, r.v[k]), e: 'linear' }));
    const stay = (c.keyframes[key] ?? []).filter((q) => q.t < a || q.t > b);
    keyframes[key] = [...stay, ...kfs].sort((q, r) => q.t - r.t);
  });
  // Which of these frames are to be looked at, and that nothing follows in the ones around them. What was
  // moved there before, by hand or by following, is not touched and not doubted.
  const found = new Array<Sight>(b - a + 1).fill(2);
  for (const { frame: f, step } of at) found[f - c.start - a] = step.sure ? 0 : 1;
  const sights = worthALook(found);
  const guessed: FollowPlan['guessed'] = [];
  for (let f = shown[0].frame; f <= shown[shown.length - 1].frame; f++) {
    if (sights[f - c.start - a] !== 1) continue;
    const before = guessed.at(-1);
    if (before?.to === f) before.to++;
    else guessed.push({ from: f, to: f + 1 });
  }
  const moved = (there: (t: number) => boolean): boolean =>
    (c.keyframes[paths[0]] ?? []).filter((q) => there(q.t)).length > 1;
  const [early, late] = c === clip ? [-Infinity, Infinity] : [first - c.start, last + 1 - c.start];
  const doubts = withSights(c.keyframes[doubtPath(goal)], a, sights, {
    from: moved((t) => t < a) ? a : early,
    to: moved((t) => t > b) ? b + 1 : late,
  });
  if (doubts.some((k) => k.v > 0)) keyframes[doubtPath(goal)] = doubts;
  else delete keyframes[doubtPath(goal)];
  return {
    edits: [{ op: 'updateClip', id: goal.id, patch: { keyframes } }],
    why: null,
    from: shown[0].frame,
    to: shown[shown.length - 1].frame + 1,
    guessed,
    keyframes: knots.length,
  };
}

/** A side of a mask or of a hidden area is a share of the picture, and none is larger than that. */
const limited = (goal: FollowGoal, k: number, v: number): number =>
  goal.kind !== 'clip' && (k === 2 || k === 3) ? clamp(v, 0.005, goal.kind === 'mask' ? 2 : 1) : v;

/** How many pixels of the film one of the space of the goal is, at `frame`. */
function filmPerPixel(p: Project, c: Clip, goal: FollowGoal, frame: number): number {
  const space = spaceOf(p, c, goal, frame);
  const { width: W, height: H } = p.settings;
  const [ax, ay] = space.out([space.w / 2, space.h / 2]);
  const [bx, by] = space.out([space.w / 2 + 10, space.h / 2]);
  return Math.hypot((bx - ax) * W, (by - ay) * H) / 10;
}
