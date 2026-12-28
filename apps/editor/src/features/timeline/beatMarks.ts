/**
 * The beats of a song on its clip: thin lines on the lane, a stronger one where a bar begins, and what cuts
 * snap to. The two are the same: nothing snaps to a beat that is not seen. Where the beats lie too close
 * together at this zoom only the bars are there, and where those do too, nothing is.
 */
import { clipBeats, type BeatAt, type Beats, type Clip, type ID, type Project } from '@tandem/core';
import type { CanvasTheme } from './canvasTheme';
import type { Body } from './laneCanvas';

/** Lines nearer to each other than this, in pixels, are a grey field that nobody can read a beat from. */
const LEAST_APART = 6;
/** How far a line reaches, in pixels, and as a share of the way to the next: there is always room between two. */
const REACH = 8;
const SHARE = 1 / 4;

/** The beats of a clip as they lie on the timeline, and how many frames there are from one to the next. */
interface ClipBeats {
  beats: Beats;
  fps: number;
  at: readonly BeatAt[];
  step: number;
  ones: readonly BeatAt[];
  bar: number;
}

const known = new WeakMap<Clip, ClipBeats>();

/** How far apart most of them are. A pause of the song is not a slow beat. */
function between(at: readonly BeatAt[]): number {
  if (at.length < 2) return 0;
  const steps = at.slice(1).map(({ frame }, i) => frame - at[i].frame);
  return steps.sort((a, b) => a - b)[steps.length >> 1];
}

function beatsOn(p: Project, clip: Clip): ClipBeats | null {
  const beats = clip.type === 'audio' && clip.assetId ? p.assets[clip.assetId]?.beats : undefined;
  if (!beats?.at.length) return null;
  const fps = p.settings.fpsNum / p.settings.fpsDen;
  const last = known.get(clip);
  if (last?.beats === beats && last.fps === fps) return last;
  const at = clipBeats(p, clip);
  const ones = at.filter(({ one }) => one);
  const now = { beats, fps, at, step: between(at), ones, bar: between(ones) };
  known.set(clip, now);
  return now;
}

/** The beats of a clip that have a line at this zoom, in order, and how many frames apart they are; or null. */
export function beatLines(
  p: Project,
  clip: Clip,
  ppf: number,
): { at: readonly BeatAt[]; step: number } | null {
  const all = beatsOn(p, clip);
  if (!all) return null;
  if (all.step * ppf >= LEAST_APART) return { at: all.at, step: all.step };
  return all.bar * ppf >= LEAST_APART ? { at: all.ones, step: all.bar } : null;
}

/** The first of them at frame `from` or behind it. */
function firstFrom(at: readonly BeatAt[], from: number): number {
  let lo = 0;
  let hi = at.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at[mid].frame >= from) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Paint the lines of a clip. `x0` of the body is where the clip begins. */
export function drawBeats(
  ctx: CanvasRenderingContext2D,
  p: Project,
  clip: Clip,
  { x0, visL, visR, top, bodyH, ppf }: Body,
  theme: CanvasTheme,
): void {
  const lines = beatLines(p, clip, ppf);
  if (!lines) return;
  const plain = new Path2D();
  const ones = new Path2D();
  const { at } = lines;
  for (let i = firstFrom(at, clip.start + (visL - x0) / ppf - 1); i < at.length; i++) {
    const { frame, one } = at[i];
    // On a whole pixel, or each line would be two pale ones.
    const x = Math.round(x0 + (frame - clip.start) * ppf);
    if (x > visR) break;
    // At the very start of the clip its edge is there already.
    if (frame > clip.start) (one ? ones : plain).rect(x, top, 1, bodyH);
  }
  ctx.fillStyle = theme.beat;
  ctx.fill(plain);
  ctx.fillStyle = theme.beatOne;
  ctx.fill(ones);
}

/**
 * The beat with a line that is near one of `edges`, and how far that edge is from it; null where none is.
 * It is asked last: a cut, a marker and the playhead within reach come first, or two clips that are to touch
 * would be left with a frame between them. `without` are clips that move along and are nothing to go by.
 */
export function beatNear(
  p: Project,
  edges: readonly number[],
  ppf: number,
  without?: ReadonlySet<ID>,
  reach = REACH,
): { adjust: number; line: number } | null {
  let best: { adjust: number; line: number } | null = null;
  for (const clip of Object.values(p.clips)) {
    if (clip.type !== 'audio' || without?.has(clip.id)) continue;
    const lines = beatLines(p, clip, ppf);
    if (!lines) continue;
    const { at, step } = lines;
    const within = Math.min(reach / ppf, step * SHARE);
    for (const edge of edges) {
      const next = firstFrom(at, edge);
      for (const beat of [at[next - 1], at[next]]) {
        const adjust = beat ? beat.frame - edge : Infinity;
        if (Math.abs(adjust) <= within && Math.abs(adjust) < Math.abs(best?.adjust ?? Infinity))
          best = { adjust, line: beat.frame };
      }
    }
  }
  return best;
}
