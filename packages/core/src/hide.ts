/**
 * Hiding an area of the picture: a face, a number plate, a password.
 *
 * It is an effect of the clip (`hideArea` in `effects.ts`) and not a layer over it. The area lies in
 * the clip's own picture, so it stays on what it hides when the clip is zoomed, moved, cropped, cut,
 * made faster, copied or put into a compound clip, and when it goes over into the next clip. A layer
 * would stay where it is while the face goes on without it. A title over the clip is seen as before,
 * because only the picture of the clip is covered.
 *
 * Whoever wants everything that is seen at a place covered, titles too, gets a layer after all
 * (`hideOverAll`), with the same effect.
 */
import { HIDE_AREA, defaultParams, getEffectDef, isHiding } from './effects';
import { newId } from './ids';
import { animated, fxPath } from './keyframes';
import { canMove, pictureBox, poseAt } from './moves';
import { addGenerator, areasKept, carryKeyframes, writeProp } from './ops';
import { clipEnd, clipsOnTrack, isRegionFree, sourceTimeAt, tracksOf } from './query';
import { everySequence, trackFor } from './sequences';
import { intoSteady, outOfSteady, steadyAt, type SteadyMove } from './steady';
import type { Clip, Edit, EffectInstance, ID, Project } from './types';
import { clamp } from './util';

export type HideStyle = 'blocks' | 'blur' | 'solid';
export type HideShape = 'oval' | 'rect';

/** An area as it is seen in the film: its middle, its size and its corners, as shares of the film. */
export interface HiddenArea {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Top left, top right, bottom right, bottom left of the area, before it was turned with the clip. */
  corners: [number, number][];
}

type Point = [number, number];

const DEG = Math.PI / 180;

/** What an effect sees of a clip is its picture. Of a layer and a title it is the film itself. */
const inFilm = (clip: Clip): boolean => !canMove(clip);

/**
 * Where a point of the film lies on a clip as it is seen, mirrored and all, at the frame `frame` of the
 * timeline, both as shares: what its crop and its mask are counted in.
 */
export function intoLayer(p: Project, clip: Clip, frame: number, [x, y]: Point): Point {
  if (inFilm(clip)) return [x, y];
  const { width: W, height: H } = p.settings;
  const t = frame - clip.start;
  const a = poseAt(clip, t);
  const box = pictureBox(p, clip);
  const turn = animated(clip, 'rotation', t, clip.rotation) * DEG;
  const dx = (x - 0.5 - a.x) * W - (clip.anchorX - 0.5) * box.w;
  const dy = (y - 0.5 - a.y) * H - (clip.anchorY - 0.5) * box.h;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return [
    clip.anchorX + (c * dx + s * dy) / (box.w * a.scaleX || 1),
    clip.anchorY + (c * dy - s * dx) / (box.h * a.scaleY || 1),
  ];
}

/** The way back from `intoLayer`. */
export function outOfLayer(p: Project, clip: Clip, frame: number, [u, v]: Point): Point {
  if (inFilm(clip)) return [u, v];
  const { width: W, height: H } = p.settings;
  const t = frame - clip.start;
  const a = poseAt(clip, t);
  const box = pictureBox(p, clip);
  const turn = animated(clip, 'rotation', t, clip.rotation) * DEG;
  const dx = (u - clip.anchorX) * box.w * a.scaleX;
  const dy = (v - clip.anchorY) * box.h * a.scaleY;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return [
    0.5 + a.x + ((clip.anchorX - 0.5) * box.w + c * dx - s * dy) / W,
    0.5 + a.y + ((clip.anchorY - 0.5) * box.h + s * dx + c * dy) / H,
  ];
}

/**
 * Where a point of the film lies in the picture of a clip at the frame `frame` of the timeline, both
 * as shares: what the place of an effect is counted in. Outside 0…1 there is nothing of the picture.
 */
export function intoPicture(p: Project, clip: Clip, frame: number, at: Point): Point {
  if (inFilm(clip)) return at;
  const [u, v] = intoLayer(p, clip, frame, at);
  const shown: Point = [clip.flipH ? 1 - u : u, clip.flipV ? 1 - v : v];
  const move = steadyOf(p, clip, frame);
  return move ? intoSteady(move, aspectOf(p, clip), shown) : shown;
}

/** Where a point of the picture of a clip is seen in the film at the frame `frame`: the way back from `intoPicture`. */
export function outOfPicture(p: Project, clip: Clip, frame: number, at: Point): Point {
  if (inFilm(clip)) return at;
  const move = steadyOf(p, clip, frame);
  const [u, v] = move ? outOfSteady(move, aspectOf(p, clip), at) : at;
  return outOfLayer(p, clip, frame, [clip.flipH ? 1 - u : u, clip.flipV ? 1 - v : v]);
}

/** What the picture of the file is moved by at this frame of the timeline, while its shaking is taken out. */
const steadyOf = (p: Project, clip: Clip, frame: number): SteadyMove | null =>
  clip.steady ? steadyAt(p, clip, sourceTimeAt(clip, frame - clip.start, p)) : null;
const aspectOf = (p: Project, clip: Clip): number => {
  const { w, h } = pictureShape(p, clip);
  return w / h;
};

/** The size of the picture an effect of the clip works on, in any unit: only its shape matters. */
export function pictureShape(p: Project, clip: Clip): { w: number; h: number } {
  const asset = !inFilm(clip) && clip.assetId ? p.assets[clip.assetId] : undefined;
  if (asset && asset.width > 0 && asset.height > 0) return { w: asset.width, h: asset.height };
  return { w: p.settings.width, h: p.settings.height };
}

const areaOf = (clip: Clip, fx: EffectInstance, frame: number) => {
  const at = (key: string, fallback: number): number => {
    const v = fx.params[key];
    return animated(clip, fxPath(fx.id, key), frame - clip.start, typeof v === 'number' ? v : fallback);
  };
  return { x: at('x', 0.5), y: at('y', 0.5), w: at('w', 0.25), h: at('h', 0.4), turn: at('turn', 0) };
};

/** Where a hidden area is seen in the film at `frame`: what its frame and handles in the viewer go by. */
export function hiddenAt(p: Project, clip: Clip, effectId: ID, frame: number): HiddenArea | null {
  const fx = clip.effects.find((e) => e.id === effectId && isHiding(e));
  if (!fx) return null;
  const { x, y, w, h, turn } = areaOf(clip, fx, frame);
  const shape = pictureShape(p, clip);
  const [c, s] = [Math.cos(turn * DEG), Math.sin(turn * DEG)];
  const seen = (ax: number, ay: number): Point => {
    const [dx, dy] = [(ax * w * shape.w) / 2, (ay * h * shape.h) / 2];
    return outOfPicture(p, clip, frame, [x + (c * dx - s * dy) / shape.w, y + (s * dx + c * dy) / shape.h]);
  };
  const [mx, my] = outOfPicture(p, clip, frame, [x, y]);
  const corners = [seen(-1, -1), seen(1, -1), seen(1, 1), seen(-1, 1)];
  const { width: W, height: H } = p.settings;
  const long = (a: Point, b: Point): number => Math.hypot((a[0] - b[0]) * W, (a[1] - b[1]) * H);
  return { x: mx, y: my, w: long(corners[0], corners[1]) / W, h: long(corners[1], corners[2]) / H, corners };
}

/** A place in the film, as shares of it: its middle and its size. */
export interface FilmArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What an area gets when nobody has said how large: the size of a face in a picture of somebody talking. */
export const FACE: FilmArea = { x: 0.5, y: 0.4, w: 0.2, h: 0.45 };

/** The smallest side of an area, as a share of the picture. The control does not go lower. */
const LEAST = 0.01;

/** The settings of the effect for an area that is seen in the film at `frame`, and stands upright there. */
function placed(
  p: Project,
  clip: Clip,
  frame: number,
  area: FilmArea,
): Record<'x' | 'y' | 'w' | 'h' | 'turn', number> {
  const [x, y] = intoPicture(p, clip, frame, [area.x, area.y]);
  const shape = pictureShape(p, clip);
  // How long a step across and down the film is in the picture, in the unit of its shape.
  const step = (dx: number, dy: number): Point => {
    const [u, v] = intoPicture(p, clip, frame, [area.x + dx, area.y + dy]);
    return [(u - x) * shape.w, (v - y) * shape.h];
  };
  const across = step(area.w, 0);
  const down = step(0, area.h);
  const turn = Math.atan2(across[1], across[0]) / DEG;
  // Turned over sideways, across is the other way round; the area is the same either way.
  const upright = turn > 90 ? turn - 180 : turn <= -90 ? turn + 180 : turn;
  // To a millionth of the picture: what is read there was 0.2 before it went into the picture and back.
  const tidy = (v: number): number => Math.round(v * 1e6) / 1e6 || 0;
  return {
    x: tidy(x),
    y: tidy(y),
    w: tidy(clamp(Math.hypot(...across) / shape.w, LEAST, 1)),
    h: tidy(clamp(Math.hypot(...down) / shape.h, LEAST, 1)),
    turn: tidy(upright),
  };
}

export interface HideOptions {
  style?: HideStyle;
  shape?: HideShape;
  /** 0…1. Also at 0 nobody is known any more. */
  strength?: number;
  /** Where it is seen in the film. `FACE` without it. */
  area?: FilmArea;
}

export interface HideResult {
  edits: Edit[];
  /** The clip that has the effect now, and the effect. Null when nothing was hidden. */
  clipId: ID | null;
  effectId: ID | null;
  why: 'locked' | 'no picture' | 'outside' | null;
}

const effect = (opts: HideOptions, params: Record<string, number>): EffectInstance => ({
  id: newId(),
  type: HIDE_AREA,
  enabled: true,
  params: {
    ...defaultParams(getEffectDef(HIDE_AREA)!.params),
    ...params,
    ...(opts.style && { style: opts.style }),
    ...(opts.shape && { shape: opts.shape }),
    ...(opts.strength !== undefined && { strength: clamp(opts.strength, 0, 1) }),
  },
});

/**
 * Hide an area of the clip `id`, all along the clip. `area` is where it is seen at `frame`. The effect
 * goes before the others of the clip: what bends or shifts the picture then takes the cover along.
 */
export function hideArea(p: Project, id: ID, frame: number, opts: HideOptions = {}): HideResult {
  const clip = p.clips[id];
  const none = { edits: [], clipId: null, effectId: null };
  if (!clip || !(canMove(clip) || clip.type === 'adjustment')) return { ...none, why: 'no picture' };
  if (p.tracks[clip.trackId]?.locked) return { ...none, why: 'locked' };
  const at = clamp(frame, clip.start, clipEnd(clip) - 1);
  const to = placed(p, clip, at, opts.area ?? FACE);
  // Drawn on the bars beside the picture, where nothing of the clip would be covered.
  const beside = (middle: number, size: number): boolean => Math.abs(middle - 0.5) >= 0.5 + size;
  const shape = pictureShape(p, clip);
  const [long, high] = [(to.w * shape.w) / 2, (to.h * shape.h) / 2];
  const [c, s] = [Math.abs(Math.cos(to.turn * DEG)), Math.abs(Math.sin(to.turn * DEG))];
  if (beside(to.x, (c * long + s * high) / shape.w) || beside(to.y, (s * long + c * high) / shape.h))
    return { ...none, why: 'outside' };
  const fx = effect(opts, to);
  const patch = { effects: [fx, ...clip.effects] };
  return { edits: [{ op: 'updateClip', id, patch }], clipId: id, effectId: fx.id, why: null };
}

/**
 * Hide an area of the film itself over [start, end), whatever is seen there: a layer over all there
 * is, or with `titles: 'seen'` under the titles and shapes that lie over the pictures. It stays where
 * it is when a clip under it is moved or zoomed, so `hideArea` is the better way to hide something in
 * a recording.
 */
export function hideOverAll(
  p: Project,
  start: number,
  end: number,
  opts: HideOptions & { titles?: 'seen' | 'hidden' } = {},
): HideResult {
  const { x, y, w, h } = opts.area ?? FACE;
  const fx = effect(opts, { x, y, w: clamp(w, LEAST, 1), h: clamp(h, LEAST, 1), turn: 0 });
  const duration = Math.max(1, Math.round(end - start));
  const lanes = tracksOf(p).video;
  const holds = lanes.map((t) => clipsOnTrack(p, t.id).filter((c) => c.start < end && clipEnd(c) > start));
  const top = holds.findLastIndex((clips) => clips.some((c) => c.type !== 'text' && c.type !== 'shape'));
  const title = holds.findIndex((clips, i) => i > top && clips.length > 0);
  const at = opts.titles === 'seen' && title >= 0 ? title : lanes.length;
  const under = lanes[at - 1];
  let trackId: ID;
  const edits: Edit[] = [];
  // The track right below may have room, but not one that is hidden or locked.
  if (under && !under.locked && !under.hidden && isRegionFree(p, under.id, start, start + duration))
    trackId = under.id;
  else {
    const over = lanes[at];
    const order = !under
      ? over
        ? over.order - 1
        : 0
      : over
        ? (under.order + over.order) / 2
        : under.order + 1;
    const track = trackFor(p, 'video', order);
    edits.push({ op: 'addTrack', track });
    p = { ...p, tracks: { ...p.tracks, [track.id]: track } };
    trackId = track.id;
  }
  const made = addGenerator(p, 'adjustment', {
    frame: start,
    duration,
    trackId,
    init: { name: 'Hidden area', effects: [fx] },
  });
  return { edits: [...edits, ...made.edits], clipId: made.created[0], effectId: fx.id, why: null };
}

/**
 * The patch that puts a hidden area where `area` is in the film at `frame`, counted as `hiddenAt` counts
 * it: what a drag in the viewer does. However the area is turned, it stays that way. A setting that has
 * keyframes gets one there, the others change for the whole clip.
 */
export function moveHidden(
  p: Project,
  clip: Clip,
  effectId: ID,
  frame: number,
  area: FilmArea,
): Partial<Clip> {
  const fx = clip.effects.find((e) => e.id === effectId && isHiding(e));
  const seen = hiddenAt(p, clip, effectId, frame);
  if (!fx || !seen) return {};
  const own = areaOf(clip, fx, frame);
  const [x, y] = intoPicture(p, clip, frame, [area.x, area.y]);
  const side = (now: number, was: number, param: number): number =>
    was > 0 ? clamp((param * now) / was, LEAST, 1) : param;
  const to = { x, y, w: side(area.w, seen.w, own.w), h: side(area.h, seen.h, own.h) };
  let now = clip;
  for (const [key, value] of Object.entries(to))
    now = { ...now, ...writeProp(now, fxPath(effectId, key), value, frame - clip.start) };
  return { effects: now.effects, keyframes: now.keyframes };
}

/**
 * The clips that show the same file or compound clip and do not hide this area, on every timeline of
 * the project. What is hidden in one of them is still seen in these: whoever hides a password is told so.
 */
export function shownElsewhere(p: Project, id: ID, effectId: ID): ID[] {
  const clip = p.clips[id];
  const fx = clip?.effects.find((e) => e.id === effectId && isHiding(e));
  if (!clip || !fx || !canMove(clip)) return [];
  const out: ID[] = [];
  const all = everySequence(p);
  for (const seq of [p.seq, ...Object.keys(all).filter((s) => s !== p.seq)])
    for (const c of Object.values(all[seq]?.clips ?? {})) {
      const same = c.assetId === clip.assetId && (c.seqId ?? null) === (clip.seqId ?? null);
      if (c.id === id || !canMove(c) || !same) continue;
      if (!c.effects.some((e) => e.id === effectId && e.enabled)) out.push(c.id);
    }
  return out;
}

/**
 * Hide the same area in other clips of the same file on the open timeline: where it was in the picture
 * at a moment of the file, it is in every one of them. Before and after what the clip shows of the file
 * it stays where it was at the end of its way. Clips on locked tracks are left as they are, and so are
 * those on other timelines; both come back in `left`.
 */
export function hideThereToo(
  p: Project,
  id: ID,
  effectId: ID,
  ids: readonly ID[],
): { edits: Edit[]; changed: ID[]; left: ID[] } {
  const clip = p.clips[id];
  const fx = clip?.effects.find((e) => e.id === effectId && isHiding(e));
  const out = { edits: [] as Edit[], changed: [] as ID[], left: [] as ID[] };
  if (!clip || !fx) return out;
  for (const other of ids) {
    const c = p.clips[other];
    if (other === id) continue;
    if (!c || p.tracks[c.trackId]?.locked) {
      out.left.push(other);
      continue;
    }
    const keyframes = { ...c.keyframes };
    for (const [path, kfs] of Object.entries(clip.keyframes))
      if (path.startsWith(`fx:${effectId}:`)) keyframes[path] = carryKeyframes(p, clip, c, kfs);
    const effects = [{ ...fx, params: { ...fx.params } }, ...c.effects.filter((e) => e.id !== effectId)];
    const only = { ...clip, effects: [fx] };
    out.edits.push({
      op: 'updateClip',
      id: other,
      patch: { effects, keyframes: areasKept(p, only, { ...c, effects, keyframes }) },
    });
    out.changed.push(other);
  }
  return out;
}
