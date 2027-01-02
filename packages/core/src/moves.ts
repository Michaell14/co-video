/**
 * Moves of the picture: into a place and back out, slowly over a still, and several pictures on one
 * screen. All of it is written with what every clip has anyway (place, size, crop and their
 * keyframes), so whatever is made here can be changed by hand afterwards.
 *
 * Every function takes the project and gives back the edits, what they do and to which clips, and
 * what could not be done. None of them writes anything.
 */
import { EASING_BEZIERS, animated, cubicBezier, evalKeyframes } from './keyframes';
import { cutTransitionWindow } from './frame';
import { findFreeTrack, freeForFilmSound, nextOrder } from './ops';
import { clipEnd, clipsOnTrack, neighbors, isRegionFree, linkedIds, tracksOf } from './query';
import { trackFor } from './sequences';
import { applyEdits } from './store';
import { fpsOf } from './time';
import type { Clip, Easing, Edit, ID, Keyframe, Project, Track } from './types';
import { clamp } from './util';

// ──────────────────────────────────────────────────────── how a clip lies ──

/** The place and the size of a clip's picture, as the clip has them. */
export interface Pose {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
}

/** What a move is written on. */
export const MOVE_PATHS = ['x', 'y', 'scaleX', 'scaleY'] as const;

const ARRANGED_PATHS = [...MOVE_PATHS, 'rotation', 'cropL', 'cropT', 'cropR', 'cropB'] as const;

/** Whether a clip has a picture that can be moved: a film, a picture or a compound clip. */
export const canMove = (c: Clip): boolean => c.type === 'video' || c.type === 'image';

/** What of a picture is seen and how it is turned. Shares of the picture, and radians. */
interface View {
  left: number;
  top: number;
  right: number;
  bottom: number;
  turn: number;
}

/** What a clip's place is counted in: the film, the picture before it is scaled, and where it is held. */
interface Stage {
  filmW: number;
  filmH: number;
  boxW: number;
  boxH: number;
  anchorX: number;
  anchorY: number;
}

/** The size a clip's picture has in its file, in pixels. A compound clip is as large as the film. */
function pictureSize(p: Project, clip: Clip): { w: number; h: number } {
  const asset = clip.assetId ? p.assets[clip.assetId] : undefined;
  if (asset && asset.width > 0 && asset.height > 0) return { w: asset.width, h: asset.height };
  return { w: p.settings.width, h: p.settings.height };
}

/**
 * How large the picture of a film or a still lies in the film before the clip's own size, in pixels
 * of the film. The compositor reckons with the same (`layoutLayer` in the engine).
 */
export function pictureBox(p: Project, clip: Clip): { w: number; h: number } {
  const { width: W, height: H } = p.settings;
  const { w, h } = pictureSize(p, clip);
  if (clip.fit === 'stretch') return { w: W, h: H };
  if (clip.fit === 'none') return { w, h };
  const k = clip.fit === 'cover' ? Math.max(W / w, H / h) : Math.min(W / w, H / h);
  return { w: w * k, h: h * k };
}

function stageOf(p: Project, clip: Clip): Stage {
  const box = pictureBox(p, clip);
  return {
    filmW: p.settings.width,
    filmH: p.settings.height,
    boxW: box.w,
    boxH: box.h,
    anchorX: clip.anchorX,
    anchorY: clip.anchorY,
  };
}

/** The place and size of a clip at its own frame `t`. */
export const poseAt = (clip: Clip, t: number): Pose => ({
  x: animated(clip, 'x', t, clip.x),
  y: animated(clip, 'y', t, clip.y),
  scaleX: animated(clip, 'scaleX', t, clip.scaleX),
  scaleY: animated(clip, 'scaleY', t, clip.scaleY),
});

/** How a clip lies when nothing moves it. Keyframes do not touch these values, so a way back leads here. */
const restOf = (clip: Clip): Pose => ({ x: clip.x, y: clip.y, scaleX: clip.scaleX, scaleY: clip.scaleY });

const samePose = (a: Pose, b: Pose): boolean => MOVE_PATHS.every((k) => Math.abs(a[k] - b[k]) < 1e-9);

const DEG = Math.PI / 180;

function viewAt(clip: Clip, t: number): View {
  return {
    left: animated(clip, 'cropL', t, clip.cropL),
    top: animated(clip, 'cropT', t, clip.cropT),
    right: 1 - animated(clip, 'cropR', t, clip.cropR),
    bottom: 1 - animated(clip, 'cropB', t, clip.cropB),
    turn: animated(clip, 'rotation', t, clip.rotation) * DEG,
  };
}

type Point = [number, number];

const turned = ([x, y]: Point, by: number): Point => [
  Math.cos(by) * x - Math.sin(by) * y,
  Math.sin(by) * x + Math.cos(by) * y,
];

/** Where the point is that the picture is held at, in pixels of the film. */
const pivotOf = (s: Stage, a: Pose): Point => [
  s.filmW / 2 + a.x * s.filmW + (s.anchorX - 0.5) * s.boxW,
  s.filmH / 2 + a.y * s.filmH + (s.anchorY - 0.5) * s.boxH,
];

const atPivot = (s: Stage, [px, py]: Point, scaleX: number, scaleY: number): Pose => ({
  x: tidy((px - s.filmW / 2 - (s.anchorX - 0.5) * s.boxW) / s.filmW),
  y: tidy((py - s.filmH / 2 - (s.anchorY - 0.5) * s.boxH) / s.filmH),
  scaleX,
  scaleY,
});

/** Nought where only the arithmetic left something, so that a place in the middle reads as one. */
const tidy = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);

/** The point of the picture (0…1 in both directions) that lies at `at`, in pixels of the film. */
function under(s: Stage, a: Pose, turn: number, at: Point): Point {
  const pivot = pivotOf(s, a);
  const [x, y] = turned([at[0] - pivot[0], at[1] - pivot[1]], -turn);
  return [s.anchorX + x / (s.boxW * a.scaleX), s.anchorY + y / (s.boxH * a.scaleY)];
}

/** The pose of that size which puts the point `of` of the picture at `at`. */
function holding(s: Stage, of: Point, at: Point, turn: number, scaleX: number, scaleY: number): Pose {
  const [x, y] = turned([(of[0] - s.anchorX) * s.boxW * scaleX, (of[1] - s.anchorY) * s.boxH * scaleY], turn);
  return atPivot(s, [at[0] - x, at[1] - y], scaleX, scaleY);
}

/** `a` made `k` times as large, with the point of the film `at` staying where it is. */
const scaled = (s: Stage, a: Pose, turn: number, k: number, at: Point): Pose =>
  holding(s, under(s, a, turn, at), at, turn, a.scaleX * k, a.scaleY * k);

/**
 * How far the frame of the film reaches along the sides of a turned picture, in pixels. The picture
 * fills the film when it reaches at least as far, on both sides of each of the two.
 */
const reach = (s: Stage, turn: number): Point => {
  const c = Math.abs(Math.cos(turn));
  const n = Math.abs(Math.sin(turn));
  // A quarter turn is not exactly one in floating point, and must not ask for a pixel more.
  const cos = c < 1e-12 ? 0 : c;
  const sin = n < 1e-12 ? 0 : n;
  return [s.filmW * cos + s.filmH * sin, s.filmW * sin + s.filmH * cos];
};

/** How much larger a picture has to be to fill the film and `spare` more along its sides. 1 when it does. */
function lacking(s: Stage, a: Pose, v: View, spare: Point = [0, 0]): number {
  const [w, h] = reach(s, v.turn);
  const across = (v.right - v.left) * s.boxW * a.scaleX;
  const down = (v.bottom - v.top) * s.boxH * a.scaleY;
  if (!(across > 0) || !(down > 0)) return 1;
  const k = Math.max((w + spare[0]) / across, (h + spare[1]) / down);
  return k > 1 + 1e-9 ? k : 1;
}

/**
 * `a` moved so that no edge of the picture is inside the film. Along a side the picture is too short
 * for, it lies in the middle.
 */
function inside(s: Stage, a: Pose, v: View, spare: Point = [0, 0]): Pose {
  const span = reach(s, v.turn);
  const pivot = pivotOf(s, a);
  const middle = turned([s.filmW / 2 - pivot[0], s.filmH / 2 - pivot[1]], -v.turn);
  const along = (at: number, from: number, to: number, needs: number): number => {
    const lo = from + needs / 2;
    const hi = to - needs / 2;
    return lo > hi ? (from + to) / 2 : clamp(at, lo, hi);
  };
  const w = s.boxW * a.scaleX;
  const h = s.boxH * a.scaleY;
  const [mx, my] = middle;
  const x = along(mx, (v.left - s.anchorX) * w, (v.right - s.anchorX) * w, span[0] + spare[0]);
  const y = along(my, (v.top - s.anchorY) * h, (v.bottom - s.anchorY) * h, span[1] + spare[1]);
  if (x === mx && y === my) return a;
  const back = turned([x, y], v.turn);
  return atPivot(s, [s.filmW / 2 - back[0], s.filmH / 2 - back[1]], a.scaleX, a.scaleY);
}

/** Whether a picture that lies like this fills the film, to a thousandth of a pixel. */
function fills(s: Stage, a: Pose, v: View): boolean {
  const span = reach(s, v.turn);
  const pivot = pivotOf(s, a);
  const [x, y] = turned([s.filmW / 2 - pivot[0], s.filmH / 2 - pivot[1]], -v.turn);
  const w = s.boxW * a.scaleX;
  const h = s.boxH * a.scaleY;
  const near = 1e-3;
  return (
    (v.left - s.anchorX) * w <= x - span[0] / 2 + near &&
    (v.right - s.anchorX) * w >= x + span[0] / 2 - near &&
    (v.top - s.anchorY) * h <= y - span[1] / 2 + near &&
    (v.bottom - s.anchorY) * h >= y + span[1] / 2 - near
  );
}

/** Whether the picture of a clip fills the film at the frame `frame` of the timeline. */
export function fillsFilm(p: Project, clip: Clip, frame: number): boolean {
  const t = frame - clip.start;
  return fills(stageOf(p, clip), poseAt(clip, t), viewAt(clip, t));
}

/**
 * How many pixels of the film one pixel of the file covers at the frame `frame`, along a side: 1 when
 * each has its own, 2 when a zoom has made every pixel two wide. Up to 1 a picture is as sharp as
 * its file, and past `SOFT` one sees that it is not.
 */
export function enlargedAt(p: Project, clip: Clip, frame: number): number {
  return enlarged(p, clip, poseAt(clip, frame - clip.start));
}

/** From this many pixels of the film for one of the file on, a picture is visibly soft. */
export const SOFT = 2;

function enlarged(p: Project, clip: Clip, a: Pose): number {
  const box = pictureBox(p, clip);
  const file = pictureSize(p, clip);
  return Math.max((box.w * Math.abs(a.scaleX)) / file.w, (box.h * Math.abs(a.scaleY)) / file.h);
}

// ────────────────────────────────────────────────────────── writing a move ──

/** Why a clip was left as it is. */
export type LeftBecause = 'locked' | 'no picture' | 'too short' | 'nothing to do';

export interface Left {
  id: ID;
  why: LeftBecause;
}

export interface MoveResult {
  /** To be applied as one step. Empty when there is nothing to do. */
  edits: Edit[];
  /** The clips that move now. */
  changed: ID[];
  /** Those among them that moved before, and whose moves gave way to the new one. */
  replaced: ID[];
  /** Clips that were asked for and are as they were. */
  left: Left[];
  /** The most that a picture is enlarged at any time of its move (see `enlargedAt`). */
  enlarged: number;
  /** Clips of which an edge can be seen inside the film while they move, because they are smaller than it. */
  edges: ID[];
}

const nothing = (left: Left[] = []): MoveResult => ({
  edits: [],
  changed: [],
  replaced: [],
  left,
  enlarged: 0,
  edges: [],
});

/** An easing cut in two at `at` (0…1): what goes on as it did when a keyframe is put between two others. */
export function cutEasing(e: Easing, at: number): [Easing, Easing] {
  if (typeof e === 'string' && (e === 'linear' || e === 'hold')) return [e, e];
  const curve = typeof e === 'string' ? EASING_BEZIERS[e] : e;
  if (!curve) return ['linear', 'linear'];
  const [x1, y1, x2, y2] = curve;
  if (at <= 0) return ['linear', e];
  if (at >= 1) return [e, 'linear'];
  // Where along the curve that moment is. Time on it is itself a curve, the one without the values.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const past = 3 * (1 - mid) * (1 - mid) * mid * x1 + 3 * (1 - mid) * mid * mid * x2 + mid ** 3;
    if (past < at) lo = mid;
    else hi = mid;
  }
  const s = (lo + hi) / 2;
  const mix = (a: Point, b: Point): Point => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
  const p1: Point = [x1, y1];
  const p2: Point = [x2, y2];
  const a = mix([0, 0], p1);
  const b = mix(p1, p2);
  const c = mix(p2, [1, 1]);
  const ab = mix(a, b);
  const bc = mix(b, c);
  const m = mix(ab, bc);
  const share = (v: number): number => clamp(v, 0, 1);
  const first: Easing =
    Math.abs(m[1]) < 1e-9 ? 'linear' : [share(a[0] / m[0]), a[1] / m[1], share(ab[0] / m[0]), ab[1] / m[1]];
  const rest = 1 - m[1];
  const second: Easing =
    Math.abs(rest) < 1e-9
      ? 'linear'
      : [
          share((bc[0] - m[0]) / (1 - m[0])),
          (bc[1] - m[1]) / rest,
          share((c[0] - m[0]) / (1 - m[0])),
          (c[1] - m[1]) / rest,
        ];
  return [first, second];
}

/** The keyframes of a path before `t`, with one at `t` itself that changes nothing of what was before. */
function upTo(kfs: readonly Keyframe[], t: number, value: number, e: Easing): Keyframe[] {
  const before = kfs.filter((k) => k.t < t);
  const next = kfs.find((k) => k.t >= t);
  const last = before.at(-1);
  if (last && next && next.t > t)
    before[before.length - 1] = { ...last, e: cutEasing(last.e, (t - last.t) / (next.t - last.t))[0] };
  return [...before, { t, v: value, e }];
}

/** Every frame of the clip at which one of the paths a move is written on has a keyframe, in order. */
function stops(clip: Clip): number[] {
  const all = new Set<number>();
  for (const path of MOVE_PATHS) for (const k of clip.keyframes[path] ?? []) all.add(k.t);
  return [...all].sort((a, b) => a - b);
}

/** The stretches of a clip in which its picture is moved, counted in its own frames. */
export function movesOf(clip: Clip): { from: number; to: number }[] {
  const at = stops(clip);
  const out: { from: number; to: number }[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    const [from, to] = [at[i], at[i + 1]];
    const a = poseAt(clip, from);
    if (!samePose(a, poseAt(clip, to)) || !samePose(a, poseAt(clip, (from + to) / 2))) out.push({ from, to });
  }
  return out;
}

/** Whether any of a clip that is seen moves already: what somebody is asked about before a move goes over it. */
export const movesAlready = (clip: Clip): boolean =>
  movesOf(clip).some((m) => m.to > 0 && m.from < clip.duration - 1);

/** A move of 0.6 s: quick enough to lead the eye, slow enough for it to follow. */
export const ZOOM_SECONDS = 0.6;

/** The easing of a move that begins and ends at rest. */
const REST_TO_REST: Easing = 'easeInOut';

/** A way from where the picture is at `t0` to `to` at `t1`, in the frames of the clip `clip`. */
interface Way {
  clip: Clip;
  t0: number;
  t1: number;
  to: Pose;
}

/**
 * The keyframes of `piece` when the picture goes that way and stays at its end until the next move
 * begins that the piece has already. That one then sets out from there. What was before the way is as
 * it was. `piece` is the clip of the way itself or one after it, which begins `by` frames later: it
 * gets the same keyframes, counted from its own beginning, as the pieces of a clip have them that is
 * cut after it was moved.
 *
 * A way that takes over from another move while that is under way goes on with its speed, as far as
 * `carry` allows: the most by which its beginning may be steeper than the way as a whole.
 */
function withWay(way: Way, piece: Clip, by: number, carry: number): Record<string, Keyframe[]> {
  const { clip, t0, t1, to } = way;
  const from = poseAt(clip, t0);
  const next = nextMove(piece, t1 - by, by > 0);
  const keyframes = { ...piece.keyframes };
  for (const path of MOVE_PATHS) {
    const past = clip.keyframes[path] ?? [];
    const own = piece.keyframes[path] ?? [];
    const e = setOff(past, t0, t1 - t0, to[path] - from[path], carry);
    const list = upTo(past, t0, from[path], e).map((k) => ({ ...k, t: k.t - by }));
    if (next > t1 - by) list.push({ t: t1 - by, v: to[path], e: REST_TO_REST });
    if (next < Infinity)
      list.push({ t: next, v: to[path], e: easingFrom(own, next) }, ...own.filter((k) => k.t > next));
    keyframes[path] = list;
  }
  return keyframes;
}

/**
 * The frame at which the first move of a clip begins that does so at `from` or later, and Infinity
 * without one. Of a piece in the middle (`cut`) a move counts as well that is under way where it
 * begins: it is seen from there on.
 */
function nextMove(clip: Clip, from: number, cut: boolean): number {
  for (const m of movesOf(clip)) {
    if (cut && from <= 0 && m.from < 0 && m.to > 0) return 0;
    if (m.from >= (cut ? Math.max(from, 0) : from)) return m.from;
  }
  return Infinity;
}

/** How a path goes on from the frame `t`, whether it has a keyframe there or is between two. */
function easingFrom(kfs: readonly Keyframe[], t: number): Easing {
  const at = kfs.findLast((k) => k.t <= t);
  const next = kfs.find((k) => k.t > t);
  if (!at || !next) return REST_TO_REST;
  return at.t === t ? at.e : cutEasing(at.e, (t - at.t) / (next.t - at.t))[1];
}

/** The easing with which a path covers `way` in `frames` frames, setting off at the speed it has at `t`. */
function setOff(kfs: readonly Keyframe[], t: number, frames: number, way: number, carry: number): Easing {
  if (!kfs.length || !carry || Math.abs(way) < 1e-9) return REST_TO_REST;
  const h = 0.05;
  const speed = (evalKeyframes(kfs, t) - evalKeyframes(kfs, t - h)) / h;
  const steep = clamp((speed * frames) / way, -carry, carry);
  const [x1, , x2, y2] = EASING_BEZIERS.easeInOut;
  // Less than a hundredth of the speed of the way itself is not seen, and a curve with a name is easier to change.
  return Math.abs(steep) < 0.01 ? REST_TO_REST : [x1, x1 * steep, x2, y2];
}

/** The own frames of a clip that are seen: past its ends as well where a transition shows it there. */
function shownFrames(p: Project, clip: Clip): { from: number; to: number } {
  const { prev, next } = neighbors(p, clip);
  const into = prev ? cutTransitionWindow(prev, clip) : null;
  const out = next ? cutTransitionWindow(clip, next) : null;
  return {
    from: into ? -into.before : 0,
    to: clip.duration - 1 + (out ? out.duration - out.before : 0),
  };
}

/** Whether the picture fills the film at every frame from `from` to `to`, both among them. */
function fillsAllAlong(s: Stage, clip: Clip, from: number, to: number): boolean {
  for (let t = from; t <= to; t++) if (!fills(s, poseAt(clip, t), viewAt(clip, t))) return false;
  return true;
}

/** Whether a clip can be moved at all, and if not, why. */
function refused(p: Project, clip: Clip): LeftBecause | null {
  if (!canMove(clip)) return 'no picture';
  return p.tracks[clip.trackId]?.locked ? 'locked' : null;
}

// ─────────────────────────────────────────────────────── zoom in to a place ──

/**
 * A place in the film: its middle and its size as shares of the film as it is seen, so 0.5 wide is
 * a place that fills the film when it is shown twice as large. It always has the shape of the film.
 */
export interface Place {
  x: number;
  y: number;
  size: number;
}

/** The smallest place that can be shown: twenty times as large. */
export const SMALLEST_PLACE = 0.05;

export interface ZoomOptions {
  /** How long the way takes. Shorter where the clip ends sooner. */
  seconds?: number;
  /**
   * Go on over the pieces after the clip that belong to it (see `piecesAfter`), as if the zoom had
   * been made before the cuts. Without it the next piece begins as it always did.
   */
  pieces?: boolean;
}

/** The pose that shows `place`, seen at `t0`, over the whole film at `t1`, and without an edge if that can be. */
function showing(s: Stage, clip: Clip, t0: number, t1: number, place: Place): Pose {
  const a = poseAt(clip, t0);
  const size = clamp(place.size, SMALLEST_PLACE, 1);
  const point = under(s, a, viewAt(clip, t0).turn, [place.x * s.filmW, place.y * s.filmH]);
  const v = viewAt(clip, t1);
  const middle: Point = [s.filmW / 2, s.filmH / 2];
  return inside(s, holding(s, point, middle, v.turn, a.scaleX / size, a.scaleY / size), v);
}

/**
 * The place nearest to `place` that can be shown over the whole film without an edge of the picture
 * in it: what the frame somebody drags is held to, so that they see what they will get. Where the
 * picture does not reach far enough for that, it lies in the middle.
 */
export function placeWithin(p: Project, id: ID, frame: number, place: Place): Place {
  const clip = p.clips[id];
  if (!clip || !canMove(clip)) return place;
  const s = stageOf(p, clip);
  const t = frame - clip.start;
  const a = poseAt(clip, t);
  const v = viewAt(clip, t);
  const to = showing(s, clip, t, t, place);
  const size = a.scaleX / to.scaleX;
  // The point that comes to lie in the middle, where it is now.
  const middle = under(s, to, v.turn, [s.filmW / 2, s.filmH / 2]);
  const [x, y] = turned(
    [(middle[0] - s.anchorX) * s.boxW * a.scaleX, (middle[1] - s.anchorY) * s.boxH * a.scaleY],
    v.turn,
  );
  const pivot = pivotOf(s, a);
  return { x: (pivot[0] + x) / s.filmW, y: (pivot[1] + y) / s.filmH, size };
}

/** How much the picture is enlarged when `place` is shown over the whole film (see `enlargedAt`). */
export function enlargedIn(p: Project, id: ID, frame: number, place: Place): number {
  const clip = p.clips[id];
  if (!clip || !canMove(clip)) return 0;
  return enlargedAt(p, clip, frame) / clamp(place.size, SMALLEST_PLACE, 1);
}

/** Whether the picture of a clip lies another way at `frame` than when nothing moves it: whether there is a way back. */
export function isZoomed(p: Project, id: ID, frame: number): boolean {
  const clip = p.clips[id];
  return !!clip && canMove(clip) && !samePose(poseAt(clip, frame - clip.start), restOf(clip));
}

/**
 * The pieces after a clip that belong to it: of the same file or compound clip, one straight after
 * the other on its track, lying the same way in the film. A recording has many of them once its
 * pauses are out. Each begins as the one before it ends, so a zoom can go on over the cut.
 */
export function piecesAfter(p: Project, id: ID): ID[] {
  const clip = p.clips[id];
  if (!clip) return [];
  const list = clipsOnTrack(p, clip.trackId);
  const out: ID[] = [];
  let last = clip;
  for (const c of list.slice(list.indexOf(clip) + 1)) {
    const goesOn =
      clipEnd(last) === c.start &&
      last.type === c.type &&
      last.assetId === c.assetId &&
      (last.seqId ?? null) === (c.seqId ?? null) &&
      last.fit === c.fit &&
      last.anchorX === c.anchorX &&
      last.anchorY === c.anchorY &&
      samePose(restOf(last), restOf(c)) &&
      samePose(poseAt(last, last.duration), poseAt(c, 0));
    if (!goesOn) break;
    out.push(c.id);
    last = c;
  }
  return out;
}

/**
 * Take the clip `id` from how it lies at `frame` to `aim` within the time of a zoom, and leave it
 * there until its next move. The pieces after it get the very same keyframes, counted from their own
 * beginning, as the pieces of a clip do that is cut after it was zoomed.
 */
function goTo(
  p: Project,
  id: ID,
  frame: number,
  opts: ZoomOptions,
  aim: (s: Stage, clip: Clip, t0: number, t1: number) => Pose,
): MoveResult {
  const clip = p.clips[id];
  if (!clip) return nothing();
  const no = refused(p, clip);
  if (no) return nothing([{ id, why: no }]);
  const t0 = clamp(Math.round(frame) - clip.start, 0, clip.duration - 1);
  const after = opts.pieces ? piecesAfter(p, id) : [];
  const end = after.length ? clipEnd(p.clips[after[after.length - 1]]) : clipEnd(clip);
  const wanted = Math.max(1, Math.round((opts.seconds ?? ZOOM_SECONDS) * fpsOf(p.settings)));
  const t1 = Math.min(t0 + wanted, end - clip.start - 1);
  // A third of the way is the least that is a move and not a jump.
  if (t1 - t0 < Math.max(1, Math.min(wanted / 3, 6))) return nothing([{ id, why: 'too short' }]);
  const s = stageOf(p, clip);
  const from = poseAt(clip, t0);
  const to = aim(s, clip, t0, t1);
  if (samePose(from, to)) return nothing([{ id, why: 'nothing to do' }]);

  const result = nothing();
  result.enlarged = Math.max(enlarged(p, clip, from), enlarged(p, clip, to));
  const way: Way = { clip, t0, t1, to };
  for (const one of [id, ...after]) {
    const c = p.clips[one];
    const by = c.start - clip.start;
    const seenFrom = Math.max(0, t0 - by);
    const seenTo = Math.min(c.duration - 1, t1 - by);
    const filled = fillsAllAlong(s, c, seenFrom, seenFrom);
    let next = c;
    // Going on with the speed of another move may swing the picture past an edge. Then it does not.
    for (const carry of [50, 3, 0]) {
      next = { ...c, keyframes: withWay(way, c, by, carry) };
      if (!filled || fillsAllAlong(s, next, seenFrom, seenTo)) break;
    }
    result.edits.push({ op: 'updateClip', id: one, patch: { keyframes: next.keyframes } });
    result.changed.push(one);
    if (movesOf(c).some((m) => m.to > seenFrom && m.from < seenTo)) result.replaced.push(one);
    if (!fillsAllAlong(s, next, seenFrom, c.duration - 1)) result.edges.push(one);
    // A piece with a move of its own ahead goes over to that, and so do the pieces after it.
    if (nextMove(c, t1 - by, by > 0) < c.duration) break;
  }
  return result;
}

/**
 * Zoom in: the picture goes to `place` within `ZOOM_SECONDS` from `frame` on and stays there until
 * its next move, if it has one. `place` is where it is seen at `frame`.
 */
export const zoomTo = (p: Project, id: ID, frame: number, place: Place, opts: ZoomOptions = {}): MoveResult =>
  goTo(p, id, frame, opts, (s, clip, t0, t1) => showing(s, clip, t0, t1, place));

/** Zoom back out: from `frame` on the picture goes to how it lies when nothing moves it. */
export const zoomBack = (p: Project, id: ID, frame: number, opts: ZoomOptions = {}): MoveResult =>
  goTo(p, id, frame, opts, (_s, clip) => restOf(clip));

// ───────────────────────────────────────────────────────────── slow moves ──

/** Left, right, up and down say where the picture goes on the screen. */
export type SlowMove = 'in' | 'out' | 'left' | 'right' | 'up' | 'down';

const OPPOSITE: Record<SlowMove, SlowMove> = {
  in: 'out',
  out: 'in',
  left: 'right',
  right: 'left',
  up: 'down',
  down: 'up',
};

const HEADING: Record<Exclude<SlowMove, 'in' | 'out'>, Point> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

export interface SlowOptions {
  /** How far it goes over the whole clip: 0.12 is 12 % larger, or 12 % of the film to one side. */
  amount?: number;
  /** The point of the film the picture goes to or comes from, 0…1. The middle without it. */
  towards?: { x: number; y: number };
  /** Every second clip goes the other way. On unless it is switched off. */
  turns?: boolean;
}

export const SLOW_AMOUNT = 0.12;

/** The most a slow move covers in a second. On a short clip it goes less far, for it is to stay slow. */
const SLOW_PER_SECOND = 0.04;

/** The same for a picture that reaches far past the film by itself, a panorama for one: it has more to show. */
const WIDE_PER_SECOND = 0.05;

/**
 * Let pictures move slowly over their whole length, one after the other in turns. A picture that does
 * not fill the film, one that stands upright for example, is made as large as it has to be for no
 * edge to be seen at any time. One that lies small in the film on purpose stays that small and moves
 * where it is, and so does one that lies on a blurred copy of itself. One that shares the screen with
 * others moves within its place, which stays as it is.
 *
 * The moves a clip had go. How it lies when nothing moves it stays, so `zoomBack` leads there.
 */
export function slowMoves(
  p: Project,
  ids: readonly ID[],
  kind: SlowMove,
  opts: SlowOptions = {},
): MoveResult {
  const result = nothing();
  const clips: Clip[] = [];
  for (const id of new Set(ids)) {
    const clip = p.clips[id];
    if (!clip) continue;
    const no = refused(p, clip) ?? (clip.duration < 2 ? 'too short' : null);
    if (no) result.left.push({ id, why: no });
    else clips.push(clip);
  }
  inFilmOrder(p, clips).forEach((clip, i) => {
    const way = i % 2 && opts.turns !== false ? OPPOSITE[kind] : kind;
    const { from, to } = shownFrames(p, clip);
    const s = stageOf(p, clip);
    const place = placeFilled(p, clip);
    const [a, b] = place
      ? slowEndsIn(p, s, clip, place, way, from, to, opts)
      : slowEnds(p, s, clip, way, from, to, opts);
    // In a place beside others the crop of an earlier move goes with it.
    const keyframes = place ? { ...settled(clip).keyframes } : { ...clip.keyframes };
    for (const path of MOVE_PATHS)
      keyframes[path] = [
        { t: from, v: a[path], e: 'linear' },
        { t: to, v: b[path], e: 'linear' },
      ];
    if (place) Object.assign(keyframes, holdingPlace(s, clip, place, from, to, a, b));
    result.edits.push({ op: 'updateClip', id: clip.id, patch: { keyframes } });
    result.changed.push(clip.id);
    if (movesAlready(clip)) result.replaced.push(clip.id);
    // In its place it is always as large as that. Elsewhere it is the film that has to be full.
    if (!place && !fillsAllAlong(s, { ...clip, keyframes }, from, to)) result.edges.push(clip.id);
    result.enlarged = Math.max(result.enlarged, enlarged(p, clip, a), enlarged(p, clip, b));
  });
  return result;
}

/**
 * Where a slow move begins and ends for a picture that shares the screen: as it would in a film that is
 * no larger than its place, and with all of the picture there is and not only what is seen of it now.
 */
function slowEndsIn(
  p: Project,
  s: Stage,
  clip: Clip,
  place: Rect,
  way: SlowMove,
  from: number,
  to: number,
  opts: SlowOptions,
): [Pose, Pose] {
  const small: Stage = { ...s, filmW: place.w, filmH: place.h };
  const shown = croppedTo(p, clip);
  const [px, py] = pivotOf(s, restOf(clip));
  const alone: Clip = {
    ...clip,
    ...settled(clip),
    ...atPivot(small, [px - place.x, py - place.y], clip.scaleX, clip.scaleY),
    cropL: shown.left,
    cropT: shown.top,
    cropR: 1 - shown.right,
    cropB: 1 - shown.bottom,
  };
  const [a, b] = slowEnds(p, small, alone, way, from, to, opts).map((end) => {
    const [x, y] = pivotOf(small, end);
    return atPivot(s, [x + place.x, y + place.y], end.scaleX, end.scaleY);
  });
  return [a, b];
}

const CROPS = ['cropL', 'cropT', 'cropR', 'cropB'] as const;

/**
 * The keyframes of the crop that keep a picture within its place while it goes from `a` to `b` behind it.
 * While the picture grows evenly by the factor `g`, what is cut away does not change evenly: it goes as
 * u · g / (1 + (g − 1) · u) does. A curve that sets off and arrives at the speeds of that stays within a
 * fiftieth of a pixel of it, so two pictures side by side stay side by side.
 */
function holdingPlace(
  s: Stage,
  clip: Clip,
  place: Rect,
  from: number,
  to: number,
  a: Pose,
  b: Pose,
): Clip['keyframes'] {
  const cut = (pose: Pose): Record<(typeof CROPS)[number], number> => {
    const turn = viewOf(clip).turn;
    const one = under(s, pose, turn, [place.x, place.y]);
    const other = under(s, pose, turn, [place.x + place.w, place.y + place.h]);
    return {
      cropL: share(Math.min(one[0], other[0])),
      cropT: share(Math.min(one[1], other[1])),
      cropR: share(1 - Math.max(one[0], other[0])),
      cropB: share(1 - Math.max(one[1], other[1])),
    };
  };
  const [first, last] = [cut(a), cut(b)];
  const g = b.scaleX / a.scaleX;
  const e: Easing = Math.abs(g - 1) < 1e-9 ? 'linear' : [1 / 3, g / 3, 2 / 3, 1 - 1 / (3 * g)];
  const keyframes: Clip['keyframes'] = {};
  for (const path of CROPS)
    if (Math.abs(first[path] - clip[path]) > 1e-9 || Math.abs(last[path] - clip[path]) > 1e-9)
      keyframes[path] = [
        { t: from, v: first[path], e },
        { t: to, v: last[path], e },
      ];
  return keyframes;
}

/** Take every move off pictures, zooms and slow moves alike: they lie as they do when nothing moves them. */
export function standStill(p: Project, ids: readonly ID[]): MoveResult {
  const result = nothing();
  for (const id of new Set(ids)) {
    const clip = p.clips[id];
    if (!clip) continue;
    // One that shares the screen was held in its place by its crop as well.
    const paths = placeFilled(p, clip) ? ARRANGED_PATHS : MOVE_PATHS;
    const no =
      refused(p, clip) ?? (paths.some((path) => clip.keyframes[path]?.length) ? null : 'nothing to do');
    if (no) {
      result.left.push({ id, why: no });
      continue;
    }
    const keyframes = { ...clip.keyframes };
    for (const path of paths) delete keyframes[path];
    result.edits.push({ op: 'updateClip', id, patch: { keyframes } });
    result.changed.push(id);
    if (movesAlready(clip)) result.replaced.push(id);
  }
  return result;
}

/** The slow move a clip has, by what is seen of it: one way at one speed. Null for any other move, and for none. */
export function slowMoveOf(clip: Clip): SlowMove | null {
  for (const path of MOVE_PATHS) {
    const keys = clip.keyframes[path] ?? [];
    if (keys.length !== 2 || keys[0].e !== 'linear') return null;
  }
  const [from, to] = [poseAt(clip, clip.keyframes.x[0].t), poseAt(clip, clip.keyframes.x[1].t)];
  if (samePose(from, to)) return null;
  const by = (path: keyof Pose): number => to[path] - from[path];
  if (Math.abs(by('scaleX')) > 1e-9) return by('scaleX') > 0 ? 'in' : 'out';
  if (Math.abs(by('x')) > Math.abs(by('y'))) return by('x') < 0 ? 'left' : 'right';
  return by('y') < 0 ? 'up' : 'down';
}

/**
 * The slow move that several clips have together: the way the first of them goes, and whether they go in
 * turns. Null where they were not given one together.
 */
export function slowMoveAmong(p: Project, ids: readonly ID[]): { kind: SlowMove; turns: boolean } | null {
  const clips = inFilmOrder(
    p,
    [...new Set(ids)].map((id) => p.clips[id]).filter((c) => c && canMove(c)),
  );
  const kinds = clips.map(slowMoveOf);
  const [kind] = kinds;
  if (!kind) return null;
  if (kinds.length > 1 && kinds.every((k, i) => k === (i % 2 ? OPPOSITE[kind] : kind)))
    return { kind, turns: true };
  return kinds.every((k) => k === kind) ? { kind, turns: kinds.length === 1 } : null;
}

/** Clips in the order the film shows them, and from the lowest track up where they begin together. */
function inFilmOrder(p: Project, clips: Clip[]): Clip[] {
  const lanes = tracksOf(p).video.map((t) => t.id);
  return [...clips].sort((a, b) => a.start - b.start || lanes.indexOf(a.trackId) - lanes.indexOf(b.trackId));
}

/** Whether a clip is the picture of the film, and not one that lies small in it: it goes from one side to the other. */
function spans(s: Stage, a: Pose, v: View): boolean {
  const c = Math.abs(Math.cos(v.turn));
  const n = Math.abs(Math.sin(v.turn));
  const w = (v.right - v.left) * s.boxW * a.scaleX;
  const h = (v.bottom - v.top) * s.boxH * a.scaleY;
  return w * c + h * n >= s.filmW * 0.98 || w * n + h * c >= s.filmH * 0.98;
}

/** Where a slow move begins and where it ends. */
function slowEnds(
  p: Project,
  s: Stage,
  clip: Clip,
  way: SlowMove,
  from: number,
  to: number,
  opts: SlowOptions,
): [Pose, Pose] {
  const seconds = (to - from) / fpsOf(p.settings);
  const least = Math.min(Math.max(0, opts.amount ?? SLOW_AMOUNT), SLOW_PER_SECOND * seconds);
  const rest = restOf(clip);
  const middle: Point = [s.filmW / 2, s.filmH / 2];
  const v = viewAt(clip, from);
  const whole = clip.fit !== 'blur' && spans(s, rest, v);
  const zoom = way === 'in' || way === 'out';
  const heading: Point = zoom ? [0, 0] : HEADING[way];

  /** The two ends when the picture is `k` times as large as it has to be at its beginning. */
  const ends = (k: number): [Pose, Pose] => {
    if (zoom) {
      let small = rest;
      if (whole) {
        small = scaled(s, small, v.turn, lacking(s, small, v) * k, middle);
        small = inside(s, small, v);
      }
      const at: Point = whole
        ? [(opts.towards?.x ?? 0.5) * s.filmW, (opts.towards?.y ?? 0.5) * s.filmH]
        : ownMiddle(s, small, v);
      const large = scaled(s, small, v.turn, 1 + least, at);
      return way === 'in' ? [small, large] : [large, small];
    }
    let far = least;
    let mid = rest;
    if (whole) {
      // A picture that is wider than the film anyway may go further, as long as that is slow.
      const natural = scaled(s, rest, v.turn, lacking(s, rest, v), middle);
      const [w, h] = reach(s, v.turn);
      const along = turned(heading, -v.turn);
      const room = Math.min(
        ...[
          [(v.right - v.left) * s.boxW * natural.scaleX - w, along[0] * s.filmW],
          [(v.bottom - v.top) * s.boxH * natural.scaleY - h, along[1] * s.filmH],
        ].map(([spare, per]) => (Math.abs(per) < 1e-6 ? Infinity : Math.max(0, spare) / Math.abs(per))),
      );
      far = Math.max(least, Math.min(room, WIDE_PER_SECOND * seconds));
      const spare = turned([heading[0] * far * s.filmW, heading[1] * far * s.filmH], -v.turn);
      const more: Point = [Math.abs(spare[0]), Math.abs(spare[1])];
      mid = scaled(s, rest, v.turn, lacking(s, rest, v, more) * k, middle);
      mid = inside(s, mid, v, more);
    }
    const shift = (by: number): Pose => ({
      ...mid,
      x: tidy(mid.x + heading[0] * far * by),
      y: tidy(mid.y + heading[1] * far * by),
    });
    return [shift(-0.5), shift(0.5)];
  };

  let [a, b] = ends(1);
  if (!whole) return [a, b];
  // A clip that is turned or cropped as it goes needs more room at one moment than at another.
  let k = 1;
  for (let i = 0; i < 12; i++) {
    const worst = shortest(s, clip, a, b, from, to);
    if (worst <= 1) break;
    k *= worst * 1.002;
    [a, b] = ends(k);
  }
  return [a, b];
}

/** The middle of what is seen of a picture, in pixels of the film. */
function ownMiddle(s: Stage, a: Pose, v: View): Point {
  const pivot = pivotOf(s, a);
  const [x, y] = turned(
    [
      ((v.left + v.right) / 2 - s.anchorX) * s.boxW * a.scaleX,
      ((v.top + v.bottom) / 2 - s.anchorY) * s.boxH * a.scaleY,
    ],
    v.turn,
  );
  return [pivot[0] + x, pivot[1] + y];
}

/** How much larger a picture would have to be to fill the film at the worst moment on its way from `a` to `b`. */
function shortest(s: Stage, clip: Clip, a: Pose, b: Pose, from: number, to: number): number {
  if (!['rotation', 'cropL', 'cropT', 'cropR', 'cropB'].some((path) => clip.keyframes[path]?.length))
    return 1;
  let worst = 1;
  for (let t = from; t <= to; t++) {
    const u = (t - from) / Math.max(1, to - from);
    const at: Pose = {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      scaleX: a.scaleX + (b.scaleX - a.scaleX) * u,
      scaleY: a.scaleY + (b.scaleY - a.scaleY) * u,
    };
    const v = viewAt(clip, t);
    if (fills(s, at, v)) continue;
    // Too small at that moment, or large enough and off to one side: then a little more helps too.
    worst = Math.max(worst, lacking(s, at, v), 1.02);
  }
  return worst;
}

// ──────────────────────────────────────────────── several on one screen ──

/**
 * How pictures share the screen: small in a corner over another, side by side, one above the other,
 * four in two rows, and alone over the whole film again.
 */
export type Arrangement = 'corner' | 'beside' | 'above' | 'four' | 'whole';

export type Corner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

/** In the order they are filled in when several clips go into corners. */
export const CORNERS: readonly Corner[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];

/** The most clips that share a screen. */
export const MOST_TOGETHER = 4;

export interface ArrangeOptions {
  /** The corner of the first small picture. */
  corner?: Corner;
  /** Which place the first clip gets, counted from 0 in reading order: 1 puts it on the right. */
  first?: number;
  /** The clips in the order given. Without it from the lowest track up, and along a track. */
  asGiven?: boolean;
}

export interface ArrangeResult {
  edits: Edit[];
  /** The clips that have a new place, in the order of their places. */
  changed: ID[];
  /** Those among them that begin at another time now, because they lay one after the other. */
  moved: ID[];
  /** Those whose keyframes for place, size, turn and crop went: they would have led them out of their place. */
  replaced: ID[];
  /** Those that were turned by an odd angle and now stand straight: a crop only cuts along the picture. */
  straightened: ID[];
  /** How many tracks were added. */
  tracks: number;
  /** For how many frames one of them is seen after another has ended. */
  uneven: number;
  left: Left[];
  /** More clips than there are places. Nothing is done then. */
  tooMany: boolean;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The places of an arrangement in reading order, in whole pixels of the film, so that no seam falls between two. */
function places(kind: 'beside' | 'above' | 'four', count: number, W: number, H: number): Rect[] {
  const many = Math.max(2, count);
  const columns = kind === 'four' ? 2 : kind === 'beside' ? many : 1;
  const rows = kind === 'four' ? 2 : kind === 'above' ? many : 1;
  const out: Rect[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      const x = Math.round((W * c) / columns);
      const y = Math.round((H * r) / rows);
      const right = Math.round((W * (c + 1)) / columns);
      const bottom = Math.round((H * (r + 1)) / rows);
      out.push({ x, y, w: right - x, h: bottom - y });
    }
  return out;
}

/** The share of the film a picture in a corner covers, its sides at the most, and how far it is from the edge. */
const CORNER_AREA = 0.1;
const CORNER_SIDE = 0.5;
const CORNER_MARGIN = 0.035;

/** The quarter turns of a clip, and whether that is all it is turned by. */
function quarters(clip: Clip): { quarter: number; odd: boolean } {
  const n = Math.round(clip.rotation / 90);
  return { quarter: ((n % 4) + 4) % 4, odd: Math.abs(clip.rotation - n * 90) > 1e-6 };
}

/** What of a picture may be shown, 0…1: its own crop, unless that is only what an arrangement cut away. */
function croppedTo(p: Project, clip: Clip): Omit<View, 'turn'> {
  const own = { left: clip.cropL, top: clip.cropT, right: 1 - clip.cropR, bottom: 1 - clip.cropB };
  const whole = { left: 0, top: 0, right: 1, bottom: 1 };
  if (!(own.right - own.left > 0.01) || !(own.bottom - own.top > 0.01)) return whole;
  const across = own.left > 0 || own.right < 1;
  const down = own.top > 0 || own.bottom < 1;
  // Cut along one side only and filling a place to the pixel: that was done here, and is done anew.
  return across !== down && placeFilled(p, clip) ? whole : own;
}

/** The place beside others that a clip fills to the pixel when nothing moves it. Null for any other clip. */
function placeFilled(p: Project, clip: Clip): Rect | null {
  if (quarters(clip).odd || clip.fit === 'blur') return null;
  const at = seenRect(stageOf(p, clip), restOf(clip), viewOf(clip));
  const { width: W, height: H } = p.settings;
  const known = [2, 3, 4].flatMap((n) => [...places('beside', n, W, H), ...places('above', n, W, H)]);
  const same = (r: Rect): boolean =>
    [r.x - at.x, r.y - at.y, r.w - at.w, r.h - at.h].every((d) => Math.abs(d) < 0.01);
  return [...known, ...places('four', 4, W, H)].find(same) ?? null;
}

/** What is seen of a picture that stands straight, when nothing changes that. */
const viewOf = (clip: Clip): View => ({
  left: clip.cropL,
  top: clip.cropT,
  right: 1 - clip.cropR,
  bottom: 1 - clip.cropB,
  turn: quarters(clip).quarter * 90 * DEG,
});

/** The stretch of the film that is seen of a picture which stands straight, in pixels. */
function seenRect(s: Stage, a: Pose, v: View): Rect {
  const pivot = pivotOf(s, a);
  const corner = (u: number, w: number): Point => {
    const [x, y] = turned([(u - s.anchorX) * s.boxW * a.scaleX, (w - s.anchorY) * s.boxH * a.scaleY], v.turn);
    return [pivot[0] + x, pivot[1] + y];
  };
  const [ax, ay] = corner(v.left, v.top);
  const [bx, by] = corner(v.right, v.bottom);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
}

/** What a clip becomes to fill `place`: as much of its picture as fits the shape, from the middle of what it shows. */
function filling(p: Project, clip: Clip, place: Rect): Partial<Clip> {
  const s = stageOf(p, clip);
  const { quarter } = quarters(clip);
  const turn = quarter * 90 * DEG;
  const shown = croppedTo(p, clip);
  const [w, h] = quarter % 2 ? [place.h, place.w] : [place.w, place.h];
  const across = (shown.right - shown.left) * s.boxW;
  const down = (shown.bottom - shown.top) * s.boxH;
  // A picture somebody has pulled out of shape stays that way.
  const pull = clip.scaleX > 0 && clip.scaleY > 0 ? clip.scaleY / clip.scaleX : 1;
  const k = Math.max(w / across, h / (down * pull));
  const [scaleX, scaleY] = [k, k * pull];
  const half: Point = [w / (scaleX * s.boxW) / 2, h / (scaleY * s.boxH) / 2];
  const middle: Point = [(shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2];
  const pose = holding(s, middle, [place.x + place.w / 2, place.y + place.h / 2], turn, scaleX, scaleY);
  return {
    ...settled(clip),
    ...pose,
    cropL: share(middle[0] - half[0]),
    cropT: share(middle[1] - half[1]),
    cropR: share(1 - middle[0] - half[0]),
    cropB: share(1 - middle[1] - half[1]),
  };
}

/** What a clip becomes to lie small in a corner, with everything that is seen of it. */
export function inCorner(p: Project, clip: Clip, corner: Corner): Partial<Clip> {
  const s = stageOf(p, clip);
  const { quarter } = quarters(clip);
  const turn = quarter * 90 * DEG;
  const shown = croppedTo(p, clip);
  const pull = clip.scaleX > 0 && clip.scaleY > 0 ? clip.scaleY / clip.scaleX : 1;
  const across = (shown.right - shown.left) * s.boxW;
  const down = (shown.bottom - shown.top) * s.boxH * pull;
  const [w, h] = quarter % 2 ? [down, across] : [across, down];
  const k = Math.min(
    Math.sqrt((CORNER_AREA * s.filmW * s.filmH) / (w * h)),
    (CORNER_SIDE * s.filmW) / w,
    (CORNER_SIDE * s.filmH) / h,
  );
  const margin = CORNER_MARGIN * Math.min(s.filmW, s.filmH);
  const x = corner.endsWith('left') ? margin + (w * k) / 2 : s.filmW - margin - (w * k) / 2;
  const y = corner.startsWith('top') ? margin + (h * k) / 2 : s.filmH - margin - (h * k) / 2;
  const middle: Point = [(shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2];
  return {
    ...settled(clip),
    ...holding(s, middle, [x, y], turn, k, k * pull),
    cropL: share(shown.left),
    cropT: share(shown.top),
    cropR: share(1 - shown.right),
    cropB: share(1 - shown.bottom),
  };
}

/** A share of the picture that is cut away, and none where only the arithmetic left something. */
const share = (v: number): number => (v < 1e-9 ? 0 : v);

/** What every arranged clip gives up: what would lead it out of its place, or lay it over the whole film again. */
function settled(clip: Clip): Partial<Clip> {
  const keyframes = { ...clip.keyframes };
  for (const path of ARRANGED_PATHS) delete keyframes[path];
  return {
    keyframes,
    rotation: Math.round(clip.rotation / 90) * 90,
    fit: clip.fit === 'blur' ? 'contain' : clip.fit,
  };
}

/** What a clip becomes to lie over the whole film by itself again, with its own crop and its quarter turns. */
function wholeAgain(p: Project, clip: Clip): Partial<Clip> {
  const { filmW, filmH, boxW, boxH } = stageOf(p, clip);
  const { quarter } = quarters(clip);
  const shown = croppedTo(p, clip);
  const pull = clip.scaleX > 0 && clip.scaleY > 0 ? clip.scaleY / clip.scaleX : 1;
  const across = (shown.right - shown.left) * boxW;
  const down = (shown.bottom - shown.top) * boxH * pull;
  const [w, h] = quarter % 2 ? [down, across] : [across, down];
  // A picture that is as it came lies as its own way of filling the film says.
  const asItCame = quarter % 2 === 0 && pull === 1 && across === boxW && down === boxH;
  const k = asItCame ? 1 : Math.min(filmW / w, filmH / h);
  const middle: Point = [(shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2];
  const at: Point = [filmW / 2, filmH / 2];
  return {
    ...settled(clip),
    ...holding(stageOf(p, clip), middle, at, quarter * 90 * DEG, k, k * pull),
    cropL: share(shown.left),
    cropT: share(shown.top),
    cropR: share(1 - shown.right),
    cropB: share(1 - shown.bottom),
  };
}

/** Whether two clips are seen at the same time for a frame at least. */
const meet = (a: Clip, b: Clip): boolean => a.start < clipEnd(b) && b.start < clipEnd(a);

/** Whether there is a frame at which all of them are seen. */
const allMeet = (clips: readonly Clip[]): boolean =>
  Math.max(...clips.map((c) => c.start)) < Math.min(...clips.map(clipEnd));

/** What covers what lies under it. A title, a shape and an adjustment layer are meant to lie over a picture. */
const covers = (c: Clip): boolean => c.enabled && (canMove(c) || c.type === 'solid');

/** The project while clips are being put in their places: the edits so far, and what they come to. */
interface Work {
  p: Project;
  edits: Edit[];
  tracks: number;
}

function apply(work: Work, ...edits: Edit[]): void {
  work.edits.push(...edits);
  work.p = applyEdits(work.p, edits);
}

/**
 * The track above `base` for a picture over [start, end): the first with room there that nothing lies
 * under which has to stay on top, and a new one directly above where there is none.
 */
function trackAbove(work: Work, base: ID, start: number, end: number): ID {
  const lanes = tracksOf(work.p).video;
  const from = lanes.findIndex((t) => t.id === base);
  let under: Track = lanes[from];
  for (const t of lanes.slice(from + 1)) {
    if (isRegionFree(work.p, t.id, start, end)) {
      if (!t.locked && !t.hidden) return t.id;
    } else if (clipsOnTrack(work.p, t.id).some((c) => c.start < end && clipEnd(c) > start && !covers(c)))
      break;
    under = t;
  }
  const over = lanes[lanes.indexOf(under) + 1];
  const made = trackFor(work.p, 'video', over ? (under.order + over.order) / 2 : under.order + 1);
  apply(work, { op: 'addTrack', track: made });
  work.tracks++;
  return made.id;
}

/** Let a clip begin at `at`, on a track above `base`, with the sound that belongs to it. */
function moveTo(work: Work, clip: Clip, at: number, base: ID): void {
  const members = linkedIds(work.p, clip.id).map((id) => work.p.clips[id]);
  // The sound may begin before the picture. Then there has to be room for that at the front.
  const by = Math.max(at - clip.start, -Math.min(...members.map((c) => c.start)));
  // Where they lie now they are in nobody's way: they all leave.
  const clips = { ...work.p.clips };
  for (const c of members) delete clips[c.id];
  work.p = { ...work.p, clips };
  for (const c of members) {
    const [start, end] = [c.start + by, clipEnd(c) + by];
    const patch = {
      start,
      trackId: c.id === clip.id ? trackAbove(work, base, start, end) : besides(work, c, start, end),
    };
    work.edits.push({ op: 'updateClip', id: c.id, patch });
    work.p = { ...work.p, clips: { ...work.p.clips, [c.id]: { ...c, ...patch } } };
  }
}

/**
 * Give clips each other's tracks, the first the lowest, where nothing else lies in their way there. The
 * one that is to lie large under the others gets there without a track being added for them.
 */
function changeTracks(work: Work, clips: readonly Clip[]): void {
  const lanes = tracksOf(work.p).video.map((t) => t.id);
  const theirs = clips.map((c) => c.trackId).sort((a, b) => lanes.indexOf(a) - lanes.indexOf(b));
  const among = new Set(clips.map((c) => c.id));
  if (clips.every((c, i) => c.trackId === theirs[i])) return;
  if (!clips.every((c, i) => isRegionFree(work.p, theirs[i], c.start, clipEnd(c), among))) return;
  apply(work, ...clips.map((c, i): Edit => ({ op: 'updateClip', id: c.id, patch: { trackId: theirs[i] } })));
}

/** The track for a linked partner of a clip that is moved: its own if there is room, else another, or a new one. */
function besides(work: Work, c: Clip, start: number, end: number): ID {
  if (isRegionFree(work.p, c.trackId, start, end)) return c.trackId;
  const kind = c.type === 'audio' ? 'audio' : 'video';
  const free =
    kind === 'audio' ? freeForFilmSound(work.p, start, end) : findFreeTrack(work.p, kind, start, end);
  if (free) return free.id;
  const made = trackFor(work.p, kind, nextOrder(work.p, kind));
  apply(work, { op: 'addTrack', track: made });
  work.tracks++;
  return made.id;
}

/**
 * Put pictures together on one screen. The first keeps its time. One that is not seen together with
 * the others, because it lies after them, begins with them from now on, with its sound, on a track
 * above, and a track is added where there is none with room. Each fills its place with the middle of
 * what is seen of it. In a corner it is shown whole, over whatever picture is there; with several
 * clips the first stays as large as it is and the others go into the corners over it. Only where it had
 * a place of an arrangement itself it is whole again: a half of the film would stay black.
 */
export function arrange(
  p: Project,
  ids: readonly ID[],
  how: Arrangement,
  opts: ArrangeOptions = {},
): ArrangeResult {
  const result: ArrangeResult = {
    edits: [],
    changed: [],
    moved: [],
    replaced: [],
    straightened: [],
    tracks: 0,
    uneven: 0,
    left: [],
    tooMany: false,
  };
  let clips: Clip[] = [];
  for (const id of new Set(ids)) {
    const clip = p.clips[id];
    // The sound of a selected film is no picture of its own, and nobody has to be told so.
    if (!clip || (clip.type === 'audio' && clip.linkId && ids.some((o) => pairs(p, o, clip)))) continue;
    const no = refused(p, clip);
    if (no) result.left.push({ id, why: no });
    else clips.push(clip);
  }
  if (!clips.length) return result;
  const lanes = tracksOf(p).video.map((t) => t.id);
  if (!opts.asGiven)
    clips.sort((a, b) => lanes.indexOf(a.trackId) - lanes.indexOf(b.trackId) || a.start - b.start);
  const work: Work = { p, edits: [], tracks: 0 };

  if (how !== 'whole') {
    if (clips.length > MOST_TOGETHER + (how === 'corner' ? 1 : 0)) return { ...result, tooMany: true };
    const together = clips.length > 1 && !allMeet(clips);
    if (together) {
      const first = clips.reduce((a, b) => (b.start < a.start ? b : a));
      let late = clips.filter((c) => c !== first && !meet(first, c));
      const stay = clips.filter((c) => !late.includes(c));
      if (!allMeet(stay)) late = clips.filter((c) => c !== first && c.start !== first.start);
      const held = late.filter((c) => linkedIds(p, c.id).some((id) => p.tracks[p.clips[id].trackId]?.locked));
      for (const c of held) result.left.push({ id: c.id, why: 'locked' });
      clips = clips.filter((c) => !held.includes(c));
      if (clips.length < 2) return result;
      let base = first.trackId;
      for (const c of late) {
        if (held.includes(c)) continue;
        moveTo(work, c, first.start, base);
        base = work.p.clips[c.id].trackId;
        result.moved.push(c.id);
      }
    }
  }

  const now = (c: Clip): Clip => work.p.clips[c.id];
  const small = how === 'corner' ? (clips.length > 1 ? clips.slice(1) : clips) : [];
  if (small.length && opts.asGiven) changeTracks(work, clips.map(now));
  for (const c of small) {
    // Over every picture that is there while it is seen, else it would lie small behind it.
    const { start, trackId } = now(c);
    const order = tracksOf(work.p).video.map((t) => t.id);
    const over = Object.values(work.p.clips)
      .filter((o) => o.id !== c.id && covers(o) && !small.some((x) => x.id === o.id))
      .filter((o) => meet(o, now(c)) && !work.p.tracks[o.trackId]?.hidden)
      .filter((o) => order.indexOf(o.trackId) > order.indexOf(trackId))
      .sort((a, b) => order.indexOf(b.trackId) - order.indexOf(a.trackId))[0];
    if (over)
      apply(work, {
        op: 'updateClip',
        id: c.id,
        patch: { trackId: trackAbove(work, over.trackId, start, clipEnd(now(c))) },
      });
  }

  const { width: W, height: H } = p.settings;
  const offset = Math.max(0, Math.round(opts.first ?? 0));
  const cells = how === 'corner' || how === 'whole' ? [] : places(how, clips.length, W, H);
  const from = Math.max(0, CORNERS.indexOf(opts.corner ?? 'bottom-right'));
  const placed = how === 'corner' ? small : clips;
  const under = now(clips[0]);
  if (small.length && clips.length > 1 && hasPlace(p, under)) {
    if (ARRANGED_PATHS.some((path) => under.keyframes[path]?.length)) result.replaced.push(under.id);
    apply(work, { op: 'updateClip', id: under.id, patch: wholeAgain(p, under) });
  }
  placed.forEach((c, i) => {
    const clip = now(c);
    const patch =
      how === 'whole'
        ? wholeAgain(p, clip)
        : how === 'corner'
          ? inCorner(p, clip, CORNERS[(from + i) % CORNERS.length])
          : filling(p, clip, cells[(offset + i) % cells.length]);
    if (ARRANGED_PATHS.some((path) => clip.keyframes[path]?.length)) result.replaced.push(c.id);
    if (quarters(clip).odd) result.straightened.push(c.id);
    apply(work, { op: 'updateClip', id: c.id, patch });
    result.changed.push(c.id);
  });
  if (how !== 'whole' && clips.length > 1) {
    const at = clips.map(now);
    const ends = at.map(clipEnd);
    const starts = at.map((c) => c.start);
    result.uneven = Math.max(...ends) - Math.min(...ends) + Math.max(...starts) - Math.min(...starts);
  }
  result.edits = work.edits;
  result.tracks = work.tracks;
  return result;
}

/** Whether a clip lies as `at` says, where nothing moves it. */
const lies = (c: Clip, at: Partial<Clip>): boolean =>
  ARRANGED_PATHS.every((path) => Math.abs(c[path] - (at[path] ?? c[path])) < LIES_WITHIN);

/** Whether a clip lies in a corner or in a place beside others, as an arrangement puts it. */
const hasPlace = (p: Project, c: Clip): boolean =>
  !!placeFilled(p, c) || CORNERS.some((corner) => lies(c, inCorner(p, c, corner)));

/** How pictures share the screen now. */
export interface Arranged {
  how: Arrangement;
  /** The corner of the first small picture. */
  corner?: Corner;
  /** Which place the first clip has, counted from the lowest track up. */
  first: number;
  /** Something moves one of them, out of its place perhaps: arranging them again would end that. */
  moving: boolean;
}

/**
 * The arrangement these clips are in, by how each of them lies when nothing moves it, or null where they
 * lie in any other way or are not seen together. One clip by itself is whole or in a corner.
 */
export function arrangementOf(p: Project, ids: readonly ID[]): Arranged | null {
  const lanes = tracksOf(p).video.map((t) => t.id);
  const clips = [...new Set(ids)]
    .map((id) => p.clips[id])
    .filter((c) => c && canMove(c))
    .sort((a, b) => lanes.indexOf(a.trackId) - lanes.indexOf(b.trackId) || a.start - b.start);
  if (!clips.length) return null;
  const moving = clips.some((c) => ARRANGED_PATHS.some((path) => c.keyframes[path]?.length));
  if (clips.every((c) => lies(c, wholeAgain(p, c)))) return { how: 'whole', first: 0, moving };
  if (clips.length > 1 && !allMeet(clips)) return null;
  // On a blurred copy of itself a picture covers the whole film, however small it lies in it.
  if (clips.some((c) => c.fit === 'blur')) return null;

  const small = clips.length > 1 ? clips.slice(1) : clips;
  if (small.length <= CORNERS.length) {
    const from = CORNERS.findIndex((corner) => lies(small[0], inCorner(p, small[0], corner)));
    const each = (c: Clip, i: number): boolean =>
      lies(c, inCorner(p, c, CORNERS[(from + i) % CORNERS.length]));
    // Two on one track are never seen together, so each small one lies over the first.
    if (from >= 0 && small.every(each)) return { how: 'corner', corner: CORNERS[from], first: 0, moving };
  }

  if (clips.length < 2 || clips.length > MOST_TOGETHER) return null;
  const { width, height } = p.settings;
  for (const how of ['beside', 'above', 'four'] as const) {
    const cells = places(how, clips.length, width, height);
    for (let first = 0; first < cells.length; first++)
      if (clips.every((c, i) => lies(c, filling(p, c, cells[(first + i) % cells.length]))))
        return { how, first, moving };
  }
  return null;
}

/** How exactly a clip has to lie in a place to count as put there: a tenth of a pixel or so. */
const LIES_WITHIN = 1e-4;

/** Whether `clip` is linked to the clip `other` and that one has a picture. */
const pairs = (p: Project, other: ID, clip: Clip): boolean => {
  const o = p.clips[other];
  return !!o && o.id !== clip.id && o.linkId === clip.linkId && canMove(o);
};
