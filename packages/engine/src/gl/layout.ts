/**
 * Layer layout: where a clip's picture lands in the frame. Shared by the compositor (to draw) and
 * by the editor's on-canvas transform handles (to hit-test and drag), so the two can never disagree.
 */
import { IDENTITY_ANIM, type Clip, type ClipLayer, type ID, type Layer, type Project } from '@tandem/core';
import { fontEpoch, generatorKey, layoutText, rasterizeGenerator, textMargin } from '../generators';

export interface LayerBox {
  /** Un-scaled layout box in frame pixels. */
  boxW: number;
  boxH: number;
  /** Effective scale including animation presets. */
  sx: number;
  sy: number;
  /** Pivot position in frame pixels. */
  px: number;
  py: number;
  /** Radians, clockwise. */
  rotation: number;
  anchorX: number;
  anchorY: number;
}

const DEG = Math.PI / 180;

/** What of a layer decides where it lands. */
export type PlacedLayer = Pick<ClipLayer, 'clip' | 'v' | 'anim'>;

/**
 * How much higher than its middle a title stands whose lower edge is what is at its `y`
 * (`TextProps.grow`), in pixels of a frame `H` pixels high; 0 for every other clip. `boxH` is the
 * height of its drawing. More lines move the middle up by half of what they add, and the lower edge
 * of the last one, without the box or the outline around it, stays where it is.
 */
export function growthOf(clip: Clip, boxH: number, scaleY: number, H: number): number {
  if (clip.type !== 'text' || clip.text?.grow !== 'up') return 0;
  const below = (1 - clip.anchorY) * boxH - textMargin(clip.text, H).y;
  return (clip.anchorY - 0.5) * boxH + below * scaleY;
}

/**
 * @param srcW / srcH  upright source size in its own pixels
 * @param W / H        frame size being laid out into
 * @param nativeScale  frame pixels per sequence pixel (render height ÷ project height)
 */
export function layoutLayer(
  L: PlacedLayer,
  srcW: number,
  srcH: number,
  W: number,
  H: number,
  nativeScale: number,
): LayerBox {
  const clip = L.clip;
  const media = clip.type === 'video' || clip.type === 'image';
  let boxW: number;
  let boxH: number;
  switch (media ? clip.fit : clip.type === 'solid' || clip.type === 'adjustment' ? 'stretch' : 'none') {
    case 'cover': {
      const k = Math.max(W / srcW, H / srcH);
      boxW = srcW * k;
      boxH = srcH * k;
      break;
    }
    case 'stretch':
      boxW = W;
      boxH = H;
      break;
    case 'none':
      // Generators are rasterised for this frame size already; media maps 1:1 to sequence pixels.
      boxW = media ? srcW * nativeScale : srcW;
      boxH = media ? srcH * nativeScale : srcH;
      break;
    default: {
      const k = Math.min(W / srcW, H / srcH);
      boxW = srcW * k;
      boxH = srcH * k;
    }
  }
  return {
    boxW,
    boxH,
    sx: L.v.scaleX * L.anim.scale,
    sy: L.v.scaleY * L.anim.scale,
    px: W / 2 + (L.v.x + L.anim.dx) * W + (clip.anchorX - 0.5) * boxW,
    py: H / 2 + (L.v.y + L.anim.dy) * H + (clip.anchorY - 0.5) * boxH - growthOf(clip, boxH, L.v.scaleY, H),
    rotation: (L.v.rotation + L.anim.rotation) * DEG,
    anchorX: clip.anchorX,
    anchorY: clip.anchorY,
  };
}

/**
 * `L` as it is drawn between its entrance and its exit: without the animation it comes and goes with,
 * and with all of its words, none of them apart from the others.
 */
export function layerAtRest(L: ClipLayer): ClipLayer {
  return L.anim === IDENTITY_ANIM && L.word === null ? L : { ...L, anim: IDENTITY_ANIM, word: null };
}

/** `layer` with the clip `id` at rest (see `layerAtRest`), on either side of a transition too. */
export function withClipAtRest(layer: Layer, id: ID): Layer {
  if (layer.kind === 'clip') {
    return layer.layer.clip.id === id ? { ...layer, layer: layerAtRest(layer.layer) } : layer;
  }
  if (layer.a?.clip.id !== id && layer.b?.clip.id !== id) return layer;
  const rest = (L: ClipLayer | null) => (L?.clip.id === id ? layerAtRest(L) : L);
  return { ...layer, a: rest(layer.a), b: rest(layer.b) };
}

/** Column-major mat3 mapping the unit quad to clip space for a layout box. */
export function layerMatrix(b: LayerBox, W: number, H: number): Float32Array {
  const a = b.boxW * b.sx;
  const d = b.boxH * b.sy;
  const c = Math.cos(b.rotation);
  const s = Math.sin(b.rotation);
  const m00 = (2 / W) * c * a;
  const m01 = (2 / W) * -s * d;
  const m02 = (2 / W) * (b.px - c * a * b.anchorX + s * d * b.anchorY) - 1;
  const m10 = (2 / H) * s * a;
  const m11 = (2 / H) * c * d;
  const m12 = (2 / H) * (b.py - s * a * b.anchorX - c * d * b.anchorY) - 1;
  return new Float32Array([m00, m10, 0, m01, m11, 0, m02, m12, 1]);
}

/** Map a point in layer space (0…1) to frame pixels. */
export function layerPoint(b: LayerBox, u: number, v: number): [number, number] {
  const x = (u - b.anchorX) * b.boxW * b.sx;
  const y = (v - b.anchorY) * b.boxH * b.sy;
  const c = Math.cos(b.rotation);
  const s = Math.sin(b.rotation);
  return [b.px + c * x - s * y, b.py + s * x + c * y];
}

/** Corners (TL, TR, BR, BL) of a layout box in frame pixels. */
export function layerCorners(b: LayerBox): [number, number][] {
  return [layerPoint(b, 0, 0), layerPoint(b, 1, 0), layerPoint(b, 1, 1), layerPoint(b, 0, 1)];
}

const measureCache = new Map<string, { w: number; h: number }>();

/** Natural size of a clip's picture in sequence pixels (for the editor's transform handles). */
export function measureClip(clip: Clip, project: Project): { w: number; h: number } | null {
  const { width, height } = project.settings;
  if (clip.type === 'video' || clip.type === 'image') {
    const a = clip.assetId ? project.assets[clip.assetId] : undefined;
    return a && a.width > 0 && a.height > 0 ? { w: a.width, h: a.height } : { w: width, h: height };
  }
  if (clip.type === 'solid' || clip.type === 'adjustment') return { w: width, h: height };
  if (clip.type === 'audio') return null;
  // Keyed by font epoch too: a title measured before its font arrived used a fallback face.
  const key = generatorKey(clip, width, height, 1, fontEpoch());
  let m = measureCache.get(key);
  if (!m) {
    // A title is as large as its text is laid out, which is known without drawing it.
    const r =
      clip.type === 'text' && clip.text
        ? layoutText(clip.text, width, height)
        : rasterizeGenerator(clip, width, height, 1);
    if (!r) return null;
    m = { w: r.width, h: r.height };
    if (measureCache.size > 200) measureCache.clear();
    measureCache.set(key, m);
  }
  return m;
}
