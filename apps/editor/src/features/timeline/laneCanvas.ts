/** Canvas painting for a track lane: filmstrips for picture clips, waveforms for sound. */
import {
  animated,
  clipColor,
  dbToGain,
  doubtsOf,
  hexToRgb,
  type Clip,
  type Ducking,
  type Project,
} from '@tandem/core';
import { asHeard } from '../../state/crossfades';
import type { PauseMarks } from '../../state/pausesPanel';
import { drawBeats } from './beatMarks';
import { canvasTheme, type CanvasTheme } from './canvasTheme';
import { emptyStretches, soundColumns, tilePicture, type Stretch } from './compoundLook';
import { drawBars, lacksMedia, type BarMarks } from './laneBars';
import { columnPeak, loadedEdge, tileStep, tileTime } from './laneTimes';
import { clipWidth, isBar, LABEL_H, LABEL_MIN_W, LABEL_TINT, NARROW_W } from './layout';
import { clipBody, LEVEL_MIN_H, levelCurve } from './levelLine';
import type { TimelineMedia } from './mediaCache';
import { drawPauses } from './pauseMarks';

export interface LaneView {
  scrollX: number;
  ppf: number;
  width: number;
  height: number;
  dpr: number;
  /** The stretch that is painted, in CSS pixels that fall on whole ones of the screen. All of the lane without. */
  left?: number;
  right?: number;
  /** The assets whose file cannot be had right now: their clips are marked like those without one. */
  offline: ReadonlySet<string>;
  /** Where the track goes down while somebody speaks, if it does. */
  ducking?: Ducking | null;
  /** The pauses that are marked on them, while they are looked through. */
  pauses?: PauseMarks | null;
  /** False where the clips do not show their level lines, because that of their track lies over them. */
  levels?: boolean;
  /** What is marked on the clips too narrow for an element: nothing without, and none has an element. */
  marks?: BarMarks;
}

const UNMARKED: BarMarks = { selected: new Set(), peers: new Map(), faults: new Map(), built: new Set() };

/** `hex` at `alpha`, darkened towards black by `keep` (1 leaves it as it is). */
function tint(hex: string, alpha: number, keep = 1): string {
  const [r, g, b] = hexToRgb(hex).map((v) => Math.round(v * keep * 255));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function drawLane(
  ctx: CanvasRenderingContext2D,
  project: Project,
  clips: readonly Clip[],
  view: LaneView,
  media: TimelineMedia,
): void {
  const { scrollX, ppf, height, dpr, offline, ducking, pauses, levels = true, marks = UNMARKED } = view;
  const { left = 0, right = view.width } = view;
  const theme = canvasTheme(ctx.canvas);
  media.film.viewing(scrollX, ppf);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, right - left, height);
  ctx.clip();
  ctx.clearRect(left, 0, right - left, height);
  const fps = project.settings.fpsNum / project.settings.fpsDen;
  const { top, height: bodyH } = clipBody(height);
  const compact = top === 0;

  drawBars(ctx, project, clips, { scrollX, ppf, left, right, height, dpr, top, bodyH }, marks, media, theme);
  for (const [i, clip] of clips.entries()) {
    if (isBar(clip, ppf) && !marks.built.has(clip.id)) continue;
    if (clip.type !== 'video' && clip.type !== 'image' && clip.type !== 'audio') continue;
    const { start, duration } = clip;
    const x0 = start * ppf - scrollX;
    // The same box as the clip's element, so the picture ends where its outline does. That of the
    // shortest clips is wider than the time they last.
    const boxW = clipWidth(duration, ppf);
    const w = Math.max(boxW, duration * ppf);
    if (x0 + w < left || x0 > right) continue;
    const color = clipColor(clip);
    const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
    const empties = clip.seqId != null ? emptyStretches(project, clip) : NOTHING;
    const visL = Math.max(left, x0);
    const visR = Math.min(right, x0 + w);

    const radius = boxW < NARROW_W ? theme.narrowClipRadius : theme.clipRadius;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x0, 0, boxW, height, Math.min(radius, boxW / 2));
    ctx.clip();
    ctx.globalAlpha = clip.enabled ? 1 : 0.35;
    ctx.fillStyle = tint(color, clip.type === 'audio' ? 0.3 : 0.22);
    ctx.fillRect(visL, 0, visR - visL, height);
    // A clip too short for its name still gets the strip the name would stand on, so a lane of
    // short clips keeps its band of colour instead of breaking into darker gaps. It is the strip
    // of a clip with room for its name in every respect: red when the media is missing.
    if (!compact && boxW <= LABEL_MIN_W) {
      ctx.fillStyle = lacksMedia(project, clip, offline) ? theme.offlineLabel : tint(color, 1, LABEL_TINT);
      ctx.fillRect(visL, 0, visR - visL, LABEL_H);
    }

    if (clip.type === 'audio') {
      // A fade that a crossfade covers is not heard, and is not drawn.
      const heard = asHeard(clips, i);
      drawWaveform(
        ctx,
        project,
        clip,
        heard,
        asset?.duration ?? 0,
        { x0, visL, visR, top, bodyH, fps, ppf },
        media,
        color,
        theme,
      );
      if (ducking?.dips.length && bodyH >= 6)
        drawDips(ctx, clip, ducking, { x0, visL, visR, top, bodyH, fps, ppf }, theme);
      drawBeats(ctx, project, clip, { x0, visL, visR, top, bodyH, ppf }, theme);
      if (levels && bodyH >= LEVEL_MIN_H) drawLevel(ctx, heard, { x0, visL, visR, top, bodyH, ppf }, theme);
    } else if (clip.seqId != null) {
      if (bodyH > 8)
        drawInside(ctx, project, clip, empties, { x0, visL, visR, top, bodyH, ppf }, media, theme);
    } else if (asset && bodyH > 8) {
      const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 16 / 9;
      const th = bodyH;
      const tw = Math.max(20, th * aspect);
      const first = Math.max(0, Math.floor((visL - x0) / tw));
      const last = Math.floor((visR - x0) / tw);
      const poster = clip.assetId ? media.poster(clip.assetId, asset.thumb) : null;
      for (let i = first; i <= last; i++) {
        const tx = x0 + i * tw;
        let img: CanvasImageSource | null = null;
        if (clip.type === 'video' && clip.assetId) {
          const local = (i * tw) / ppf;
          const t = tileTime(clip, project, local);
          img = media.film.get(
            clip.assetId,
            Math.max(0, Math.min(t, Math.max(0, asset.duration - 0.05))),
            tileStep(clip, project, local, tw / ppf),
          );
        }
        img ??= poster;
        if (img) ctx.drawImage(img, tx, top, tw, th);
      }
      // A soft shade so the label strip and trim handles stay readable over bright footage.
      ctx.fillStyle = theme.thumbShade;
      ctx.fillRect(visL, top, visR - visL, th);
    }
    for (const empty of empties)
      drawHatched(ctx, empty, { x0, visL, visR, top, bodyH, ppf }, theme.emptyShade, theme.emptyHatch);
    for (const lost of lostStretches(clip, project, media))
      drawHatched(ctx, lost, { x0, visL, visR, top, bodyH, ppf }, theme.lostShade, theme.lostHatch);
    for (const doubt of doubtsOf(clip))
      drawHatched(
        ctx,
        doubt,
        // A band, because what there is to be seen in the small pictures counts here.
        { x0, visL, visR, top, bodyH: compact ? 4 : DOUBT_H, ppf },
        theme.doubtShade,
        theme.doubtHatch,
      );
    const silent = pauses?.get(clip.id);
    if (silent) drawPauses(ctx, silent, { x0, visL, visR, top, bodyH, ppf }, theme);
    ctx.restore();
  }
  ctx.restore();
}

const NOTHING: readonly Stretch[] = [];
/** How high the band is over a stretch where something that follows was guessed or lost, as in timeline.css. */
const DOUBT_H = 9;

/**
 * The stretches of a clip, counted from its start, that are known to have no picture, or no sound
 * because their file was cut off. A stretch of sound that did not decode is only known to begin
 * somewhere, and the waveform is flat there.
 */
function lostStretches(clip: Clip, project: Project, media: TimelineMedia): readonly Stretch[] {
  const lost =
    clip.type === 'audio'
      ? media
          .soundLost(clip, project)
          .flatMap(({ frame, to }) => (frame !== null && to !== undefined ? { from: frame, to } : []))
      : media.pictureLost(clip, project);
  return lost.map(({ from, to }) => ({ from: from - clip.start, to: to - clip.start }));
}

/** Where a clip lies on the canvas, and the part of it that is painted. */
export interface Body {
  x0: number;
  visL: number;
  visR: number;
  top: number;
  bodyH: number;
  ppf: number;
}

/**
 * The filmstrip of a compound clip: tiles of the project's own shape, each with the picture that
 * is on top inside at that moment. Where nothing inside has one (a title, a solid, a pause) the
 * colour of the clip shows.
 */
function drawInside(
  ctx: CanvasRenderingContext2D,
  project: Project,
  clip: Clip,
  empties: readonly Stretch[],
  g: Body,
  media: TimelineMedia,
  theme: CanvasTheme,
): void {
  const { width, height } = project.settings;
  const th = g.bodyH;
  const tw = Math.max(20, th * (width > 0 && height > 0 ? width / height : 16 / 9));
  const first = Math.max(0, Math.floor((g.visL - g.x0) / tw));
  const last = Math.floor((g.visR - g.x0) / tw);
  // The last tile is wider than what is left of the inside: its picture ends where that does.
  let [from, to] = [0, clip.duration];
  for (const empty of empties) {
    if (empty.from <= from) from = empty.to;
    else to = empty.from;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(g.x0 + from * g.ppf, g.top, Math.max(0, to - from) * g.ppf, th);
  ctx.clip();
  for (let i = first; i <= last; i++) {
    const picture = tilePicture(project, clip, (i * tw) / g.ppf, tw / g.ppf);
    if (!picture) continue;
    const { asset, at } = picture;
    const img =
      (at &&
        media.film.get(
          asset.id,
          Math.max(0, Math.min(at.time, Math.max(0, asset.duration - 0.05))),
          at.step,
        )) ??
      media.poster(asset.id, asset.thumb);
    if (!img) continue;
    // Files of another shape than the project fill the tile without being stretched to it.
    const iw = 'naturalWidth' in img ? img.naturalWidth : img.width;
    const ih = 'naturalHeight' in img ? img.naturalHeight : img.height;
    const k = Math.min(iw / tw, ih / th);
    const tx = g.x0 + i * tw;
    ctx.drawImage(img, (iw - tw * k) / 2, (ih - th * k) / 2, tw * k, th * k, tx, g.top, tw, th);
    ctx.fillStyle = theme.thumbShade;
    ctx.fillRect(Math.max(g.visL, tx), g.top, Math.min(g.visR, tx + tw) - Math.max(g.visL, tx), th);
  }
  ctx.restore();
}

/** How far apart the lines lie that mark a stretch of a clip with nothing in it, in pixels. */
const HATCH = 7;
/** A stretch is marked at least this wide, in pixels: a second of a long film is less than one. */
const LEAST_MARK = 2;

/**
 * Mark a stretch of a clip that shows nothing: slanting lines, which move with the clip. That is a
 * part of a compound clip with nothing inside, or one of which the file has no picture.
 */
function drawHatched(
  ctx: CanvasRenderingContext2D,
  stretch: Stretch,
  g: Body,
  shade: string,
  hatch: string,
): void {
  const from = g.x0 + stretch.from * g.ppf;
  const left = Math.max(g.visL, from);
  const right = Math.min(g.visR, Math.max(from + LEAST_MARK, g.x0 + stretch.to * g.ppf));
  if (right <= left) return;
  const { top, bodyH: height } = g;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, height);
  ctx.clip();
  ctx.fillStyle = shade;
  ctx.fillRect(left, top, right - left, height);
  ctx.beginPath();
  // The lines are counted from the start of the clip, so that they do not swim as the view scrolls.
  for (let x = g.x0 + Math.floor((left - g.x0) / HATCH) * HATCH; x < right + height; x += HATCH) {
    ctx.moveTo(x, top);
    ctx.lineTo(x - height, top + height);
  }
  ctx.strokeStyle = hatch;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawWaveform(
  ctx: CanvasRenderingContext2D,
  project: Project,
  clip: Clip,
  fades: Pick<Clip, 'fadeIn' | 'fadeOut'>,
  assetDuration: number,
  g: { x0: number; visL: number; visR: number; top: number; bodyH: number; fps: number; ppf: number },
  media: TimelineMedia,
  color: string,
  theme: CanvasTheme,
): void {
  if (g.bodyH < 6) return;
  const compound = clip.seqId != null;
  const wave = clip.assetId && !compound ? media.wave.get(clip.assetId, assetDuration) : null;
  if (!wave && !compound) return;
  const mid = g.top + g.bodyH / 2;
  // The height of the waveform follows the clip's volume, through its keyframes where it has any:
  // a stretch that is turned down looks turned down.
  const keyed = (clip.keyframes.volume?.length ?? 0) > 0;
  const full = g.bodyH / 2 - 1;
  const steady = full * Math.min(2, dbToGain(clip.volume));
  const ampAt = (x: number): number =>
    keyed ? full * Math.min(2, dbToGain(animated(clip, 'volume', (x - g.x0) / g.ppf, clip.volume))) : steady;
  const xs: number[] = [];
  const ys: number[] = [];
  const startX = Math.floor(g.visL);
  const endX = Math.ceil(g.visR);
  const inside = compound
    ? soundColumns(project, clip, { x0: g.x0, from: startX, to: endX + 1, ppf: g.ppf }, (asset) =>
        media.wave.get(asset.id, asset.duration),
      )
    : null;
  for (let x = startX; x <= endX; x++) {
    const p = inside ? inside.peaks[x - startX] : wave ? columnPeak(clip, project, x - g.x0, g.ppf, wave) : 0;
    xs.push(x);
    // Perceptual scaling: quiet material stays visible instead of collapsing into a flat line.
    ys.push(Math.max(0.5, Math.pow(Math.min(1, p), 0.6) * ampAt(x)));
  }
  ctx.beginPath();
  ctx.moveTo(xs[0], mid - ys[0]);
  for (let i = 1; i < xs.length; i++) ctx.lineTo(xs[i], mid - ys[i]);
  for (let i = xs.length - 1; i >= 0; i--) ctx.lineTo(xs[i], mid + ys[i]);
  ctx.closePath();
  ctx.fillStyle = tint(color, 0.95);
  ctx.fill();

  // Fades: shade the attenuated region.
  ctx.fillStyle = theme.fadeShade;
  if (fades.fadeIn > 0) {
    const fw = fades.fadeIn * g.ppf;
    ctx.beginPath();
    ctx.moveTo(g.x0, g.top);
    ctx.lineTo(g.x0 + fw, g.top);
    ctx.quadraticCurveTo(g.x0 + fw * 0.3, g.top + g.bodyH * 0.3, g.x0, g.top + g.bodyH);
    ctx.closePath();
    ctx.fill();
  }
  if (fades.fadeOut > 0) {
    const end = g.x0 + clip.duration * g.ppf;
    const fw = fades.fadeOut * g.ppf;
    ctx.beginPath();
    ctx.moveTo(end, g.top);
    ctx.lineTo(end - fw, g.top);
    ctx.quadraticCurveTo(end - fw * 0.3, g.top + g.bodyH * 0.3, end, g.top + g.bodyH);
    ctx.closePath();
    ctx.fill();
  }
  if (inside) {
    // Columns under which a file inside is still being analysed.
    ctx.fillStyle = theme.pending;
    for (let i = 0; i < inside.pending.length; i++) {
      if (!inside.pending[i]) continue;
      let to = i + 1;
      while (inside.pending[to]) to++;
      ctx.fillRect(startX + i, g.top, to - i, g.bodyH);
      i = to;
    }
  }
  if (wave && !wave.done) {
    // Still analysing: hatch the part we have not reached yet.
    const edge = loadedEdge(clip, project, wave.loaded);
    const loadedX = g.x0 + edge.frame * g.ppf;
    if (edge.pending === 'before') {
      if (loadedX > g.visL) {
        ctx.fillStyle = theme.pending;
        ctx.fillRect(g.visL, g.top, Math.min(g.visR, loadedX) - g.visL, g.bodyH);
      }
    } else if (loadedX < g.visR) {
      ctx.fillStyle = theme.pending;
      ctx.fillRect(Math.max(g.visL, loadedX), g.top, g.visR - Math.max(g.visL, loadedX), g.bodyH);
    }
  }
}

/**
 * Where a line that is drawn in steps of two pixels begins. It is the same place for a lane that is
 * painted whole and for a stretch of it, so that the line runs through the same points in both.
 */
const evenBefore = (x: number): number => Math.floor(x / 2) * 2;

/**
 * Where the track goes down while somebody speaks: shaded from the top as a fade is, down to what
 * is left of the level. It lies over the clip and belongs to the track: there is nothing to take
 * hold of.
 */
function drawDips(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  { line }: Ducking,
  g: { x0: number; visL: number; visR: number; top: number; bodyH: number; fps: number; ppf: number },
  theme: CanvasTheme,
): void {
  const secondAt = (x: number): number => (clip.start + (x - g.x0) / g.ppf) / g.fps;
  const depthAt = (x: number): number => g.bodyH * (1 - dbToGain(line.at(secondAt(x))));
  const from = evenBefore(g.visL);
  const to = g.visR + 2;
  ctx.beginPath();
  ctx.moveTo(from, g.top);
  for (let x = from; x < to; x += 2) ctx.lineTo(x, g.top + depthAt(x));
  ctx.lineTo(to, g.top);
  ctx.closePath();
  ctx.fillStyle = theme.fadeShade;
  ctx.fill();
}

/**
 * The level line of a sound clip (see `levelCurve`). A dip under dialogue shows as a dip, and a
 * keyframe on the volume as a point on the line.
 */
function drawLevel(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  g: { x0: number; visL: number; visR: number; top: number; bodyH: number; ppf: number },
  theme: CanvasTheme,
): void {
  const yAt = levelCurve(clip, { top: g.top, height: g.bodyH });
  const from = evenBefore(g.visL);
  const to = g.visR + 2;
  ctx.beginPath();
  for (let x = from; x <= to; x += 2) {
    const y = yAt((x - g.x0) / g.ppf);
    if (x === from) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = theme.levelEdge;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = theme.level;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = theme.level;
  for (const k of clip.keyframes.volume ?? []) {
    const x = g.x0 + k.t * g.ppf;
    if (k.t < 0 || k.t > clip.duration || x < g.visL - 3 || x > g.visR + 3) continue;
    ctx.beginPath();
    ctx.arc(x, yAt(k.t), 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
}
