/**
 * The pauses on a clip while they are looked through (`state/pausesPanel.ts`): shaded with slanting lines
 * where one will be taken out, and between two edges where it stays. A film of an hour can have more than
 * a thousand of them, so only those in view are looked at, and all are painted at one go.
 */
import type { PauseMark } from '../../state/pausesPanel';
import type { CanvasTheme } from './canvasTheme';
import type { Body } from './laneCanvas';

/** Pixels from one slanting line to the next. */
const HATCH = 6;
/** Narrower than this there is only the shade: lines and edges would run into each other. */
const LEAST_LINED = 4;
/** How wide the edges of a pause are that stays. */
const EDGE = 1.5;

/** The first of `marks` that ends behind frame `at`. They lie one behind the other. */
export function firstAfter(marks: readonly PauseMark[], at: number): number {
  let lo = 0;
  let hi = marks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid].to > at) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function drawPauses(
  ctx: CanvasRenderingContext2D,
  marks: readonly PauseMark[],
  { x0, visL, visR, top, bodyH, ppf }: Body,
  theme: CanvasTheme,
): void {
  const going = new Path2D();
  const lined = new Path2D();
  const edges = new Path2D();
  let any = false;
  for (let i = firstAfter(marks, (visL - x0) / ppf); i < marks.length; i++) {
    const { from, to, kept } = marks[i];
    const left = x0 + from * ppf;
    if (left >= visR) break;
    const width = (to - from) * ppf;
    if (kept) {
      if (width < LEAST_LINED) continue;
      edges.rect(left, top, EDGE, bodyH);
      edges.rect(left + width - EDGE, top, EDGE, bodyH);
      continue;
    }
    going.rect(left, top, width, bodyH);
    if (width < LEAST_LINED) continue;
    lined.rect(left, top, width, bodyH);
    any = true;
  }
  ctx.fillStyle = theme.pauseShade;
  ctx.fill(going);
  ctx.fillStyle = theme.pauseHatch;
  ctx.fill(edges);
  if (!any) return;
  ctx.save();
  ctx.clip(lined);
  ctx.beginPath();
  // Counted from the start of the clip, so that they do not swim as the view scrolls.
  for (let x = x0 + Math.floor((visL - x0) / HATCH) * HATCH; x < visR + bodyH; x += HATCH) {
    ctx.moveTo(x, top);
    ctx.lineTo(x - bodyH, top + bodyH);
  }
  ctx.strokeStyle = theme.pauseHatch;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}
