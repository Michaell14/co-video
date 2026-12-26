/**
 * Where a film shows nothing at all: the holes between its shots, and its end when the sound runs on
 * after the last picture. Both are easily left behind by an edit, hard to see on a long timeline, and
 * in the exported file they are black. The export dialog lists them before the file is made.
 *
 * Much black is wanted, and is not told of. A fade out of black or into it lies on the clip that fades,
 * so it never comes up here. A title on black fills the frame as far as this is concerned, and a short
 * pause beside a fade or a title belongs to it. A film of nothing but words has no holes. What a compound
 * clip shows is looked at from inside: it can have holes of its own, which are not seen on the timeline
 * it lies on.
 *
 * What could not be drawn for another reason (a file that is missing, a compound clip that has lost its
 * contents) is no hole: `checkExportMedia` finds that, and says it in its own words.
 */
import {
  animated,
  audioPlan,
  clipEnd,
  clipLabel,
  clipsOnTrack,
  formatClock,
  framesToSeconds,
  innerFrameAt,
  instanceState,
  isCompound,
  secondsToFrames,
  sequenceEnd,
  trackLabel,
  tracksOf,
  viewOf,
  type Clip,
  type Fps,
  type ID,
  type Project,
} from '@tandem/core';
import { isCaptionTrack } from '../../state/edits';
import { framesWithin } from '../timeline/pictureLoss';

/** Why nothing is seen in a stretch, as far as that says what to do about it. */
export type BlackCause =
  /** No clip is there. */
  | { kind: 'gap' }
  /** A compound clip is there, and has a hole inside: `at` is the first frame of it in there. */
  | { kind: 'inside'; clipId: ID; seq: ID; at: number }
  /** Clips are there, and are switched off. */
  | { kind: 'off'; clipIds: ID[] }
  /** Clips are there, on a track that is hidden. */
  | { kind: 'hidden'; trackId: ID };

/** Frames `[from, to)` of the main timeline in which nothing is seen. */
export interface Black {
  /** The part of it that is exported. */
  from: number;
  to: number;
  /** All of it: a marked range can begin or end in the middle. */
  start: number;
  end: number;
  /** It is before the first picture, between two, after the last, or there is no picture at all. */
  place: 'start' | 'middle' | 'end' | 'all';
  cause: BlackCause;
}

/** Something that is seen, over the frames `[from, to)` of the timeline it is on. */
interface Seen {
  from: number;
  to: number;
  /** It comes out of nothing, or goes into it, by a transition or by its opacity. */
  fadesIn: boolean;
  fadesOut: boolean;
  /** It covers a small part of the frame, like a title or a logo, and stands on whatever is behind it. */
  small: boolean;
}

/** Seconds: black that is no longer than this beside a fade or a title is a pause that somebody made. */
const PAUSE = 2;
/** The share of the frame below which a picture is something that lies on another, and not a shot. */
const SMALL = 1 / 4;
/** The share of a hole that clips which are not shown have to take up to be what is missing there. */
const MOSTLY = 1 / 2;
/** Opacity: a clip below this cannot be seen. */
const UNSEEN = 0.02;
/**
 * The most stretches that compound clips are looked into for. Compound clips multiply what is nested in
 * them, and shots that follow each other are one stretch, so that no edited film comes near it.
 */
const MOST = 5000;

const hasKeys = (c: Clip, prop: string): boolean => !!c.keyframes[prop]?.length;

/** Whether a clip is without a trace on every frame of its own: nobody left it there to be seen. */
function invisible(c: Clip): boolean {
  if (hasKeys(c, 'opacity')) return c.keyframes.opacity.every((k) => k.v < UNSEEN);
  if (c.opacity < UNSEEN) return true;
  return c.type === 'text' && !c.text?.content.trim() && !c.text?.bg.enabled;
}

/** The size of a clip's box before it is scaled, in shares of the width and the height of the frame. */
function boxOf(c: Clip, p: Project): [number, number] {
  if (c.type === 'shape') return c.shape ? [c.shape.w, c.shape.h] : [0, 0];
  const asset = c.assetId ? p.assets[c.assetId] : undefined;
  if (!asset || !(asset.width > 0 && asset.height > 0)) return [1, 1];
  const { width, height } = p.settings;
  const w = asset.width / width;
  const h = asset.height / height;
  if (c.fit === 'none') return [w, h];
  return c.fit === 'contain' ? [w / Math.max(w, h), h / Math.max(w, h)] : [1, 1];
}

/** Whether a clip lies on the picture and is not the picture: words, a logo, a small shape. */
function isSmall(c: Clip, p: Project): boolean {
  if (c.type === 'text') return true;
  // Its size changes over the clip, and is not asked about frame by frame.
  if (hasKeys(c, 'scaleX') || hasKeys(c, 'scaleY')) return false;
  const [w, h] = boxOf(c, p);
  const wide = Math.min(1, w * Math.abs(c.scaleX)) * Math.max(0, 1 - c.cropL - c.cropR);
  const high = Math.min(1, h * Math.abs(c.scaleY)) * Math.max(0, 1 - c.cropT - c.cropB);
  return wide * high < SMALL;
}

const fades = (c: Clip) => ({
  in: !!c.transIn || animated(c, 'opacity', 0, c.opacity) < UNSEEN,
  out: !!c.transOut || animated(c, 'opacity', c.duration - 1, c.opacity) < UNSEEN,
});

/** Where the stretches of `list` cover the frames together, in order. An edge fades where one that ends there does. */
function together(list: Seen[]): Seen[] {
  const out: Seen[] = [];
  for (const s of [...list].sort((a, b) => a.from - b.from || b.to - a.to)) {
    const last = out.at(-1);
    if (!last || s.from > last.to) {
      out.push({ ...s });
      continue;
    }
    if (s.from === last.from) last.fadesIn ||= s.fadesIn;
    if (s.to === last.to) last.fadesOut ||= s.fadesOut;
    if (s.to > last.to) {
      last.to = s.to;
      last.fadesOut = s.fadesOut;
    }
  }
  return out;
}

/** The frame after the last one in which anything of the project is heard, or 0. */
export const soundEnd = (p: Project): number =>
  audioPlan(p).voices.reduce((most, v) => Math.max(most, v.to), 0);

/** What is known of the sequences that were gone into, and how much may still be. */
interface Search {
  known: Map<string, Seen[]>;
  left: number;
}

/** Everything that is seen on the timeline that `p` shows. `path` is how it was come to: see `instanceState`. */
function seenOn(p: Project, path: readonly ID[], search: Search): Seen[] {
  const key = `${path.length} ${p.seq}`;
  const known = search.known.get(key);
  if (known) return known;
  const out: Seen[] = [];
  for (const track of tracksOf(p).video) {
    // Captions are there to be read over the picture, and are no picture.
    if (track.hidden || isCaptionTrack(track)) continue;
    for (const c of clipsOnTrack(p, track.id)) {
      if (!c.enabled || c.type === 'audio' || c.type === 'adjustment' || invisible(c)) continue;
      const fade = fades(c);
      const small = isSmall(c, p);
      const whole = { from: c.start, to: clipEnd(c), fadesIn: fade.in, fadesOut: fade.out, small };
      const state = isCompound(c) ? instanceState(p, c, path) : null;
      if (state === 'empty') continue;
      if (state !== 'ok' || search.left <= 0) {
        out.push(whole);
        continue;
      }
      const seq = c.seqId as ID;
      const at = (f: number): number => innerFrameAt(c, f, p);
      for (const s of seenOn(viewOf(p, seq), [...path, seq], search)) {
        search.left--;
        const found = framesWithin(c.duration, c.reverse, at, s.from, s.to);
        if (!found) continue;
        const [first, last] = c.reverse ? [s.fadesOut, s.fadesIn] : [s.fadesIn, s.fadesOut];
        const headed = c.reverse ? at(found.from) === s.to - 1 : at(found.from) === s.from;
        const tailed = c.reverse ? at(found.to - 1) === s.from : at(found.to - 1) === s.to - 1;
        out.push({
          from: c.start + found.from,
          to: c.start + found.to,
          fadesIn: (first && headed) || (found.from === 0 && fade.in),
          fadesOut: (last && tailed) || (found.to === c.duration && fade.out),
          small: small || s.small,
        });
      }
    }
  }
  const all = [...together(out.filter((s) => !s.small)), ...out.filter((s) => s.small)];
  search.known.set(key, all);
  return all;
}

/** The parts of `[from, to)` that none of `list` covers. */
function without(from: number, to: number, list: readonly Seen[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let at = from;
  for (const s of [...list].sort((a, b) => a.from - b.from)) {
    if (s.from > at) out.push({ from: at, to: Math.min(to, s.from) });
    at = Math.max(at, s.to);
    if (at >= to) break;
  }
  if (at < to) out.push({ from: at, to });
  return out;
}

/** Of a hole in the timeline that `p` shows: its parts, each with the reason that nothing is seen there. */
function causesIn(p: Project, from: number, to: number): { from: number; to: number; cause: BlackCause }[] {
  const out: { from: number; to: number; cause: BlackCause }[] = [];
  /** What would be seen there, by what keeps it from being seen: its track, or its own switch. */
  const off: Clip[] = [];
  const hidden = new Map<ID, Clip[]>();
  const holding: Clip[] = [];
  for (const track of tracksOf(p).video) {
    const there = clipsOnTrack(p, track.id).filter(
      (c) => c.start < to && clipEnd(c) > from && c.type !== 'adjustment' && c.type !== 'audio',
    );
    if (!track.hidden) {
      off.push(...there.filter((c) => !c.enabled && !isCaptionTrack(track)));
      holding.push(...there.filter((c) => c.enabled && isCompound(c)));
    } else if (!isCaptionTrack(track))
      hidden.set(
        track.id,
        there.filter((c) => c.enabled),
      );
  }
  /** How much of `[a, b)` clips take up. */
  const share = (clips: readonly Clip[], a: number, b: number): number =>
    clips.reduce((n, c) => n + Math.max(0, Math.min(b, clipEnd(c)) - Math.max(a, c.start)), 0) / (b - a);
  const edges = new Set([from, to]);
  for (const c of holding) for (const e of [c.start, clipEnd(c)]) if (e > from && e < to) edges.add(e);
  const cuts = [...edges].sort((a, b) => a - b);
  for (let i = 1; i < cuts.length; i++) {
    const [a, b] = [cuts[i - 1], cuts[i]];
    const holder = holding.find((c) => share([c], a, b) > 0);
    // What takes up most of the hole is what was meant to be there.
    const track = [...hidden].find(([, clips]) => share(clips, a, b) >= MOSTLY);
    let cause: BlackCause = { kind: 'gap' };
    if (holder)
      cause = {
        kind: 'inside',
        clipId: holder.id,
        seq: holder.seqId as ID,
        at: innerFrameAt(holder, a - holder.start, p),
      };
    else if (share(off, a, b) >= MOSTLY)
      cause = { kind: 'off', clipIds: off.filter((c) => share([c], a, b) > 0).map((c) => c.id) };
    else if (track) cause = { kind: 'hidden', trackId: track[0] };
    // Another compound clip that begins or ends in the middle of a hole does not make two of it.
    const before = out.at(-1);
    const goesOn =
      before?.cause.kind === 'inside' && cause.kind === 'inside' && before.cause.clipId === cause.clipId;
    if (goesOn) before.to = b;
    else out.push({ from: a, to: b, cause });
  }
  return out;
}

const hasCaptions = (p: Project): boolean =>
  tracksOf(p).video.some(
    (t) => !t.hidden && isCaptionTrack(t) && clipsOnTrack(p, t.id).some((c) => c.enabled && !invisible(c)),
  );

/** Whether what is small and seen over `s` lies on the picture around the hole `[from, to)`, and does not fill it. */
const liesOver = (s: Seen, from: number, to: number, end: number): boolean =>
  (s.from < from && s.to > to) || (s.from <= 0 && s.to >= end && !(from <= 0 && to >= end));

/**
 * The stretches of the frames `[from, to)` of the main timeline in which the film shows nothing and
 * nobody seems to have wanted that, in order. `project` is the project seen from its main timeline.
 */
export function findBlack(project: Project, from = 0, to = Infinity): Black[] {
  if (from >= to) return [];
  const end = sequenceEnd(project);
  const seen = seenOn(project, [project.seq], { known: new Map(), left: MOST });
  const small = seen.filter((s) => s.small);
  const shots = seen.filter((s) => !s.small);
  // Words on black, with music or a voice, are a film as well, and pause where the sound does.
  if (!shots.length && (small.length || hasCaptions(project))) return [];
  const pause = secondsToFrames(PAUSE, project.settings);
  const out: Black[] = [];
  /** Where something is first seen, and where the last of it ends. */
  let first = Infinity;
  let last = -Infinity;
  const holes: { from: number; to: number }[] = [];
  for (const s of shots) [first, last] = [Math.min(first, s.from), Math.max(last, s.to)];
  for (const hole of without(0, end, shots)) {
    // A title or a logo that stands in the hole fills it. One that was there before it and is there
    // after it lies on the film, and would lie on black.
    const fills = small.filter(
      (s) => s.to > hole.from && s.from < hole.to && !liesOver(s, hole.from, hole.to, end),
    );
    for (const s of fills) [first, last] = [Math.min(first, s.from), Math.max(last, s.to)];
    for (const part of without(hole.from, hole.to, fills)) {
      const beside =
        shots.some((s) => (s.to === part.from && s.fadesOut) || (s.from === part.to && s.fadesIn)) ||
        fills.some((s) => s.to === part.from || s.from === part.to);
      if (!(beside && part.to - part.from <= pause)) holes.push(part);
    }
  }
  for (const hole of holes) {
    const place =
      first > last ? 'all' : hole.to <= first ? 'start' : hole.from >= last ? 'end' : ('middle' as const);
    for (const part of causesIn(project, hole.from, hole.to)) {
      if (part.from >= to || part.to <= from) continue;
      out.push({
        from: Math.max(from, part.from),
        to: Math.min(to, part.to),
        start: part.from,
        end: part.to,
        place,
        cause: part.cause,
      });
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────── words ──

/** How long a stretch is, as it is said: `3 frames`, `4.5 s`, `1:04`. */
export function describeLength(frames: number, at: Fps): string {
  const seconds = framesToSeconds(frames, at);
  if (seconds < 1) return `${frames} ${frames === 1 ? 'frame' : 'frames'}`;
  if (seconds < 59.95) return `${Math.round(seconds * 10) / 10} s`;
  return formatClock(Math.round(seconds));
}

/** Whether what is seen where nothing is seen is black: a project can have another background. */
const onBlack = (p: Project): boolean => /^#0+$/.test(p.settings.background);

/** What there is to say of all of them together. `from` and `to` are what is exported. */
export function describeBlacks(p: Project, blacks: readonly Black[], from: number, to: number): string {
  const seen = onBlack(p) ? 'The picture is black' : 'Only the background is seen';
  if (blacks.reduce((sum, b) => sum + b.to - b.from, 0) >= Math.min(to, sequenceEnd(p)) - from)
    return `${seen} from start to end.`;
  return `${seen} in ${blacks.length === 1 ? 'one place' : `${blacks.length} places`}.`;
}

/** How long one of them is, where it is, and what is the matter there. `heard` is where the last sound ends. */
export function describeBlack(p: Project, black: Black, heard: number): string {
  const { cause, place, from, to } = black;
  const length = describeLength(to - from, p.settings);
  const last = place === 'end' ? ' at the end' : '';
  // What is there and not shown is what to look for, wherever in the film it is.
  if (cause.kind === 'off') {
    const [first, ...more] = cause.clipIds;
    if (more.length) return `${length}${last}, where ${more.length + 1} clips are disabled`;
    return `${length}${last}, where “${clipLabel(p, p.clips[first])}” is disabled`;
  }
  if (cause.kind === 'hidden') {
    const track = p.tracks[cause.trackId];
    return `${length}${last}, where track ${track.name || trackLabel(p, track)} is hidden`;
  }
  const at = {
    start: ' at the start',
    middle: cause.kind === 'gap' ? ' between two clips' : '',
    end: `${last}, ${heard > from ? 'while the sound goes on' : 'without a sound'}`,
    all: '',
  }[place];
  const within = cause.kind === 'inside' ? ` inside “${clipLabel(p, p.clips[cause.clipId])}”` : '';
  return `${length}${within}${at}`;
}
