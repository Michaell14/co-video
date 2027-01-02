/**
 * Where a hidden area lies for its handles. It is kept in the picture of the file, as the camera filmed it:
 * before the clip was mirrored, and before its shaking was taken out. It is taken by what is seen, so the
 * handles get it as it is seen, and what they make of it goes back the same way.
 */
import {
  animated,
  canMove,
  fxPath,
  intoSteady,
  outOfSteady,
  pictureShape,
  sourceTimeAt,
  steadyAt,
  type Clip,
  type EffectInstance,
  type Project,
  type SteadyMove,
} from '@tandem/core';
import type { LayerBox } from '@tandem/engine';
import type { PictureBox } from './boxOnPicture';

const DEG = Math.PI / 180;

/** The settings of the effect that say where the area lies, and what each has before it is set. */
const PLACE = { x: 0.5, y: 0.5, w: 0.25, h: 0.4, turn: 0 } satisfies Record<keyof PictureBox, number>;

/** What `box`, which lays the picture of `clip` out, is for the picture of the file. */
export function fileBox(p: Project, clip: Clip, box: LayerBox): LayerBox {
  const { width: W, height: H } = p.settings;
  // Of a layer over the film the film itself is the picture.
  if (!canMove(clip))
    return { boxW: W, boxH: H, sx: 1, sy: 1, px: W / 2, py: H / 2, rotation: 0, anchorX: 0.5, anchorY: 0.5 };
  // An oval that is turned has right angles in the picture of the file, however that is stretched then.
  const shape = pictureShape(p, clip);
  const boxH = (box.boxW * shape.h) / shape.w;
  return {
    ...box,
    boxH,
    sx: clip.flipH ? -box.sx : box.sx,
    sy: ((clip.flipV ? -box.sy : box.sy) * box.boxH) / boxH,
    anchorX: clip.flipH ? 1 - box.anchorX : box.anchorX,
    anchorY: clip.flipV ? 1 - box.anchorY : box.anchorY,
  };
}

/** What the picture of the file is moved by at the frame `t` of the clip, while its shaking is taken out. */
function moveAt(p: Project, clip: Clip, t: number): { move: SteadyMove; aspect: number } | null {
  const move = clip.steady ? steadyAt(p, clip, sourceTimeAt(clip, t, p)) : null;
  const { w, h } = pictureShape(p, clip);
  return move && { move, aspect: w / h };
}

/** The area `fx` of `clip` at its frame `t`, as it is seen. */
export function areaSeen(p: Project, clip: Clip, fx: EffectInstance, t: number): PictureBox {
  const at = (key: keyof PictureBox): number => {
    const v = fx.params[key];
    return animated(clip, fxPath(fx.id, key), t, typeof v === 'number' ? v : PLACE[key]);
  };
  const box = { x: at('x'), y: at('y'), w: at('w'), h: at('h'), turn: at('turn') };
  const steady = moveAt(p, clip, t);
  if (!steady) return box;
  const { move, aspect } = steady;
  const [x, y] = outOfSteady(move, aspect, [box.x, box.y]);
  const k = move.size * move.zoom;
  return { x, y, w: box.w * k, h: box.h * k, turn: box.turn + move.turn / DEG };
}

/** What is to be written for the area when it is to be seen like `part`, `seen` being how it is seen now. */
export function areaWritten(
  p: Project,
  clip: Clip,
  t: number,
  seen: PictureBox,
  part: Partial<PictureBox>,
): Partial<PictureBox> {
  const steady = moveAt(p, clip, t);
  if (!steady) return part;
  const { move, aspect } = steady;
  const k = move.size * move.zoom;
  const out: Partial<PictureBox> = {};
  // Its middle goes as one: where the picture is turned, a way across is one down as well.
  if (part.x !== undefined || part.y !== undefined)
    [out.x, out.y] = intoSteady(move, aspect, [part.x ?? seen.x, part.y ?? seen.y]);
  if (part.w !== undefined) out.w = part.w / k;
  if (part.h !== undefined) out.h = part.h / k;
  if (part.turn !== undefined) out.turn = part.turn - move.turn / DEG;
  return out;
}
