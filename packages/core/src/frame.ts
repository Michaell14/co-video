/**
 * Frame resolution: turn "the project at frame N" into an ordered list of layers with every
 * animated value evaluated. This is the contract between the model and the renderer — the
 * compositor never looks at keyframes, tracks or transitions windows itself.
 */
import { animated } from './keyframes';
import { clipEnd, clipsOnTrack, findIndexAtOrBefore, sourceTimeAt, tracksOf } from './query';
import { innerFrameAt, instanceState, isCompound, viewOf } from './sequences';
import { IDENTITY_ANIM, textAnimAt, type AnimModifiers } from './textAnim';
import { easeProgress, getTransitionDef } from './transitions';
import type { Clip, ID, Project, Track, Transition } from './types';
import { clamp, dbToGain } from './util';

export interface VisualState {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  cropL: number;
  cropT: number;
  cropR: number;
  cropB: number;
}

export interface ClipLayer {
  clip: Clip;
  track: Track;
  /** Frame relative to the clip start. May fall outside 0…duration inside transition handles. */
  localFrame: number;
  /** Seconds into the source media (clamped to the asset when it is known). */
  sourceTime: number;
  v: VisualState;
  anim: AnimModifiers;
  /**
   * Which showing of the clip this is. A clip inside a compound clip is drawn once for every clip
   * that shows the compound, each time at a frame of its own, so its id alone does not say which
   * picture is meant: the key is the ids of the compound clips gone through from the timeline being
   * drawn, outermost first, and then the clip's own, joined by '/'. On that timeline itself it is
   * the clip's id.
   */
  key: string;
  /**
   * Whether the clip's media runs backwards as the timeline being drawn plays forwards: when the
   * clip and the compound clips it is drawn through are reversed an odd number of times between them.
   */
  backwards: boolean;
  /**
   * On the picture of a compound clip, and on no other clip: the frame of its sequence that it
   * shows. Null when it draws nothing because its sequence does not exist, is one of those it is
   * itself drawn inside of, or lies deeper than compound clips are drawn.
   */
  inner?: FrameDesc | null;
}

export type Layer =
  | { kind: 'clip'; layer: ClipLayer }
  | {
      kind: 'transition';
      a: ClipLayer | null;
      b: ClipLayer | null;
      transition: Transition;
      /** Eased progress, 0…1. */
      progress: number;
      seed: number;
    };

export interface FrameDesc {
  frame: number;
  layers: Layer[];
}

/** Stable pseudo-random 0…1 derived from an id, so stochastic looks are identical for every peer. */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

export function visualStateAt(clip: Clip, localFrame: number): VisualState {
  const k = clip.keyframes;
  // Fast path: most clips have no keyframes at all.
  let any = false;
  for (const _ in k) {
    any = true;
    break;
  }
  if (!any) {
    return {
      x: clip.x,
      y: clip.y,
      scaleX: clip.scaleX,
      scaleY: clip.scaleY,
      rotation: clip.rotation,
      opacity: clip.opacity,
      cropL: clip.cropL,
      cropT: clip.cropT,
      cropR: clip.cropR,
      cropB: clip.cropB,
    };
  }
  return {
    x: animated(clip, 'x', localFrame, clip.x),
    y: animated(clip, 'y', localFrame, clip.y),
    scaleX: animated(clip, 'scaleX', localFrame, clip.scaleX),
    scaleY: animated(clip, 'scaleY', localFrame, clip.scaleY),
    rotation: animated(clip, 'rotation', localFrame, clip.rotation),
    opacity: clamp(animated(clip, 'opacity', localFrame, clip.opacity), 0, 1),
    cropL: animated(clip, 'cropL', localFrame, clip.cropL),
    cropT: animated(clip, 'cropT', localFrame, clip.cropT),
    cropR: animated(clip, 'cropR', localFrame, clip.cropR),
    cropB: animated(clip, 'cropB', localFrame, clip.cropB),
  };
}

/**
 * Where resolution stands on its way down through compound clips: what it has gone through between
 * the timeline that was asked for and the one it is working on.
 */
interface Way {
  /** The project as it was asked for. Every sequence on the way is looked up in it. */
  top: Project;
  /** The sequences gone into, the one that was asked for first. */
  path: readonly ID[];
  /** What the keys of the layers here begin with: the id of each compound clip gone through, then '/'. */
  prefix: string;
  /** Whether an odd number of those compound clips are reversed. */
  flipped: boolean;
}

const wayFrom = (p: Project): Way => ({ top: p, path: [p.seq], prefix: '', flipped: false });

/** Whether a clip is the picture of a compound clip. Its sound, a clip of type 'audio', is never drawn. */
const showsSequence = (clip: Clip): boolean => clip.type === 'video' && isCompound(clip);

/** The way as it is inside the compound clip `clip`, which shows the sequence `seq`. */
const wayInto = (way: Way, clip: Clip, seq: ID): Way => ({
  top: way.top,
  path: [...way.path, seq],
  prefix: `${way.prefix}${clip.id}/`,
  flipped: way.flipped !== !!clip.reverse,
});

/**
 * What the compound clip `clip`, a clip of `view`, shows at its local frame: that frame of its
 * sequence, or null where it draws nothing. One rule decides that for picture and sound alike
 * (`instanceState`), from the document and the way alone, so everyone sees the same.
 */
function innerFrame(way: Way, view: Project, clip: Clip, localFrame: number): FrameDesc | null {
  const state = instanceState(way.top, clip, way.path);
  if (state === 'missing' || state === 'loop' || state === 'deep') return null;
  const seq = clip.seqId as ID;
  return resolveIn(wayInto(way, clip, seq), viewOf(way.top, seq), innerFrameAt(clip, localFrame, view));
}

function layerFor(way: Way, p: Project, clip: Clip, track: Track, frame: number): ClipLayer {
  const localFrame = frame - clip.start;
  let sourceTime = sourceTimeAt(clip, localFrame, p);
  // A compound clip has no file whose length could hold it back: where it ends is the business of
  // the frame it shows.
  const shows = showsSequence(clip);
  const asset = !shows && clip.assetId ? p.assets[clip.assetId] : undefined;
  if (asset && asset.duration > 0) sourceTime = clamp(sourceTime, 0, Math.max(0, asset.duration - 1e-3));
  else if (sourceTime < 0) sourceTime = 0;
  const layer: ClipLayer = {
    clip,
    track,
    localFrame,
    sourceTime,
    v: visualStateAt(clip, localFrame),
    anim: clip.text ? textAnimAt(clip, clamp(localFrame, 0, clip.duration)) : IDENTITY_ANIM,
    key: way.prefix + clip.id,
    backwards: way.flipped ? !clip.reverse : clip.reverse,
  };
  if (shows) layer.inner = innerFrame(way, p, clip, localFrame);
  return layer;
}

/** Length of the two-sided transition on the cut between `a` and `b`, and how much precedes the cut. */
export function cutTransitionWindow(a: Clip, b: Clip): { duration: number; before: number } | null {
  if (!b.transIn || clipEnd(a) !== b.start) return null;
  const duration = clamp(Math.round(b.transIn.duration), 1, Math.max(1, Math.min(a.duration, b.duration)));
  return { duration, before: Math.floor(duration / 2) };
}

function resolveTrack(way: Way, p: Project, track: Track, frame: number): Layer | null {
  const all = clipsOnTrack(p, track.id);
  if (!all.length) return null;
  const idx = findIndexAtOrBefore(all, frame);

  // Find the enabled clip covering `frame`, plus its enabled neighbours.
  let cur: Clip | null = null;
  let curIdx = -1;
  for (let i = idx; i >= 0; i--) {
    const c = all[i];
    if (c.enabled && frame < clipEnd(c)) {
      cur = c;
      curIdx = i;
      break;
    }
    if (frame - c.start > 100000) break;
  }
  const prevEnabled = (from: number): Clip | null => {
    for (let i = from - 1; i >= 0; i--) if (all[i].enabled) return all[i];
    return null;
  };
  const nextEnabled = (from: number): Clip | null => {
    for (let i = from + 1; i < all.length; i++) if (all[i].enabled) return all[i];
    return null;
  };

  if (!cur) return null;

  const mk = (a: Clip | null, b: Clip | null, t: Transition, raw: number, seedId: string): Layer => {
    const def = getTransitionDef(t.type);
    return {
      kind: 'transition',
      a: a ? layerFor(way, p, a, track, frame) : null,
      b: b ? layerFor(way, p, b, track, frame) : null,
      transition: t,
      progress: easeProgress(def?.ease ?? 'linear', raw),
      seed: seedOf(seedId),
    };
  };

  // Incoming two-sided transition (this clip is B).
  const prev = prevEnabled(curIdx);
  if (prev && cur.transIn) {
    const w = cutTransitionWindow(prev, cur);
    if (w && frame < cur.start + (w.duration - w.before)) {
      const winStart = cur.start - w.before;
      return mk(prev, cur, cur.transIn, (frame - winStart + 1) / (w.duration + 1), cur.id);
    }
  }
  // Outgoing two-sided transition (this clip is A).
  const next = nextEnabled(curIdx);
  let outgoingCut = false;
  if (next && next.transIn) {
    const w = cutTransitionWindow(cur, next);
    if (w) {
      outgoingCut = true;
      const winStart = next.start - w.before;
      if (frame >= winStart)
        return mk(cur, next, next.transIn, (frame - winStart + 1) / (w.duration + 1), next.id);
    }
  }
  // One-sided fades from / to nothing.
  const local = frame - cur.start;
  if (cur.transIn && !(prev && clipEnd(prev) === cur.start)) {
    const d = clamp(Math.round(cur.transIn.duration), 1, cur.duration);
    if (local < d) return mk(null, cur, cur.transIn, (local + 1) / (d + 1), cur.id);
  }
  if (cur.transOut && !outgoingCut) {
    const d = clamp(Math.round(cur.transOut.duration), 1, cur.duration);
    const into = local - (cur.duration - d);
    if (into >= 0) return mk(cur, null, cur.transOut, (into + 1) / (d + 1), cur.id + 'o');
  }
  return { kind: 'clip', layer: layerFor(way, p, cur, track, frame) };
}

/** The frame `frame` of `p`, a sequence reached along `way`. */
function resolveIn(way: Way, p: Project, frame: number): FrameDesc {
  const layers: Layer[] = [];
  for (const track of tracksOf(p).video) {
    if (track.hidden) continue;
    const layer = resolveTrack(way, p, track, frame);
    if (layer) layers.push(layer);
  }
  return { frame, layers };
}

/**
 * Everything visible at `frame` of the timeline that `p` shows, bottom layer first. A compound clip
 * is one layer, and carries the frame of its sequence that it shows (`ClipLayer.inner`).
 */
export function resolveFrame(p: Project, frame: number): FrameDesc {
  return resolveIn(wayFrom(p), p, frame);
}

/** The clips a layer is made of: the one it is, or the sides of a transition. */
function clipLayers(layer: Layer | null): ClipLayer[] {
  if (!layer) return [];
  if (layer.kind === 'clip') return [layer.layer];
  const out: ClipLayer[] = [];
  if (layer.a) out.push(layer.a);
  if (layer.b) out.push(layer.b);
  return out;
}

/**
 * Whether `clip` starts with the frame that follows the last one of `prev`, the clip before it on
 * its track: two pieces of one take, or of one compound clip, cut and left where they were. What
 * plays `prev` then has that frame ready when the cut comes.
 */
function continues(p: Project, prev: Clip | undefined, clip: Clip): boolean {
  if (!prev || !prev.enabled || prev.type !== 'video' || prev.assetId !== clip.assetId) return false;
  if ((prev.seqId ?? null) !== (clip.seqId ?? null)) return false;
  if (prev.reverse !== clip.reverse || clipEnd(prev) !== clip.start || clip.transIn) return false;
  const next = sourceTimeAt(prev, clip.start - prev.start, p);
  return Math.abs(sourceTimeAt(clip, 0, p) - next) < 0.5 / (p.settings.fpsNum / p.settings.fpsDen);
}

/** The video layers with a file in `desc`, those inside compound clips too, added to `out`. */
function videoIn(desc: FrameDesc | null | undefined, out: ClipLayer[]): void {
  if (!desc) return;
  for (const layer of desc.layers) {
    for (const l of clipLayers(layer)) {
      if (l.inner !== undefined) videoIn(l.inner, out);
      else if (l.clip.type === 'video' && l.clip.assetId) out.push(l);
    }
  }
}

function upcomingIn(way: Way, p: Project, frame: number, horizon: number, out: ClipLayer[]): void {
  // A compound clip that plays its sequence backwards has it looked through from a frame back to
  // an earlier one: clips are then come to at their ends.
  const back = horizon < frame;
  // What comes up inside the compound clip `clip` between its frame `from`, which it shows or
  // comes in with, and the horizon. A clip that holds its frame comes to nothing in its sequence.
  const inside = (clip: Clip, from: number): void => {
    const to = back ? Math.max(horizon, clip.start) : Math.min(horizon, clipEnd(clip) - 1);
    if (back ? to >= from : to <= from) return;
    const state = instanceState(way.top, clip, way.path);
    if (state !== 'ok') return;
    const first = innerFrameAt(clip, from - clip.start, p);
    const end = innerFrameAt(clip, to - clip.start, p);
    if (end === first) return;
    const seq = clip.seqId as ID;
    upcomingIn(wayInto(way, clip, seq), viewOf(way.top, seq), first, end, out);
  };
  // All that the compound clip `found` comes in with. Of a piece that goes on where the piece
  // beside it leaves off, only what that one, `beside`, is not showing at the cut: a clip of the
  // sequence that begins, or backwards ends, exactly where the compound clip was cut.
  const comesIn = (found: ClipLayer, beside: ClipLayer | undefined): void => {
    const starts: ClipLayer[] = [];
    videoIn(found.inner, starts);
    if (!beside) out.push(...starts);
    else {
      // A layer inside either piece by what follows the piece's own key in its key.
      const going: ClipLayer[] = [];
      videoIn(beside.inner, going);
      const shown = new Set(going.map((l) => l.key.slice(beside.key.length)));
      for (const l of starts) if (!shown.has(l.key.slice(found.key.length))) out.push(l);
    }
  };
  for (const track of tracksOf(p).video) {
    if (track.hidden) continue;
    const clips = clipsOnTrack(p, track.id);
    if (!clips.length) continue;
    const layerOf = (clip: Clip, at: number): ClipLayer | undefined =>
      clipLayers(resolveTrack(way, p, track, at)).find((l) => l.clip === clip);
    for (const l of clipLayers(resolveTrack(way, p, track, frame))) {
      if (l.inner) inside(l.clip, clamp(frame, l.clip.start, clipEnd(l.clip) - 1));
    }
    if (back) {
      for (let i = findIndexAtOrBefore(clips, frame); i >= 0; i--) {
        const clip = clips[i];
        const next: Clip | undefined = clips[i + 1];
        // A clip that goes out through a transition is in the picture until that is over.
        const w = next?.enabled ? cutTransitionWindow(clip, next) : null;
        const last = clipEnd(clip) - 1 + (w ? w.duration - w.before : 0);
        if (last < horizon) break;
        if (last >= frame || clip.type !== 'video' || !clip.enabled) continue;
        const shows = isCompound(clip);
        if (!shows && !clip.assetId) continue;
        // Two pieces of one take follow one another backwards as they do forwards.
        const carriesOn = !!next?.enabled && continues(p, clip, next);
        if (carriesOn && !shows) continue;
        const found = layerOf(clip, last);
        if (!found) continue;
        if (!shows) out.push(found);
        else {
          comesIn(found, carriesOn ? layerOf(next, next.start) : undefined);
          inside(clip, clipEnd(clip) - 1);
        }
      }
      continue;
    }
    for (let i = findIndexAtOrBefore(clips, frame) + 1; i < clips.length; i++) {
      const clip = clips[i];
      if (clip.start > horizon) break;
      if (clip.type !== 'video' || !clip.enabled) continue;
      const shows = isCompound(clip);
      if (!shows && !clip.assetId) continue;
      const carriesOn = continues(p, clips[i - 1], clip);
      if (carriesOn && !shows) continue;
      // A clip that comes in through a transition is in the picture from where that begins.
      const lead = clip.transIn ? Math.floor(clip.transIn.duration / 2) : 0;
      const first = clip.start - lead;
      if (first <= frame) continue;
      const found = layerOf(clip, Math.max(first, 0));
      if (!found) continue;
      if (!shows) out.push(found);
      else {
        comesIn(found, carriesOn ? layerOf(clips[i - 1], clip.start - 1) : undefined);
        inside(clip, clip.start);
      }
    }
  }
}

/**
 * The video clips that playback is about to reach: those that are not in the picture at `frame`
 * and come into it by the frame `horizon` (a frame of the same timeline, not a number of frames),
 * each as the layer it will first be drawn as. It looks inside compound clips, both those in the
 * picture and those coming up, so every layer says which showing of its clip it is (`key`), which
 * way its file runs (`backwards`) and where in the file it starts (`sourceTime`). Only clips with a
 * video file are named: nothing else needs time to get ready.
 *
 * A clip that goes on where the clip before it on its track leaves off is passed over: whatever
 * plays that one has its first frame.
 */
export function upcomingVideo(p: Project, frame: number, horizon: number): ClipLayer[] {
  const out: ClipLayer[] = [];
  if (horizon > frame) upcomingIn(wayFrom(p), p, frame, horizon, out);
  return out;
}

/** Asset ids needed to draw a frame (used for pre-loading). */
export function assetsInFrame(desc: FrameDesc): string[] {
  const out: string[] = [];
  const add = (l: ClipLayer | null) => {
    if (l?.clip.assetId) out.push(l.clip.assetId);
    if (l?.clip.grade?.lutId) out.push(l.clip.grade.lutId);
    if (l?.inner) out.push(...assetsInFrame(l.inner));
  };
  for (const l of desc.layers) {
    if (l.kind === 'clip') add(l.layer);
    else {
      add(l.a);
      add(l.b);
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────────────── audio ──

/** Equal-power fade curve. */
export const fadeCurve = (t: number): number => Math.sin((clamp(t, 0, 1) * Math.PI) / 2);

/** Linear gain of an audio clip at a clip-local frame: volume (incl. keyframes) × fades. */
export function clipGainAt(clip: Clip, localFrame: number): number {
  if (clip.audioMuted || !clip.enabled) return 0;
  let g = dbToGain(animated(clip, 'volume', localFrame, clip.volume));
  if (clip.fadeIn > 0 && localFrame < clip.fadeIn) g *= fadeCurve(localFrame / clip.fadeIn);
  const remaining = clip.duration - localFrame;
  if (clip.fadeOut > 0 && remaining < clip.fadeOut) g *= fadeCurve(remaining / clip.fadeOut);
  return g;
}

/** Frames at which a clip's gain envelope changes slope; used to build audio automation curves. */
export function gainBreakpoints(clip: Clip): number[] {
  const pts = new Set<number>([0, clip.duration]);
  if (clip.fadeIn > 0) pts.add(Math.min(clip.fadeIn, clip.duration));
  if (clip.fadeOut > 0) pts.add(Math.max(0, clip.duration - clip.fadeOut));
  for (const k of clip.keyframes.volume ?? []) if (k.t > 0 && k.t < clip.duration) pts.add(k.t);
  return Array.from(pts).sort((a, b) => a - b);
}
