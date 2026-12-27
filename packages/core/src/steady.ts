/**
 * Taking the shaking out of a picture.
 *
 * The engine looks a stretch of the file through and says for each of its frames by how much it has to
 * be moved, turned and resized so that the camera seems to have gone smoothly (`media/steady.ts`). That
 * is kept with the clip as a short text, a few characters for a frame, and everybody who opens the
 * project draws the same picture from it, without looking through anything again.
 *
 * What a frame is moved by belongs to the frame of the file and to nothing of the timeline. So a clip
 * can be cut, slipped, retimed, reversed and held, and both sides of a cut fit together. The path covers
 * what the clip shows and a little more. A clip that is pulled out beyond that is steady for as far as
 * it goes, `missingSteady` says which stretch is to be looked at still, and `steadyClip` joins it on.
 *
 * It is done to the picture as it lies in the file, after what is hidden in it is hidden and before all
 * else: mirroring, crop, mask, other effects and the place in the frame.
 */
import { DEFAULT_STEADY } from './defaults';
import { clipEnd, clipsOnTrack, sourceSpan } from './query';
import type { Asset, Clip, Edit, ID, Project, Steady } from './types';
import { clamp } from './util';

/**
 * What one frame of a file is moved by at full strength. Lengths are in widths of the picture, from its
 * middle, `turn` is in radians and `size` a factor.
 */
export interface SteadyFrame {
  /** Seconds into the file at which the frame begins. */
  t: number;
  x: number;
  y: number;
  turn: number;
  size: number;
  /**
   * How far what lies one width below the middle is carried along by the way a camera reads its rows
   * one after the other, sideways and downwards. That is taken back first.
   */
  leanX: number;
  leanY: number;
}

/** What was found out about a stretch of a file, in seconds. All of its frames are in `frames`. */
export interface SteadyPath {
  from: number;
  to: number;
  /**
   * How long the camera takes from the first row of its picture to the last, in seconds, as far as that
   * was found out, or 0. What is joined on later is to go by the same.
   */
  rows: number;
  frames: SteadyFrame[];
}

/** How a frame is drawn: moved, and enlarged about its middle by `zoom`, so that its edges are not seen. */
export type SteadyMove = Omit<SteadyFrame, 't'> & { zoom: number };

/** So much more than what a clip shows is kept at both of its ends, in seconds: for trimming and transitions. */
export const STEADY_SPARE = 2;

/** The longest stretch of a file that is steadied for one clip, in seconds: its path goes to everybody. */
export const STEADY_LONGEST = 600;

/**
 * The largest zoom that a path may ask for. Where the camera shook by more than that hides, less of the
 * shaking is taken out.
 */
export const STEADY_ZOOM = 1.2;

/** What the picture is enlarged by over what the frames need: at part of the strength they need a trace more. */
const ZOOM_SPARE = 0.002;

// ───────────────────────────────────────────────────── the path as a text ──

/**
 * The first byte says how what follows is written. Then come `from`, `to`, `rows` and the number of frames, and
 * for each frame its time and its values. All of them are whole numbers, written as what they differ by
 * from the frame before, small ones in one byte. Times are in microseconds.
 */
const WRITTEN = 1;
/** The values are in steps of this: an eighth of a pixel in a picture of 1024. */
const STEP = 1 / 8192;
const MOST_FRAMES = 1 << 18;
const VALUES = 6;

/** A path as it is looked up: the times, and `VALUES` numbers for each, with the logarithm of the size. */
interface Read {
  from: number;
  to: number;
  rows: number;
  t: Float64Array;
  v: Float64Array;
}

const inSteps = (f: SteadyFrame): number[] =>
  [f.x, f.y, f.turn, Math.log(f.size), f.leanX, f.leanY].map((v) => Math.round(v / STEP) || 0);

export function packSteady({ from, to, rows, frames }: SteadyPath): string {
  let bytes = '';
  const put = (value: number): void => {
    // Small numbers of either sign become small numbers without one.
    let v = value < 0 ? -2 * value - 1 : 2 * value;
    while (v > 127) {
      bytes += String.fromCharCode((v % 128) + 128);
      v = Math.floor(v / 128);
    }
    bytes += String.fromCharCode(v);
  };
  const micros = (t: number): number => Math.round(t * 1e6);
  for (const v of [WRITTEN, micros(from), micros(to), micros(rows), frames.length]) put(v);
  let before = inSteps({ t: 0, x: 0, y: 0, turn: 0, size: 1, leanX: 0, leanY: 0 });
  let at = micros(from);
  let gap = 0;
  for (const f of frames) {
    const t = micros(f.t);
    put(t - at - gap);
    gap = t - at;
    at = t;
    const now = inSteps(f);
    now.forEach((v, i) => put(v - before[i]));
    before = now;
  }
  return btoa(bytes).replace(/=+$/, '');
}

/** What was read lately, by the text. Every frame that is drawn asks for the same few. */
const lately = new Map<string, Read | null>();

function readPath(text: string): Read | null {
  const known = lately.get(text);
  if (known !== undefined) return known;
  const read = parsed(text);
  if (lately.size >= 64) lately.delete(lately.keys().next().value!);
  lately.set(text, read);
  return read;
}

/** The text comes from whoever wrote it. One that is not written as it should be is none. */
function parsed(text: string): Read | null {
  let bytes: string;
  try {
    bytes = atob(text);
  } catch {
    return null;
  }
  let i = 0;
  const get = (): number => {
    let v = 0;
    for (let k = 1; ; k *= 128) {
      const byte = bytes.charCodeAt(i++);
      // Past the end there is no number.
      if (!(byte >= 0) || k > 2 ** 42) return NaN;
      v += (byte % 128) * k;
      if (byte < 128) return v % 2 ? -(v + 1) / 2 : v / 2;
    }
  };
  if (get() !== WRITTEN) return null;
  const [from, to, rows, n] = [get() / 1e6, get() / 1e6, get() / 1e6, get()];
  if (!(to >= from && rows >= 0) || !(n > 0 && n <= MOST_FRAMES)) return null;
  const read: Read = { from, to, rows, t: new Float64Array(n), v: new Float64Array(n * VALUES) };
  let at = Math.round(from * 1e6);
  let gap = 0;
  for (let f = 0; f < n; f++) {
    gap += get();
    at += gap;
    read.t[f] = at / 1e6;
    if (!(f === 0 || gap > 0)) return null;
    for (let k = 0; k < VALUES; k++) {
      const j = f * VALUES + k;
      read.v[j] = (f ? read.v[j - VALUES] : 0) + get() * STEP;
      // Further than its own width no picture is moved.
      if (!(Math.abs(read.v[j]) <= 1)) return null;
    }
  }
  return i === bytes.length ? read : null;
}

export function unpackSteady(text: string): SteadyPath | null {
  const read = readPath(text);
  if (!read) return null;
  const { from, to, rows, t, v } = read;
  const frames = Array.from(t, (time, f): SteadyFrame => {
    const [x, y, turn, size, leanX, leanY] = v.subarray(f * VALUES, (f + 1) * VALUES);
    return { t: time, x, y, turn, size: Math.exp(size), leanX, leanY };
  });
  return { from, to, rows, frames };
}

// ─────────────────────────────────────────────────── what a frame is moved by ──

/** Says which file a path was found in. A copy of the file under another name is as good. */
export const steadyMark = (asset: Asset): string =>
  `${asset.size}-${Math.round(asset.duration * 1000)}-${asset.width}x${asset.height}`;

/** Whether the shaking can be taken out of this clip: a video with a file of its own that is not held. */
export const canSteady = (clip: Clip): boolean =>
  clip.type === 'video' && !!clip.assetId && !clip.seqId && !clip.freeze;

/** The path that is laid over the clip, wherever it is switched on or off. Null when there is none for its file. */
function pathOf(p: Project, clip: Clip): Read | null {
  const asset = clip.assetId ? p.assets[clip.assetId] : undefined;
  if (!clip.steady || clip.type !== 'video' || !asset || clip.steady.of !== steadyMark(asset)) return null;
  return readPath(clip.steady.path);
}

/**
 * What the frame of the file that is seen at the second `t` of it is moved by in this clip, or null when
 * it is drawn as it is. Beyond the path the frame at the end of it goes on being held to.
 */
export function steadyAt(p: Project, clip: Clip, t: number): SteadyMove | null {
  const { steady } = clip;
  if (!steady?.enabled || !(steady.strength > 0)) return null;
  const path = pathOf(p, clip);
  if (!path) return null;
  // The last frame that has begun by then. Times are rounded, each file by its own measure, so one
  // that begins a trace later has begun: the engine picks its frames by the same rule.
  let lo = 0;
  let hi = path.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const lasts = (mid < hi ? path.t[mid + 1] : path.t[mid] * 2 - path.t[mid - 1]) - path.t[mid];
    if (path.t[mid] <= t + Math.min(0.002, Math.max(lasts, 0.004) * 0.33)) lo = mid;
    else hi = mid - 1;
  }
  const k = Math.min(1, steady.strength);
  const [x, y, turn, size, leanX, leanY] = path.v.subarray(lo * VALUES, (lo + 1) * VALUES);
  return {
    ...{ x: x * k, y: y * k, turn: turn * k, size: Math.exp(size * k), leanX: leanX * k, leanY: leanY * k },
    zoom: 1 + (steady.zoom - 1) * k,
  };
}

/** `[a, b, c, d, e, f]` takes (x, y) to (ax + by + c, dx + ey + f). */
type Affine = [number, number, number, number, number, number];

/** Where a place in the picture of the file is seen in the steady one, both as shares of the picture. */
function matrixOf({ x, y, turn, size, leanX, leanY, zoom }: SteadyMove, aspect: number): Affine {
  const [c, s] = [Math.cos(turn) * size * zoom, Math.sin(turn) * size * zoom];
  const [a, b] = [c, -c * leanX - s * (1 - leanY)];
  const [d, e] = [s, -s * leanX + c * (1 - leanY)];
  const [u, v] = [zoom * x, zoom * y * aspect];
  return [a, b / aspect, 0.5 + u - a / 2 - b / aspect / 2, d * aspect, e, 0.5 + v - (d * aspect) / 2 - e / 2];
}

function inverse([a, b, c, d, e, f]: Affine): Affine {
  const det = a * e - b * d || 1;
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}

const through = ([a, b, c, d, e, f]: Affine, [x, y]: readonly [number, number]): [number, number] => [
  a * x + b * y + c,
  d * x + e * y + f,
];

/** Where a point of the picture of the file is seen once it is steady. `aspect` is its width over its height. */
export const outOfSteady = (move: SteadyMove, aspect: number, at: [number, number]): [number, number] =>
  through(matrixOf(move, aspect), at);

/** Which point of the picture of the file is seen at a place of the steady one. */
export const intoSteady = (move: SteadyMove, aspect: number, at: [number, number]): [number, number] =>
  through(inverse(matrixOf(move, aspect)), at);

/** The same for a shader: what it has to read at each place, as a matrix with its columns one after the other. */
export function steadyLookup(move: SteadyMove, aspect: number): number[] {
  const [a, b, c, d, e, f] = inverse(matrixOf(move, aspect));
  return [a, d, 0, b, e, 0, c, f, 1];
}

/** How much a frame moved like this has to be enlarged for none of its edges to be seen. */
export function zoomFor(move: Omit<SteadyMove, 'zoom'>, aspect: number): number {
  // Which place of the file is seen at a corner lies on a line, by how small the picture is drawn:
  // from the middle outwards. So it is asked at two places of it.
  const back = inverse(matrixOf({ ...move, zoom: 1 }, aspect));
  const middle = through(back, [0.5, 0.5]);
  let smallest = 1;
  for (const u of [0, 1])
    for (const v of [0, 1]) {
      const corner = through(back, [u, v]);
      for (const i of [0, 1]) {
        const way = corner[i] - middle[i];
        const room = (way > 0 ? 1 : 0) - middle[i];
        smallest = Math.min(smallest, way === 0 ? 1 : room / way);
      }
    }
  return smallest > 0 ? 1 / smallest : Infinity;
}

/** The zoom that `Steady.zoom` holds for these frames: enough for each of them, at every strength. */
export function zoomOver(frames: readonly SteadyFrame[], aspect: number): number {
  let zoom = 1;
  for (const f of frames)
    for (const k of [0.5, 1]) {
      const part = {
        ...{ x: f.x * k, y: f.y * k, turn: f.turn * k, size: f.size ** k },
        ...{ leanX: f.leanX * k, leanY: f.leanY * k },
      };
      zoom = Math.max(zoom, 1 + (zoomFor(part, aspect) - 1) / k);
    }
  return Math.ceil((zoom + ZOOM_SPARE) * 1000) / 1000;
}

// ─────────────────────────────────────────────────────────── a clip and its path ──

/** A stretch of a file, in seconds. */
interface Stretch {
  from: number;
  to: number;
}

/** A stretch that is to be looked at, and what it has to go by to fit what is there (`SteadyPath.rows`). */
export interface SteadyWanted extends Stretch {
  rows?: number;
}

/** What the clip shows of its file, with `spare` seconds more at both ends as far as the file goes. */
function shownOf(p: Project, clip: Clip, spare: number): Stretch {
  const { in: a, out: b } = sourceSpan(clip, p);
  const ends = clip.assetId ? (p.assets[clip.assetId]?.duration ?? 0) : 0;
  return { from: Math.max(0, a - spare), to: Math.max(0, Math.min(ends > 0 ? ends : Infinity, b + spare)) };
}

/**
 * The stretches of the file that have to be looked at before the clip is steady all along: none, one
 * when there is no path for its file yet, and up to two when it was pulled out beyond the one it has.
 */
export function missingSteady(p: Project, clip: Clip): SteadyWanted[] {
  if (!canSteady(clip)) return [];
  const path = pathOf(p, clip);
  const shown = shownOf(p, clip, 0);
  const wanted = shownOf(p, clip, STEADY_SPARE);
  if (!path || path.to <= shown.from || path.from >= shown.to) return [wanted];
  const nearly = 0.002;
  const out: SteadyWanted[] = [];
  const { rows } = path;
  if (shown.from < path.from - nearly) out.push({ from: wanted.from, to: path.from, rows });
  if (shown.to > path.to + nearly) out.push({ from: path.to, to: wanted.to, rows });
  return out;
}

/** The part of a path that lies in a stretch, with the frame that is seen where it begins. */
function part(path: SteadyPath, { from, to }: Stretch): SteadyPath {
  const { frames } = path;
  let first = 0;
  while (first + 1 < frames.length && frames[first + 1].t <= from) first++;
  let last = first + 1;
  while (last < frames.length && frames[last].t <= to) last++;
  // Where the path begins is counted from, so it is never after the first frame.
  const begins = Math.min(Math.max(path.from, from), frames[first].t);
  return { ...path, from: begins, to: Math.min(path.to, to), frames: frames.slice(first, last) };
}

/**
 * The path of a clip that a cut has just made, without what only the other side shows. The same object
 * when there is little to leave out: a path is not written again for nothing.
 */
export function steadyPiece(p: Project, clip: Clip): Steady | null {
  const { steady } = clip;
  const path = pathOf(p, clip);
  if (!steady || !path) return steady;
  const wanted = shownOf(p, clip, STEADY_SPARE);
  if (path.from > wanted.from - 1 && path.to < wanted.to + 1) return steady;
  return { ...steady, path: packSteady(part(unpackSteady(steady.path)!, wanted)) };
}

/** Two paths of the same file as one. Where both know a frame, the one that is there already stays as it is. */
function joined(old: SteadyPath, more: SteadyPath): SteadyPath {
  if (more.from > old.to + 0.002 || more.to < old.from - 0.002) return more;
  const first = old.frames[0].t - 0.001;
  const last = old.frames[old.frames.length - 1].t + 0.001;
  return {
    ...old,
    from: Math.min(old.from, more.from),
    to: Math.max(old.to, more.to),
    frames: [
      ...more.frames.filter((f) => f.t < first),
      ...old.frames,
      ...more.frames.filter((f) => f.t > last),
    ],
  };
}

/**
 * Lay what was found out over the clip `id`: with what it has already, when that is of the same file.
 * It keeps the strength it had. `strength` is for one that had none.
 *
 * Clips of one file that follow each other without a gap get one zoom, the largest: at a cut the picture
 * would jump in size otherwise.
 */
export function steadyClip(p: Project, id: ID, found: readonly SteadyPath[], strength = 1): Edit[] {
  const clip = p.clips[id];
  const asset = clip?.assetId ? p.assets[clip.assetId] : undefined;
  if (!clip || !asset || !canSteady(clip)) return [];
  const had = pathOf(p, clip) && clip.steady;
  let path = had ? unpackSteady(had.path) : null;
  const news = found.filter((more) => more.frames.length > 0);
  if (!news.length) return [];
  for (const more of news) path = path ? joined(path, more) : more;
  path = part(path!, shownOf(p, clip, STEADY_SPARE));
  const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 16 / 9;
  const steady: Steady = {
    ...DEFAULT_STEADY,
    strength: had ? had.strength : clamp(strength, 0, 1),
    zoom: Math.max(had?.zoom ?? 1, zoomOver(path.frames, aspect)),
    path: packSteady(path),
    of: steadyMark(asset),
  };
  // What follows without a gap on either side and is of the same file.
  const all = clipsOnTrack(p, clip.trackId);
  const here = all.findIndex((c) => c.id === id);
  const row: Clip[] = [];
  for (const way of [-1, 1])
    for (let i = here + way, last = clip; i >= 0 && i < all.length; last = all[i], i += way) {
      const [a, b] = way < 0 ? [all[i], last] : [last, all[i]];
      if (clipEnd(a) !== b.start || all[i].steady?.of !== steady.of) break;
      row.push(all[i]);
    }
  steady.zoom = Math.max(steady.zoom, ...row.map((c) => c.steady!.zoom));
  return [
    { op: 'updateClip', id, patch: { steady } },
    ...row
      .filter((c) => c.steady!.zoom < steady.zoom)
      .map((c): Edit => ({
        op: 'updateClip',
        id: c.id,
        patch: { steady: { ...c.steady!, zoom: steady.zoom } },
      })),
  ];
}
