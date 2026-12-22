/** Which clip lies under a point of the picture. */
import type { ClipLayer, FrameDesc, Layer, Project } from '@tandem/core';
import { layerCorners, layoutLayer, measureClip, type LayerBox } from '@tandem/engine';
import { pointInQuad, quadCovers } from './geometry';

type Point = [number, number];

/** A layer on screen, and the box its picture is laid out in. */
export interface Shown {
  layer: ClipLayer;
  box: LayerBox;
}

/**
 * The box of a layer in the frame it is drawn into, in sequence pixels: for a compound clip that
 * of its whole frame. Null for a clip that has no picture to measure. The frame of a compound
 * clip is as large as the project's, so one rule serves at every depth.
 */
export function boxOf(project: Project, layer: ClipLayer): LayerBox | null {
  const m = measureClip(layer.clip, project);
  if (!m) return null;
  return layoutLayer(layer, m.w, m.h, project.settings.width, project.settings.height, 1);
}

/** The clips of one layer that are on screen, topmost first: both clips of a transition are. */
const shownOf = (l: Layer): (ClipLayer | null)[] => (l.kind === 'clip' ? [l.layer] : [l.b, l.a]);

/**
 * Where a point of the frame falls in the frame a compound clip shows, which `box` lays out: the
 * way of `layerPoint` back, and mirrored as the clip is. Null for a picture without any extent.
 */
function pointInside(project: Project, { layer, box }: Shown, [x, y]: Point): Point | null {
  const w = box.boxW * box.sx;
  const h = box.boxH * box.sy;
  if (!w || !h) return null;
  const c = Math.cos(box.rotation);
  const s = Math.sin(box.rotation);
  const dx = x - box.px;
  const dy = y - box.py;
  const u = (c * dx + s * dy) / w + box.anchorX;
  const v = (c * dy - s * dx) / h + box.anchorY;
  const { width, height } = project.settings;
  const { flipH, flipV } = layer.clip;
  return [(flipH ? 1 - u : u) * width, (flipV ? 1 - v : v) * height];
}

/**
 * Whether one single picture of a layer takes in all of `points`, which `within` tells of a box.
 * A clip is taken by its box, whatever is cropped or masked away of it. A compound clip is only
 * where something inside it is: it is looked into, at the frame it shows, and what lies outside
 * its own frame does not count, as it is not drawn. An adjustment layer has no picture of its own.
 */
function takesIn(
  project: Project,
  layer: ClipLayer,
  points: Point[],
  within: (corners: Point[], points: Point[]) => boolean,
): boolean {
  if (layer.clip.type === 'adjustment') return false;
  // Nothing shown of a compound clip that is missing, or that would show itself.
  if (layer.inner === null) return false;
  const box = boxOf(project, layer);
  if (!box || !within(layerCorners(box), points)) return false;
  if (!layer.inner) return true;
  const inside: Point[] = [];
  for (const p of points) {
    const q = pointInside(project, { layer, box }, p);
    if (!q) return false;
    inside.push(q);
  }
  return layer.inner.layers.some((l) => shownOf(l).some((c) => !!c && takesIn(project, c, inside, within)));
}

const holdsPoint = (corners: Point[], [[x, y]]: Point[]): boolean => pointInQuad(corners, x, y);

/**
 * The topmost clip of the open timeline whose picture lies at a point of the frame, in sequence
 * pixels. Through a compound clip that has nothing there, the clip under it is found. Clips on a
 * locked track are passed over; a lock inside a compound clip has no say in whether the compound
 * clip itself can be taken.
 */
export function shownAt(project: Project, frame: FrameDesc, x: number, y: number): Shown | null {
  for (let i = frame.layers.length - 1; i >= 0; i--) {
    for (const layer of shownOf(frame.layers[i])) {
      if (!layer || project.tracks[layer.clip.trackId]?.locked) continue;
      if (!takesIn(project, layer, [[x, y]], holdsPoint)) continue;
      const box = boxOf(project, layer);
      if (box) return { layer, box };
    }
  }
  return null;
}

/**
 * Whether `over` hides all of the picture of `under`, so that no spot of that is left to take it
 * by. A compound clip does where one picture inside it does.
 */
export const hides = (project: Project, over: Shown, under: Shown): boolean =>
  takesIn(project, over.layer, layerCorners(under.box), quadCovers);
