/**
 * Pictures that lie small over the film: a logo, or a picture in the picture. Which clips are that,
 * and where they go when the frame gets another shape. Functions of the project, which write nothing.
 */
import {
  everySequence,
  hasKeyframes,
  IDENTITY_ANIM,
  visualStateAt,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import { layerPoint, layoutLayer, measureClip, type FrameShape, type LayerBox } from '@tandem/engine';

/** The box of a clip as it stands at frame `at` of itself, without the animation it comes and goes with. */
function boxAt(p: Project, clip: Clip, at: number): LayerBox | null {
  const m = measureClip(clip, p);
  const { width, height } = p.settings;
  return (
    m && layoutLayer({ clip, v: visualStateAt(clip, at), anim: IDENTITY_ANIM }, m.w, m.h, width, height, 1)
  );
}

/** Below this share of the frame a picture is something on the film, and not the film. */
const SMALL = 0.2;

/** Whether a picture takes so little of the frame, at `frame` of the timeline, that it is not the film itself. */
export function isSmall(p: Project, clip: Clip, frame: number): boolean {
  const box = boxAt(p, clip, frame - clip.start);
  if (!box) return false;
  const area = Math.abs(box.boxW * box.sx * box.boxH * box.sy);
  return area < SMALL * p.settings.width * p.settings.height;
}

// ──────────────────────────────────────────────── in a frame of another shape ──

/** What decides how much of the frame a picture takes. Where one of these moves there is no one answer. */
const SIZED = ['scaleX', 'scaleY', 'rotation', 'cropL', 'cropT', 'cropR', 'cropB'] as const;

/**
 * Whether a clip keeps its place against the edges of the frame. It goes by what the clip is set to
 * and not by how much of the frame it takes: that is another share in every shape, and the way back
 * would then not be the way there.
 */
const keepsToEdges = (c: Clip): boolean =>
  (c.type === 'video' || c.type === 'image') &&
  (c.fit === 'contain' || c.fit === 'none') &&
  Math.max(Math.abs(c.scaleX), Math.abs(c.scaleY)) <= 0.5 &&
  !SIZED.some((path) => hasKeyframes(c, path));

/** The middle and half the extent of what is seen of a clip, along both sides of the frame and as shares of them. */
function extent(p: Project, clip: Clip): { mid: [number, number]; half: [number, number] } | null {
  const box = boxAt(p, clip, 0);
  if (!box) return null;
  const { cropL, cropT, cropR, cropB } = clip;
  const corners = [
    layerPoint(box, cropL, cropT),
    layerPoint(box, 1 - cropR, cropT),
    layerPoint(box, 1 - cropR, 1 - cropB),
    layerPoint(box, cropL, 1 - cropB),
  ];
  const along = (axis: 0 | 1, side: number): [number, number] => {
    const all = corners.map((corner) => corner[axis] / side);
    const [lo, hi] = [Math.min(...all), Math.max(...all)];
    return [(lo + hi) / 2 - 0.5, (hi - lo) / 2];
  };
  const [x, y] = [along(0, p.settings.width), along(1, p.settings.height)];
  return { mid: [x[0], y[0]], half: [x[1], y[1]] };
}

/** A number somebody typed is that number again after the way there and back, without the dust of the reckoning. */
const tidy = (n: number): number => {
  const typed = Math.round(n * 1e4) / 1e4;
  return Math.abs(typed - n) < 1e-9 ? typed : n;
};

const framed = (p: Project, { width, height }: FrameShape): Project => ({
  ...p,
  settings: { ...p.settings, width, height },
});

/**
 * The edits that keep small pictures where they are against the edges of the frame when it goes from
 * the shape `from` to `to`: a logo in the corner stays in the corner, one in the middle in the middle.
 * A place is a share of the frame, and in an upright frame a logo takes twice the share of its width
 * that it took in a wide one: left alone it would hang over the edge. What is kept is how far along
 * the room between the edges it stands, which is the same reckoning in every shape and leads back to
 * where it was. What is moved by keyframes goes where they say, and locked tracks are among these as
 * they are with the titles.
 */
export function overlayEdits(p: Project, to: FrameShape, from: FrameShape): Edit[] {
  const edits: Edit[] = [];
  const [old, next] = [framed(p, from), framed(p, to)];
  const clips = Object.values(everySequence(p)).flatMap((seq) => Object.values(seq.clips));
  for (const clip of clips) {
    if (!keepsToEdges(clip)) continue;
    const was = extent(old, clip);
    const now = extent(next, clip);
    if (!was || !now) continue;
    const patch: Partial<Clip> = {};
    for (const [i, axis] of (['x', 'y'] as const).entries()) {
      const [room, free] = [0.5 - was.half[i], 0.5 - now.half[i]];
      if (hasKeyframes(clip, axis) || room <= 0.01 || free <= 0.01) continue;
      // `now` is measured with the clip still at the place it had.
      const at = tidy(clip[axis] + (was.mid[i] * free) / room - now.mid[i]);
      if (Math.abs(at - clip[axis]) > 1e-6) patch[axis] = at;
    }
    if (Object.keys(patch).length) edits.push({ op: 'updateClip', id: clip.id, patch });
  }
  return edits;
}
