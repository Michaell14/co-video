/** Timeline viewport arithmetic: zoom is pixels per frame, scroll is pixels from frame zero. */
import { clampPpf } from './ui';

export interface TimelineView {
  ppf: number;
  scrollX: number;
}

/** Timeline viewport width in CSS pixels; set by the Timeline component. */
let timelineWidth = 800;
export const setTimelineWidth = (w: number): void => {
  timelineWidth = w;
};
export const getTimelineWidth = (): number => timelineWidth;

/** How near an edge of the viewport a frame that is brought into view comes to lie, in pixels. */
export const revealMargin = (width: number): number => Math.min(120, width * 0.15);

/**
 * The scroll at which `frame` is in view across a viewport `width` pixels wide, with a little room
 * beside it: the scroll as it is when the frame is in view already.
 */
export function revealedScroll(view: TimelineView, frame: number, width: number): number {
  const x = frame * view.ppf;
  const margin = revealMargin(width);
  if (x < view.scrollX + margin) return Math.max(0, x - margin);
  if (x > view.scrollX + width - margin) return Math.max(0, x - width + margin);
  return view.scrollX;
}

/**
 * Change the zoom by `factor`, keeping the frame `anchorX` pixels into the viewport where it is.
 * Without an anchor that is the playhead, as long as it is in view: an off-screen playhead would
 * hold still somewhere outside the viewport and slide everything being looked at away, so the
 * middle of the viewport is held instead.
 */
export function zoomView(
  view: TimelineView,
  factor: number,
  width: number,
  playhead: number,
  anchorX?: number,
): TimelineView {
  const ppf = clampPpf(view.ppf * factor);
  const playheadX = playhead * view.ppf - view.scrollX;
  const ax = anchorX ?? (playheadX >= 0 && playheadX <= width ? playheadX : width / 2);
  const frame = (view.scrollX + ax) / view.ppf;
  return { ppf, scrollX: Math.max(0, frame * ppf - ax) };
}

/** Space left either side of a span that is fitted to the viewport, in pixels. */
const FIT_MARGIN = 40;

/** How little of the viewport a fitted timeline may come to fill before it is fitted again. */
const FIT_FILLS = 0.75;

/**
 * Whether a view that was fitted to a timeline is still right for it now that it covers `start`…
 * `end`: all of it is in view and it fills most of the viewport. A cut that shortens it a little
 * does not change the zoom under the pointer that made it.
 */
export function stillFits(view: TimelineView, start: number, end: number, width: number): boolean {
  const from = start * view.ppf - view.scrollX;
  const to = end * view.ppf - view.scrollX;
  return from >= 0 && to <= width - FIT_MARGIN / 2 && to - from >= (width - FIT_MARGIN * 2) * FIT_FILLS;
}

/** The view that shows frames `start`…`end` across a viewport `width` pixels wide. */
export function fitView(start: number, end: number, width: number): TimelineView {
  const ppf = clampPpf((width - FIT_MARGIN * 2) / Math.max(1, end - start));
  return { ppf, scrollX: Math.max(0, start * ppf - FIT_MARGIN) };
}
