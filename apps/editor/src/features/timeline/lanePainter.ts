/**
 * Paints the canvas of a lane, and of one that is painted already only the stretches that have
 * changed. A step of a drag changes one clip of a lane that may hold a thousand, and a thumbnail
 * that arrives is shown by a few of them.
 */
import type { Clip, Ducking, ID, Project } from '@tandem/core';
import { asHeard } from '../../state/crossfades';
import type { PauseMarks } from '../../state/pausesPanel';
import { filesOf, sameInside } from './compoundLook';
import { isMedia, sameMarks, type BarMarks } from './laneBars';
import { drawLane } from './laneCanvas';
import { clipWidth, isBar, sameTimeline } from './layout';
import type { TimelineMedia } from './mediaCache';

/** Everything the painting of a lane reads, but for what the two caches tell of. */
export interface LanePicture {
  project: Project;
  clips: readonly Clip[];
  width: number;
  height: number;
  scrollX: number;
  ppf: number;
  offline: ReadonlySet<ID>;
  /** Where the track goes down while somebody speaks: the same object until that changes. */
  ducking: Ducking | null;
  /** The pauses that are marked on the clips: the same object until there are others. */
  pauses?: PauseMarks | null;
  /** The clips show their own level lines. They do not while the line of their track is shown. */
  levels: boolean;
  /** What is marked on the clips too narrow for an element, and which of them have one all the same. */
  marks: BarMarks;
}

/** A stretch of a lane, from its left end to its right, in CSS pixels of the canvas. */
export type Span = readonly [from: number, to: number];

/** How far in front of a clip and behind it its stretch goes, for its rounded corners and its edge. */
const BEFORE = 3;
const BEHIND = 4;
/** Bars that touch are drawn as one, so the one beside a bar that changes may get an edge or lose one. */
const BESIDE = 8;
/** Stretches nearer to each other than this, in pixels, are painted as one. */
const NEAR = 16;
/** With more stretches than this one around all of them is painted: each costs a pass over the clips. */
const MOST = 8;

/** Whether the two are seen alike as a whole, so that they can only differ in some of their clips. */
function sameView(a: LanePicture, b: LanePicture): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.scrollX === b.scrollX &&
    a.ppf === b.ppf &&
    a.ducking === b.ducking &&
    a.pauses === b.pauses &&
    a.levels === b.levels &&
    sameTimeline(a.project.settings, b.project.settings)
  );
}

/** Whether the canvas shows anything of the clip. Titles, shapes and the like are elements alone, but for bars. */
const onCanvas = (c: Clip, { ppf }: LanePicture): boolean => isMedia(c) || isBar(c, ppf);

/** Whether the files of a clip that is in both pictures are as they were. */
function sameFiles(a: LanePicture, b: LanePicture, c: Clip): boolean {
  if (c.seqId != null) return sameInside(a, b, c);
  if (!c.assetId || (a.project.assets === b.project.assets && a.offline === b.offline)) return true;
  return (
    a.project.assets[c.assetId] === b.project.assets[c.assetId] &&
    a.offline.has(c.assetId) === b.offline.has(c.assetId)
  );
}

/** Whether a sound that is itself the same has the same fades: a crossfade beside it covers one. */
function sameFades(a: LanePicture, at: number, b: LanePicture, index: number): boolean {
  const c = b.clips[index];
  if (c.type !== 'audio' || !(c.fadeIn || c.fadeOut)) return true;
  const [was, is] = [asHeard(a.clips, at), asHeard(b.clips, index)];
  return was === is || (was.fadeIn === is.fadeIn && was.fadeOut === is.fadeOut);
}

const spanOf = (c: Clip, { ppf, scrollX }: LanePicture): Span => {
  const x = c.start * ppf - scrollX;
  const [before, behind] = isBar(c, ppf) ? [BESIDE, BESIDE] : [BEFORE, BEHIND];
  return [x - before, x + clipWidth(c.duration, ppf) + behind];
};

/** The stretches in which two pictures of a lane differ, in the order of their clips; null for all of it. */
export function damage(a: LanePicture, b: LanePicture): Span[] | null {
  if (!sameView(a, b)) return null;
  const spans: Span[] = [];
  const was = new Map<ID, number>();
  if (a.clips !== b.clips) a.clips.forEach((c, i) => was.set(c.id, i));
  b.clips.forEach((c, i) => {
    const at = (a.clips === b.clips ? i : was.get(c.id)) ?? -1;
    was.delete(c.id);
    const old = a.clips[at] as Clip | undefined;
    if (old === c) {
      if (!onCanvas(c, b)) return;
      const same =
        sameFiles(a, b, c) &&
        sameFades(a, at, b, i) &&
        (!isBar(c, b.ppf) || sameMarks(a.marks, b.marks, c.id));
      if (!same) spans.push(spanOf(c, b));
      return;
    }
    if (old && onCanvas(old, b)) spans.push(spanOf(old, b));
    if (onCanvas(c, b)) spans.push(spanOf(c, b));
  });
  for (const at of was.values()) if (onCanvas(a.clips[at], b)) spans.push(spanOf(a.clips[at], b));
  return spans;
}

/**
 * Whether there is nothing to paint between two pictures of a lane. Each step of an edit makes a new
 * project, and most lanes of it are as they were.
 */
export const samePicture = (a: LanePicture, b: LanePicture): boolean => damage(a, b)?.length === 0;

/** What of `spans` is in a lane `width` wide, in order and joined where they meet; null is all of it. */
export function merged(spans: readonly Span[] | null, width: number): Span[] {
  if (!spans) return [[0, width]];
  const inside = spans
    .map(([from, to]): Span => [Math.max(0, from), Math.min(width, to)])
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [from, to] of inside) {
    const last = out.at(-1);
    if (last && from <= last[1] + NEAR) out[out.length - 1] = [last[0], Math.max(last[1], to)];
    else out.push([from, to]);
  }
  return out.length > MOST ? [[out[0][0], out[out.length - 1][1]]] : out;
}

export class LanePainter {
  /** What is on the canvas, and which canvas that is. */
  private last: LanePicture | null = null;
  private canvas: HTMLCanvasElement | null = null;

  constructor(private readonly media: TimelineMedia) {}

  /** Bring the canvas to `next`. Where nothing differs from what is on it, nothing is painted. */
  paint(canvas: HTMLCanvasElement, next: LanePicture): void {
    const spans = this.last && this.canvas === canvas ? damage(this.last, next) : null;
    this.last = next;
    this.canvas = canvas;
    this.draw(canvas, next, spans);
  }

  /** Thumbnails or a waveform of these files have come; null says that it may be any of them. */
  arrived(files: ReadonlySet<ID> | null): void {
    const { last, canvas } = this;
    if (!last || !canvas) return;
    const shows = (c: Clip): boolean =>
      c.seqId != null
        ? Array.from(filesOf(last.project, c)).some((id) => files!.has(id))
        : !!c.assetId && files!.has(c.assetId);
    this.draw(canvas, last, files && last.clips.filter(shows).map((c) => spanOf(c, last)));
  }

  private draw(canvas: HTMLCanvasElement, picture: LanePicture, spans: readonly Span[] | null): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(picture.width * dpr));
    const h = Math.max(1, Math.round(picture.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      // Setting the size empties it.
      canvas.width = w;
      canvas.height = h;
      spans = null;
    }
    const stretches = merged(spans, picture.width);
    const ctx = stretches.length ? canvas.getContext('2d') : null;
    if (!ctx) return;
    const { project, clips } = picture;
    for (const [from, to] of stretches) {
      // On whole pixels of the screen, so that nothing at the edge of a stretch is painted twice.
      const left = Math.floor(from * dpr) / dpr;
      const right = Math.ceil(to * dpr) / dpr;
      drawLane(ctx, project, clips, { ...picture, dpr, left, right }, this.media);
    }
  }
}
