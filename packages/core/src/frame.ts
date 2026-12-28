/**
 * Frame resolution: turn "the project at frame N" into an ordered list of layers with every
 * animated value evaluated. This is the contract between the model and the renderer — the
 * compositor never looks at keyframes, tracks or transitions windows itself.
 */
import { animated, maskAt } from './keyframes';
import { clipEnd, clipsOnTrack, findIndexAtOrBefore, sourceTimeAt, tracksOf } from './query';
import { innerFrameAt, instanceState, isCompound, viewOf } from './sequences';
import { wordAt } from './spoken';
import { IDENTITY_ANIM, textAnimAt, type AnimModifiers } from './textAnim';
import { easeProgress, getTransitionDef } from './transitions';
import type { Clip, ID, Mask, Project, Track, Transition } from './types';
import { clamp, dbToGain, memoByRef } from './util';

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
  /** The mask of the clip as it is at this frame, or null. */
  mask: Mask | null;
  anim: AnimModifiers;
  /**
   * The word of a title that is being said, by its number in `wordsOf`, or -1 before the first one.
   * Null when its words are not shown as they are spoken, and of every other clip.
   */
  word: number | null;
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
  /**
   * Set on a frame that is not whole: more is nested in it than one frame may hold (`FRAME_LIMIT`),
   * and some of its compound clips draw nothing for that reason. It is the id of the lowest clip of
   * the timeline itself that something is left out of.
   */
  partial?: ID;
}

/**
 * The most layers that compound clips may add to one frame. Counted is the work, not what is drawn
 * in the end: every track that is gone through inside a compound clip, one more for the second side
 * of a transition, and in a look ahead (`upcomingVideo`) every clip that is come to in there.
 *
 * A compound clip is gone into again for every way that leads to it, and that multiplies: a hundred
 * clips can be put together so that one frame asks for millions of layers and takes many seconds.
 * A project somebody works in is far from this many. A compound clip whose tracks there is no room
 * left for draws nothing. The count goes in the order in which the frame is put together, which
 * hangs on the document alone, so everyone sees the same, and an export writes the same.
 */
export const FRAME_LIMIT = 2000;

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
  /** The first of those compound clips, a clip of the timeline that was asked for. Null on that itself. */
  outermost: ID | null;
  /** Whether an odd number of those compound clips are reversed. */
  flipped: boolean;
  /** What is left of `FRAME_LIMIT`: one account for the whole of a frame, or of a look ahead. */
  room: Room;
}

interface Room {
  left: number;
  /** The clip of the timeline that something was first left out of for want of room. */
  short: ID | null;
}

const wayFrom = (p: Project): Way => ({
  top: p,
  path: [p.seq],
  prefix: '',
  outermost: null,
  flipped: false,
  room: { left: FRAME_LIMIT, short: null },
});

/**
 * Take `n` from the room there is, for something inside the clip `outermost` of the timeline that
 * was asked for. False, and nothing is taken, when that much is not left.
 */
function take(room: Room, n: number, outermost: ID | null): boolean {
  if (n > room.left) {
    room.short ??= outermost;
    return false;
  }
  room.left -= n;
  return true;
}

/** Whether there is room to go into `clip`, which shows the timeline `view`. An empty one has to be looked at too. */
const roomFor = (way: Way, clip: Clip, view: Project): boolean =>
  take(way.room, Math.max(1, tracksOf(view).video.length), way.outermost ?? clip.id);

/** Whether a clip is the picture of a compound clip. Its sound, a clip of type 'audio', is never drawn. */
const showsSequence = (clip: Clip): boolean => clip.type === 'video' && isCompound(clip);

/** The way as it is inside the compound clip `clip`, which shows the sequence `seq`. */
const wayInto = (way: Way, clip: Clip, seq: ID): Way => ({
  top: way.top,
  path: [...way.path, seq],
  prefix: `${way.prefix}${clip.id}/`,
  outermost: way.outermost ?? clip.id,
  flipped: way.flipped !== !!clip.reverse,
  room: way.room,
});

/**
 * What the compound clip `clip`, a clip of `view`, shows at its local frame: that frame of its
 * sequence, or null where it draws nothing. One rule decides that for picture and sound alike
 * (`instanceState`), from the document and the way alone, so everyone sees the same. And it draws
 * nothing where the frame is full (`FRAME_LIMIT`).
 */
function innerFrame(way: Way, view: Project, clip: Clip, localFrame: number): FrameDesc | null {
  const state = instanceState(way.top, clip, way.path);
  if (state === 'missing' || state === 'loop' || state === 'deep') return null;
  const seq = clip.seqId as ID;
  const contents = viewOf(way.top, seq);
  if (!roomFor(way, clip, contents)) return null;
  return resolveIn(wayInto(way, clip, seq), contents, innerFrameAt(clip, localFrame, view));
}

/** The layer of one clip. With `flat`, what a compound clip shows is not gone into, and not said. */
function layerFor(way: Way, p: Project, clip: Clip, track: Track, frame: number, flat: boolean): ClipLayer {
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
    mask: maskAt(clip, localFrame),
    anim: clip.text ? textAnimAt(clip, clamp(localFrame, 0, clip.duration)) : IDENTITY_ANIM,
    word: wordAt(clip, clamp(localFrame, 0, clip.duration)),
    key: way.prefix + clip.id,
    backwards: way.flipped ? !clip.reverse : clip.reverse,
  };
  if (shows && !flat) layer.inner = innerFrame(way, p, clip, localFrame);
  return layer;
}

/** Length of the two-sided transition on the cut between `a` and `b`, and how much precedes the cut. */
export function cutTransitionWindow(a: Clip, b: Clip): { duration: number; before: number } | null {
  if (!b.transIn || clipEnd(a) !== b.start) return null;
  const duration = clamp(Math.round(b.transIn.duration), 1, Math.max(1, Math.min(a.duration, b.duration)));
  return { duration, before: Math.floor(duration / 2) };
}

/**
 * The enabled clips of a track, in the order they lie on it, and for each of them the last end that
 * it or one before it has. Kept for each list, because one frame can ask the same track many times.
 */
const enabledOf = memoByRef((all: Clip[]): { clips: Clip[]; reach: number[] } => {
  const clips = all.every((c) => c.enabled) ? all : all.filter((c) => c.enabled);
  let end = -Infinity;
  return { clips, reach: clips.map((c) => (end = Math.max(end, clipEnd(c)))) };
});

function resolveTrack(way: Way, p: Project, track: Track, frame: number, flat = false): Layer | null {
  const { clips, reach } = enabledOf(clipsOnTrack(p, track.id));

  // Find the enabled clip covering `frame`. It is the last that starts by then, unless two clips
  // lie on the same frames. In a compound clip going past one of those counts like any other step.
  let curIdx = findIndexAtOrBefore(clips, frame);
  while (curIdx >= 0 && frame >= clipEnd(clips[curIdx])) {
    if (frame >= reach[curIdx] || frame - clips[curIdx].start > 100000) return null;
    if (way.path.length > 1 && !take(way.room, 1, way.outermost)) return null;
    curIdx--;
  }
  if (curIdx < 0) return null;
  const cur = clips[curIdx];

  const mk = (a: Clip | null, b: Clip | null, t: Transition, raw: number, seedId: string): Layer | null => {
    const def = getTransitionDef(t.type);
    // The track was counted for one layer when its sequence was gone into. This is another.
    if (a && b && way.path.length > 1 && !take(way.room, 1, way.outermost)) return null;
    return {
      kind: 'transition',
      a: a ? layerFor(way, p, a, track, frame, flat) : null,
      b: b ? layerFor(way, p, b, track, frame, flat) : null,
      transition: t,
      progress: easeProgress(def?.ease ?? 'linear', raw),
      seed: seedOf(seedId),
    };
  };

  // Incoming two-sided transition (this clip is B).
  const prev: Clip | undefined = clips[curIdx - 1];
  if (prev && cur.transIn) {
    const w = cutTransitionWindow(prev, cur);
    if (w && frame < cur.start + (w.duration - w.before)) {
      const winStart = cur.start - w.before;
      return mk(prev, cur, cur.transIn, (frame - winStart + 1) / (w.duration + 1), cur.id);
    }
  }
  // Outgoing two-sided transition (this clip is A).
  const next: Clip | undefined = clips[curIdx + 1];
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
  return { kind: 'clip', layer: layerFor(way, p, cur, track, frame, flat) };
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
 * is one layer, and carries the frame of its sequence that it shows (`ClipLayer.inner`). The clips
 * of that timeline itself are all there, however many: only what is nested in them can be too much.
 */
export function resolveFrame(p: Project, frame: number): FrameDesc {
  const way = wayFrom(p);
  const desc = resolveIn(way, p, frame);
  if (way.room.short !== null) desc.partial = way.room.short;
  return desc;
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
    const contents = viewOf(way.top, seq);
    if (roomFor(way, clip, contents)) upcomingIn(wayInto(way, clip, seq), contents, first, end, out);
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
  // Inside a compound clip each clip that is come to is counted as well: there can be any number of
  // them before the horizon, and what is not looked ahead to is only drawn a little later.
  const nested = way.path.length > 1;
  for (const track of tracksOf(p).video) {
    if (track.hidden) continue;
    const clips = clipsOnTrack(p, track.id);
    if (!clips.length) continue;
    const layerOf = (clip: Clip, at: number): ClipLayer | undefined =>
      clipLayers(resolveTrack(way, p, track, at)).find((l) => l.clip === clip);
    for (const l of clipLayers(resolveTrack(way, p, track, frame, true))) {
      if (showsSequence(l.clip)) inside(l.clip, clamp(frame, l.clip.start, clipEnd(l.clip) - 1));
    }
    if (back) {
      for (let i = findIndexAtOrBefore(clips, frame); i >= 0; i--) {
        const clip = clips[i];
        const next: Clip | undefined = clips[i + 1];
        // A clip that goes out through a transition is in the picture until that is over.
        const w = next?.enabled ? cutTransitionWindow(clip, next) : null;
        const last = clipEnd(clip) - 1 + (w ? w.duration - w.before : 0);
        if (last < horizon) break;
        if (nested && !take(way.room, 1, way.outermost)) return;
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
      if (nested && !take(way.room, 1, way.outermost)) return;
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
 *
 * A look ahead goes no further than one frame does (`FRAME_LIMIT`). What it does not come to is
 * drawn when its frame comes, and takes its time then.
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
