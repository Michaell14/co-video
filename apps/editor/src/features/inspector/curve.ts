/**
 * The curve by which a value goes from one keyframe to the next: which keyframes the panel is about,
 * what the ready-made curves are, and where a handle comes to lie (`CurveSection.tsx` shows it).
 *
 * A curve belongs to the keyframe it begins at. The panel is about the stretch the playhead stands in,
 * from one keyframe to the next of the same property. A clip shows the keyframes of all its properties
 * as one row of marks, so what begins at one mark is taken together: position and size that were set at
 * the same moment move by the same curve unless one of them is chosen alone.
 */
import {
  clamp,
  EASING_BEZIERS,
  applyEasing,
  getEffectDef,
  LOOK_ID,
  maskPath,
  type Clip,
  type Easing,
  type ID,
} from '@tandem/core';
import { isAnimatable } from '../timeline/keyframes';

export type Bezier = [number, number, number, number];

/** The ready-made ones, in the order they are offered. */
export const CURVES: { value: Easing; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'hold', label: 'Hold' },
  { value: 'easeIn', label: 'Ease in' },
  { value: 'easeOut', label: 'Ease out' },
  { value: 'easeInOut', label: 'Ease in-out' },
  { value: [0.34, 1.5, 0.64, 1], label: 'Overshoot' },
];

/** How far a handle goes below where the value begins and above where it ends, in shares of the way. */
export const LOW = -0.5;
export const HIGH = 1.5;

/** The curve as its two handles. A straight line has them on it, and one that waits has none. */
export function handlesOf(e: Easing): Bezier | null {
  if (e === 'hold') return null;
  if (e === 'linear') return [0.33, 0.33, 0.67, 0.67];
  return typeof e === 'string' ? ([...EASING_BEZIERS[e]] as Bezier) : e;
}

export const sameCurve = (a: Easing, b: Easing): boolean =>
  a === b || String(handlesOf(a)) === String(handlesOf(b));

/** What the curve is called, for whoever hears it. */
export const nameOfCurve = (e: Easing): string =>
  CURVES.find(({ value }) => sameCurve(value, e))?.label ?? 'A curve of your own';

// ─────────────────────────────────────────────────────── what it is about ──

/** A keyframe with a later one on the same property. */
export interface Stretch {
  id: ID;
  path: string;
  /** Where it begins and ends, in frames from the clip's start. */
  t: number;
  to: number;
  e: Easing;
}

/** Properties that are one thing to whoever sets them. */
const PAIRS: Record<string, { group: string; one: string }> = {
  x: { group: 'Position', one: 'Position X' },
  y: { group: 'Position', one: 'Position Y' },
  scaleX: { group: 'Scale', one: 'Scale X' },
  scaleY: { group: 'Scale', one: 'Scale Y' },
  rotation: { group: 'Rotation', one: 'Rotation' },
  opacity: { group: 'Opacity', one: 'Opacity' },
  cropL: { group: 'Crop', one: 'Crop left' },
  cropT: { group: 'Crop', one: 'Crop top' },
  cropR: { group: 'Crop', one: 'Crop right' },
  cropB: { group: 'Crop', one: 'Crop bottom' },
  volume: { group: 'Volume', one: 'Volume' },
  pan: { group: 'Pan', one: 'Pan' },
  [maskPath('x')]: { group: 'Mask position', one: 'Mask X' },
  [maskPath('y')]: { group: 'Mask position', one: 'Mask Y' },
  [maskPath('w')]: { group: 'Mask size', one: 'Mask width' },
  [maskPath('h')]: { group: 'Mask size', one: 'Mask height' },
  [maskPath('rotation')]: { group: 'Mask rotation', one: 'Mask rotation' },
};

/** What a property is chosen under: position in both directions is one thing, a setting of an effect another. */
export const groupOf = (path: string): string => PAIRS[path]?.group ?? path;

/** What the properties of one group are called, those of them that are there. */
function nameOf(clip: Clip, paths: readonly string[]): string {
  const [path] = paths;
  const pair = PAIRS[path];
  if (pair) return paths.length > 1 ? pair.group : pair.one;
  const [, id, key] = path.split(':');
  const fx = clip.effects.find((e) => e.id === id);
  const def = fx && getEffectDef(fx.type);
  if (id === LOOK_ID || !def) return 'Look';
  const param = def.params.find((p) => p.key === key)?.label;
  return param ? `${def.name}: ${param}` : def.name;
}

/** Every stretch of a clip that lies in it, in part at least. */
export function stretchesOf(clip: Clip): Stretch[] {
  const all: Stretch[] = [];
  for (const [path, keys] of Object.entries(clip.keyframes)) {
    if (!isAnimatable(clip, path)) continue;
    for (let i = 0; i + 1 < keys.length; i++) {
      const [a, b] = [keys[i], keys[i + 1]];
      if (b.t > 0 && a.t < clip.duration && b.t > a.t)
        all.push({ id: clip.id, path, t: a.t, to: b.t, e: a.e });
    }
  }
  return all;
}

/** Whether anything moves in a clip from one keyframe to another. */
export const hasCurve = (clip: Clip): boolean => stretchesOf(clip).length > 0;

/**
 * The stretches the panel is about for one clip, with the playhead on its frame `at`: those that hold it,
 * of these the ones that began last. Beside them all, as on the last keyframe, it is the nearest.
 */
export function stretchesAt(clip: Clip, at: number, group: string | null): Stretch[] {
  const all = stretchesOf(clip).filter(({ path }) => !group || groupOf(path) === group);
  const away = ({ t, to }: Stretch): number => (at < t ? t - at : at >= to ? at - to + 1 : 0);
  let best: Stretch | null = null;
  for (const s of all)
    if (!best || away(s) < away(best) || (away(s) === away(best) && s.t > best.t)) best = s;
  const from = best;
  return from ? all.filter((s) => s.t === from.t && away(s) === away(from)) : [];
}

/**
 * What to choose where the curve was asked for at one mark of a clip. Mostly nothing: what begins there is
 * what the panel shows. Where a property only ends there it is that one, and not another that is on its way.
 */
export function groupAtMark(clip: Clip, t: number): string | null {
  const all = stretchesOf(clip);
  if (all.some((s) => s.t === t)) return null;
  const ends = all.find((s) => s.to === t);
  return ends ? groupOf(ends.path) : null;
}

/** What can be chosen of the clips: everything that begins at the mark, or one property alone. */
export function groupsOf(clips: readonly Clip[]): { group: string; name: string }[] {
  const found = new Map<string, { clip: Clip; paths: Set<string> }>();
  for (const clip of clips)
    for (const { path } of stretchesOf(clip)) {
      const group = groupOf(path);
      const entry = found.get(group) ?? { clip, paths: new Set() };
      if (clip === entry.clip || PAIRS[path]) entry.paths.add(path);
      found.set(group, entry);
    }
  // In the order of the panel, with the settings of effects after them.
  const names = Object.values(PAIRS).map((p) => p.group);
  const place = (group: string): number => (names.includes(group) ? names.indexOf(group) : names.length);
  return [...found]
    .map(([group, { clip, paths }]) => ({ group, name: nameOf(clip, [...paths]) }))
    .sort((a, b) => place(a.group) - place(b.group));
}

// ─────────────────────────────────────────────────────────── the drawing ──

interface Box {
  width: number;
  height: number;
}

/** Where a share of the way lies in a drawing, from the top. The room over and under it is for the handles. */
export const upTo = (v: number, height: number, low = LOW, high = HIGH): number =>
  (1 - (v - low) / (high - low)) * height;

/** The curve as a path. `low` and `high` are the shares of the way at the bottom and the top of the box. */
export function curveLine(e: Easing, { width, height }: Box, low = LOW, high = HIGH): string {
  const y = (v: number): string => upTo(v, height, low, high).toFixed(2);
  if (e === 'hold') return `M0 ${y(0)}H${width}V${y(1)}`;
  const h = handlesOf(e)!;
  return `M0 ${y(0)}C${(h[0] * width).toFixed(2)} ${y(h[1])} ${(h[2] * width).toFixed(2)} ${y(h[3])} ${width} ${y(1)}`;
}

/** How far along the stretch the playhead is, and how far the value has come. Null when it is not on it. */
export function dotOf({ t, to, e }: Stretch, at: number): { x: number; y: number } | null {
  if (at < t || at > to) return null;
  const x = (at - t) / (to - t);
  return { x, y: x === 1 ? 1 : applyEasing(e, x) };
}

/** Which of the two handles a place in the box is nearer to. Where both lie at one place it is the second. */
export function nearerHandle(h: Bezier, x: number, y: number, { width, height }: Box): 0 | 1 {
  const away = (i: 0 | 1): number => Math.hypot(h[i * 2] * width - x, upTo(h[i * 2 + 1], height) - y);
  return away(0) < away(1) ? 0 : 1;
}

const hundredths = (v: number): number => Math.round(v * 100) / 100 + 0;

/** The curve with one of its handles at another place, as far as a handle goes. */
export function withHandle(h: Bezier, i: 0 | 1, x: number, y: number): Bezier {
  const next = [...h] as Bezier;
  next[i * 2] = hundredths(clamp(x, 0, 1));
  next[i * 2 + 1] = hundredths(clamp(y, LOW, HIGH));
  return next;
}

/** How near a handle has to come, in pixels, to be drawn to where the curve begins or ends flat. */
const PULL = 5;

/**
 * The curve while a handle is dragged by so many pixels from where the press found it. It is drawn to
 * the height at which the value begins and the one at which it ends: there the movement starts or stops
 * softly. With `free` it is not.
 */
export function dragHandle(
  from: Bezier,
  i: 0 | 1,
  dx: number,
  dy: number,
  { width, height }: Box,
  free: boolean,
): Bezier {
  const perUnit = height / (HIGH - LOW);
  let y = from[i * 2 + 1] - dy / perUnit;
  if (!free) for (const flat of [0, 1]) if (Math.abs(y - flat) * perUnit <= PULL) y = flat;
  return withHandle(from, i, from[i * 2] + dx / width, y);
}

/** The curve after an arrow key on a handle: a hundredth, or a tenth with Shift. Undefined for other keys. */
export function keyHandle(h: Bezier, i: 0 | 1, key: string, shift: boolean): Bezier | undefined {
  const by = shift ? 0.1 : 0.01;
  const [x, y] = [h[i * 2], h[i * 2 + 1]];
  switch (key) {
    case 'ArrowLeft':
      return withHandle(h, i, x - by, y);
    case 'ArrowRight':
      return withHandle(h, i, x + by, y);
    case 'ArrowDown':
      return withHandle(h, i, x, y - by);
    case 'ArrowUp':
      return withHandle(h, i, x, y + by);
    default:
      return undefined;
  }
}

/** A handle as it is read out. */
export const describeHandle = (h: Bezier, i: 0 | 1): string =>
  `${Math.round(h[i * 2] * 100)}% of the time, ${Math.round(h[i * 2 + 1] * 100)}% of the way`;
