/**
 * Clips too narrow for an element of their own, drawn on the canvas of their lane. A project that is
 * looked at as a whole is nearly all of these: two thousand clips are two thousand elements that show
 * nothing of themselves and cost all of their work with every step of a zoom.
 */
import {
  animated,
  clipColor,
  dbToGain,
  doubtsOf,
  hexToRgb,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { driftOf } from '../../state/inSync';
import { isPartSteady } from '../../state/steadying';
import type { CanvasTheme } from './canvasTheme';
import { filesOf, lacksFile, soundColumns, tilePicture } from './compoundLook';
import { columnPeak } from './laneTimes';
import { clipWidth, isBar, LABEL_H, LABEL_TINT } from './layout';
import type { TimelineMedia } from './mediaCache';

/** What is wrong with a bar: it has no media to show, or it plays and is not as it should be. */
export type BarFault = 'gone' | 'warn';

export interface BarMarks {
  selected: ReadonlySet<ID>;
  /** What other people have selected, and in whose colour. */
  peers: ReadonlyMap<ID, { color: string }>;
  faults: ReadonlyMap<ID, BarFault>;
  /** The narrow clips that have an element all the same. */
  built: ReadonlySet<ID>;
}

/** From this width on a bar keeps the pixel of space behind it that clips have, and shows a picture. */
const APART = 3;
/** Up to this width a ring is filled: its two sides would leave nothing between them. */
const SOLID = 4;
const RING = 1.5;
/** A mark is at least this wide, so that one bad clip among a thousand can be seen. */
const LEAST_FAULT = 2;
/** How high it is in a lane too low for a strip. */
const LOW_FAULT = 4;
/** How much of a clip's colour lies on the ground: of one with media behind it, and of a title or a shape. */
const MEDIA_TINT = 0.45;
const PLAIN_TINT = 0.34;
/** The edge of a title or a shape, which has no strip. */
const EDGE_TINT = 0.7;
const DISABLED = 0.35;

/** Whether a clip is one with a picture or a sound of its own on the canvas, however wide it is. */
export const isMedia = (c: Clip): boolean => c.type === 'video' || c.type === 'image' || c.type === 'audio';

/** Whether the file of a clip cannot be had: it is gone from the project, or nobody who has it is here. */
export const lacksMedia = (p: Project, c: Clip, offline: ReadonlySet<ID>): boolean =>
  c.seqId != null
    ? lacksFile(p, c, offline)
    : !!c.assetId && (!p.assets[c.assetId] || offline.has(c.assetId));

/**
 * A function that says whether this browser cannot decode what a clip shows, or for a sound what it
 * plays; of a compound clip, whether it cannot for one of the files inside. It asks once for each set
 * of files, since the pieces of one compound clip have the same, and is good for one time through.
 */
export function undecodable(media: Pick<TimelineMedia, 'fault'>): (p: Project, c: Clip) => boolean {
  const known = new Map<ReadonlySet<ID>, { sound: boolean; picture: boolean }>();
  return (p, c) => {
    const kind = c.type === 'audio' ? 'sound' : 'picture';
    if (c.seqId == null) return !!c.assetId && !!media.fault(c.assetId)?.[kind];
    const files = filesOf(p, c);
    let faults = known.get(files);
    if (!faults) {
      const all = Array.from(files, (id) => media.fault(id));
      faults = { sound: all.some((f) => f?.sound), picture: all.some((f) => f?.picture) };
      known.set(files, faults);
    }
    return faults[kind];
  };
}

const NONE: ReadonlySet<ID> = new Set();

/** The bars of the timeline that carry a mark, for the same reasons for which a wider clip has a chip. */
export function barFaults(
  p: Project,
  offline: ReadonlySet<ID>,
  media: Pick<TimelineMedia, 'fault' | 'soundLost' | 'pictureLost'>,
  overlapping: ReadonlySet<ID>,
  ppf: number,
  unsure: ReadonlySet<ID> = NONE,
): Map<ID, BarFault> {
  const found = new Map<ID, BarFault>();
  const cannotDecode = undecodable(media);
  for (const c of Object.values(p.clips)) {
    if (!isBar(c, ppf)) continue;
    if (lacksMedia(p, c, offline) || cannotDecode(p, c)) found.set(c.id, 'gone');
    else if (
      overlapping.has(c.id) ||
      unsure.has(c.id) ||
      doubtsOf(c).length ||
      isPartSteady(p, c) ||
      driftOf(p, c) ||
      media.soundLost(c, p).length ||
      media.pictureLost(c, p).length
    )
      found.set(c.id, 'warn');
  }
  return found;
}

/** Whether a bar shows the same marks in both. */
export const sameMarks = (a: BarMarks, b: BarMarks, id: ID): boolean =>
  a.selected.has(id) === b.selected.has(id) &&
  a.faults.get(id) === b.faults.get(id) &&
  a.built.has(id) === b.built.has(id) &&
  a.peers.get(id)?.color === b.peers.get(id)?.color;

/** A stretch of the lane that is painted in one go, on whole pixels of the screen. */
interface Run<Look extends string> {
  from: number;
  to: number;
  look: Look;
}

/** Add to `runs` what lies from `from` to `to`: to the last of them where it touches it and looks alike. */
function lay<Look extends string>(runs: Run<Look>[], from: number, to: number, look: Look): void {
  const last = runs.at(-1);
  if (last && last.look === look && from <= last.to) last.to = Math.max(last.to, to);
  else runs.push({ from, to, look });
}

const tint = (hex: string, alpha: number, keep = 1): string =>
  `rgba(${hexToRgb(hex)
    .map((v) => Math.round(v * keep * 255))
    .join(', ')}, ${alpha})`;

/** The lane they are drawn on, and the stretch of it that is painted. */
interface Ground {
  scrollX: number;
  ppf: number;
  left: number;
  right: number;
  height: number;
  dpr: number;
  /** Where the body of a clip begins, under its strip: at the top in a lane too low for one. */
  top: number;
  bodyH: number;
}

/**
 * Draw the bars among `clips`. Bars that touch and look alike are one shape, so a thousand of them
 * are a few. The shapes are worked out from all bars of the lane, whatever stretch is painted: where
 * one ends, and with it its edge, does not hang on that.
 */
export function drawBars(
  ctx: CanvasRenderingContext2D,
  project: Project,
  clips: readonly Clip[],
  g: Ground,
  marks: BarMarks,
  media: TimelineMedia,
  theme: CanvasTheme,
): void {
  const onScreen = (v: number): number => Math.round(v * g.dpr) / g.dpr;
  const painted = ({ from, to }: { from: number; to: number }): boolean => to > g.left && from < g.right;
  /** By colour, whether there is media behind it, and whether it is switched on. */
  const bodies: Run<string>[] = [];
  const peers: Run<string>[] = [];
  const selected: Run<string>[] = [];
  const faults: Run<BarFault>[] = [];
  const shown: { clip: Clip; from: number; to: number; w: number }[] = [];
  for (const clip of clips) {
    if (!isBar(clip, g.ppf) || marks.built.has(clip.id)) continue;
    const x = clip.start * g.ppf - g.scrollX;
    const w = clip.duration * g.ppf;
    const from = onScreen(x);
    const to = Math.max(from + 1, onScreen(x + (w >= APART ? clipWidth(clip.duration, g.ppf) : w)));
    lay(bodies, from, to, `${clipColor(clip)} ${isMedia(clip)} ${clip.enabled}`);
    const peer = marks.peers.get(clip.id);
    if (peer) lay(peers, from, to, peer.color);
    if (marks.selected.has(clip.id)) lay(selected, from, to, theme.selected);
    const fault = marks.faults.get(clip.id);
    if (fault) lay(faults, from, Math.max(to, from + LEAST_FAULT), fault);
    if (isMedia(clip) && painted({ from, to })) shown.push({ clip, from, to, w });
  }

  const seen = bodies.filter(painted).map(({ look, ...run }) => {
    const [color, hasMedia, enabled] = look.split(' ');
    return { ...run, color, media: hasMedia === 'true', alpha: enabled === 'true' ? 1 : DISABLED };
  });
  for (const run of seen) {
    const w = run.to - run.from;
    ctx.globalAlpha = run.alpha;
    ctx.fillStyle = theme.barBase;
    ctx.fillRect(run.from, 0, w, g.height);
    ctx.fillStyle = tint(run.color, run.media ? MEDIA_TINT : PLAIN_TINT);
    ctx.fillRect(run.from, 0, w, g.height);
    if (run.media || w < APART) continue;
    ctx.strokeStyle = tint(run.color, EDGE_TINT);
    ctx.lineWidth = 1;
    ctx.strokeRect(run.from + 0.5, 0.5, w - 1, g.height - 1);
  }
  if (g.top > 0) {
    for (const { clip, from, to, w } of shown)
      if (clip.type !== 'audio' && w >= APART) drawPoster(ctx, project, clip, from, to, g, media, theme);
    for (const run of seen) {
      if (!run.media) continue;
      ctx.globalAlpha = run.alpha;
      ctx.fillStyle = tint(run.color, 1, LABEL_TINT);
      ctx.fillRect(run.from, 0, run.to - run.from, LABEL_H);
    }
  }
  drawWaves(
    ctx,
    project,
    shown.filter(({ clip }) => clip.type === 'audio'),
    g,
    media,
  );
  ctx.globalAlpha = 1;
  if (theme.barEdge) for (const run of seen) frame(ctx, run, g.height, theme.barEdge);
  for (const { from, to, look } of [...peers, ...selected].filter(painted)) {
    const w = to - from;
    ctx.fillStyle = look;
    if (w > SOLID) {
      ctx.strokeStyle = look;
      ctx.lineWidth = RING;
      ctx.strokeRect(from + RING / 2, RING / 2, w - RING, g.height - RING);
      ctx.globalAlpha = 0.25;
    }
    ctx.fillRect(from, 0, w, g.height);
    ctx.globalAlpha = 1;
  }
  if (theme.selectedEdge)
    for (const run of selected.filter(painted)) frame(ctx, run, g.height, theme.selectedEdge);
  for (const { from, to, look } of faults.filter(painted)) {
    ctx.fillStyle = look === 'gone' ? theme.offlineLabel : theme.warn;
    ctx.fillRect(from, 0, to - from, g.top || LOW_FAULT);
  }
}

/** A line around a stretch, or all of it in that colour where the two sides of the line would meet. */
function frame(
  ctx: CanvasRenderingContext2D,
  { from, to }: { from: number; to: number },
  height: number,
  color: string,
): void {
  const w = to - from;
  if (w < APART) {
    ctx.fillStyle = color;
    ctx.fillRect(from, 0, w, height);
    return;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(from + 0.5, 0.5, w - 1, height - 1);
}

/**
 * The middle of the picture the pool has of a file, in the shape it has. It tells one shot from the
 * next where there is no room for more, and nothing is decoded for it.
 */
function drawPoster(
  ctx: CanvasRenderingContext2D,
  project: Project,
  clip: Clip,
  from: number,
  to: number,
  g: Ground,
  media: TimelineMedia,
  theme: CanvasTheme,
): void {
  const asset =
    clip.seqId != null
      ? tilePicture(project, clip, 0, clip.duration)?.asset
      : clip.assetId
        ? project.assets[clip.assetId]
        : undefined;
  const img = asset ? media.poster(asset.id, asset.thumb) : null;
  if (!img?.naturalWidth || !img.naturalHeight) return;
  const { naturalWidth: iw, naturalHeight: ih } = img;
  const w = to - from;
  const part = Math.min(iw, (w * ih) / g.bodyH);
  ctx.globalAlpha = clip.enabled ? 1 : DISABLED;
  ctx.drawImage(img, (iw - part) / 2, 0, part, ih, from, g.top, w, g.bodyH);
  ctx.fillStyle = theme.thumbShade;
  ctx.fillRect(from, g.top, w, g.bodyH);
}

/**
 * The waveforms of the sounds, those of one colour as one shape, each column cut to its own bar.
 * Where bars share a pixel the colour that comes last is seen, so the order of the colours is not
 * that of the clips: in a stretch another one may come first than in the lane.
 */
function drawWaves(
  ctx: CanvasRenderingContext2D,
  project: Project,
  sounds: readonly { clip: Clip; from: number; to: number }[],
  g: Ground,
  media: TimelineMedia,
): void {
  if (g.bodyH < 6) return;
  const mid = g.top + g.bodyH / 2;
  const alike = new Map<string, (typeof sounds)[number][]>();
  for (const sound of sounds) {
    const look = `${clipColor(sound.clip)} ${sound.clip.enabled}`;
    const list = alike.get(look);
    if (list) list.push(sound);
    else alike.set(look, [sound]);
  }
  for (const look of Array.from(alike.keys()).sort()) {
    const list = alike.get(look)!;
    const [color, enabled] = look.split(' ');
    ctx.beginPath();
    for (const { clip, from, to } of list) {
      const x0 = clip.start * g.ppf - g.scrollX;
      const first = Math.floor(from);
      const end = Math.ceil(to);
      const peakAt = peaksOf(project, clip, { x0, from: first, to: end, ppf: g.ppf }, media);
      if (!peakAt) continue;
      // Too narrow for its keyframes to be seen: the volume in its middle stands for all of it.
      const db = animated(clip, 'volume', clip.duration / 2, clip.volume);
      const amp = (g.bodyH / 2 - 1) * Math.min(2, dbToGain(db));
      for (let x = first; x < end; x++) {
        const l = Math.max(from, x);
        const h = Math.max(0.5, Math.pow(Math.min(1, peakAt(x)), 0.6) * amp);
        ctx.rect(l, mid - h, Math.min(to, x + 1) - l, 2 * h);
      }
    }
    ctx.globalAlpha = enabled === 'true' ? 1 : DISABLED;
    ctx.fillStyle = tint(color, 0.95);
    ctx.fill();
  }
}

/** The loudest under a column of a sound; null as long as nothing of it is known. */
function peaksOf(
  project: Project,
  clip: Clip,
  columns: { x0: number; from: number; to: number; ppf: number },
  media: TimelineMedia,
): ((x: number) => number) | null {
  if (clip.seqId != null) {
    const { peaks } = soundColumns(project, clip, columns, (a) => media.wave.get(a.id, a.duration));
    return (x) => peaks[x - columns.from];
  }
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
  // Asking for it is also what finds out that a sound cannot be decoded.
  const wave = asset ? media.wave.get(asset.id, asset.duration) : null;
  return wave && ((x) => columnPeak(clip, project, Math.max(0, x - columns.x0), columns.ppf, wave));
}
