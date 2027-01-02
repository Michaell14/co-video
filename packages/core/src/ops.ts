/**
 * Editing operations.
 *
 * Every function here is pure: it inspects a Project snapshot and returns the list of atomic `Edit`s
 * that perform the operation. Callers either commit them to the ProjectStore (one undo step, synced to
 * collaborators) or run them through `applyEdits` to render a live preview while dragging.
 */
import {
  CLIP_TYPE_COLORS,
  COMPOUND_COLOR,
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  hasSourceTime,
  makeClip,
} from './defaults';
import { isHiding } from './effects';
import { thinned } from './followPath';
import { cutTransitionWindow } from './frame';
import { newId } from './ids';
import {
  animated,
  backwards,
  conformEasing,
  evalKeyframes,
  fxPath,
  isOfMask,
  maskAt,
  maskKeyOf,
  remapKeyframes,
  scaleKeyframes,
  shiftKeyframes,
  upsertKeyframe,
} from './keyframes';
import {
  type MediaExtent,
  clipEnd,
  clipsOnTrack,
  findIndexAtOrBefore,
  frameOfMedia,
  handles,
  inStep,
  isRegionFree,
  linkedIds,
  mediaAt,
  NEARLY,
  neighbors,
  sourcePerFrame,
  sourceSpan,
  sourceTimeAt,
  trackLabel,
  tracksOf,
} from './query';
import { mediaToStream, rampTable, shiftRamp, streamToMedia, tidyRamp } from './ramp';
import {
  beginsAt,
  below,
  clipAtFps,
  everySequence,
  frameForFrame,
  heldTo,
  innerFrameAt,
  keepsTo,
  lengthShown,
  mediaExtent,
  nestRefusal,
  rootOf,
  sequenceOf,
  sourceInFor,
  timelineStart,
  trackFor,
} from './sequences';
import { heldWords, moveWords } from './spoken';
import { steadyPiece } from './steady';
import { applyEdits } from './store';
import { type Fps, fpsOf, framesToSeconds, sameRate, secondsToFrame } from './time';
import type {
  Asset,
  Clip,
  ClipType,
  Easing,
  Edit,
  EffectInstance,
  ID,
  Keyframe,
  ParamValue,
  Project,
  RampPoint,
  ShapeProps,
  TextProps,
  Track,
  TrackKind,
  Transition,
} from './types';
import { clamp, deepEqual, roundHalfUp } from './util';

export interface OpResult {
  edits: Edit[];
  /** Ids of clips created by the operation, for selecting them afterwards. */
  created: ID[];
}

export const trackKindFor = (type: ClipType): TrackKind => (type === 'audio' ? 'audio' : 'video');

// ───────────────────────────────────────────────────────────────── retime ──

/** Patch that moves a clip's in/out points on the timeline while keeping its content in place. */
export function retime(clip: Clip, newStart: number, newEnd: number, p: Project): Partial<Clip> {
  const headDelta = newStart - clip.start;
  const tailDelta = clipEnd(clip) - newEnd;
  const duration = Math.max(1, newEnd - newStart);
  const patch: Partial<Clip> = { start: newStart, duration };
  if (clip.ramp && !clip.freeze && hasSourceTime(clip.type)) {
    // On a ramp an edge moves along the ramp's own clock. The ramp stays where it is on the media
    // and is not written, so every frame that is kept shows what it showed.
    const delta = clip.reverse ? tailDelta : headDelta;
    const sourceIn = mediaAt(clip, delta, p);
    if (delta !== 0 && Number.isFinite(sourceIn)) patch.sourceIn = Math.max(0, sourceIn);
  } else if (hasSourceTime(clip.type)) {
    const per = sourcePerFrame(clip, p);
    const delta = clip.reverse ? tailDelta : headDelta;
    if (delta !== 0) patch.sourceIn = Math.max(0, clip.sourceIn + delta * per);
  }
  if (headDelta !== 0 && Object.keys(clip.keyframes).length) {
    patch.keyframes = shiftKeyframes(clip.keyframes, headDelta);
  }
  if (headDelta !== 0 && clip.text?.words) patch.text = moveWords(clip.text, (at) => at - headDelta);
  if (clip.fadeIn > duration) patch.fadeIn = duration;
  if (clip.fadeOut > duration) patch.fadeOut = duration;
  return patch;
}

/**
 * What a cut makes of the part of a clip from `s` to `e`: its content stays in place, and what
 * belonged to an edge that is gone goes with it (see `cutEdges`).
 */
export function cutPiece(clip: Clip, s: number, e: number, p: Project): Partial<Clip> {
  const text = heldWords(clip);
  const held = text === clip.text ? clip : { ...clip, text };
  const patch = { ...(held !== clip && { text }), ...retime(held, s, e, p) };
  const steady = steadyPiece(p, { ...held, ...patch });
  return {
    ...patch,
    ...(steady !== clip.steady && { steady }),
    ...cutEdges({ ...held, ...patch }, s !== clip.start, e !== clipEnd(clip)),
  };
}

/** A stretch of the timeline: its first frame, and the first one after it. */
export type Span = [number, number];

function mergeSpans(spans: Span[]): Span[] {
  const sorted = spans.filter((s) => s[1] > s[0]).sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/**
 * What a piece of a clip gives up at an edge that a cut has just made. Nothing fades, dissolves or
 * animates across a cut: the other side of it carries straight on.
 */
export function cutEdges(clip: Clip, head: boolean, tail: boolean): Partial<Clip> {
  const patch: Partial<Clip> = {};
  if (head) {
    patch.transIn = null;
    patch.fadeIn = 0;
  }
  if (tail) {
    patch.transOut = null;
    patch.fadeOut = 0;
  }
  const text = clip.text;
  if (text) {
    const dropIn = head && text.animIn.type !== 'none';
    const dropOut = tail && text.animOut.type !== 'none';
    if (dropIn || dropOut) {
      patch.text = {
        ...text,
        animIn: dropIn ? { ...text.animIn, type: 'none' } : text.animIn,
        animOut: dropOut ? { ...text.animOut, type: 'none' } : text.animOut,
      };
    }
  }
  return patch;
}

/** What cuts leave of a clip: the stretches of the timeline it still covers, first to last. */
interface Piece {
  /** The first piece goes on as the clip that was cut, each of the others is a clip of its own. */
  id: ID;
  span: Span;
}

interface Cuts {
  /** The clips that were cut, by id, with what is left of them (nothing when the list is empty). */
  pieces: Map<ID, Piece[]>;
  /** By the link of clips that were cut in two, the link that one side of them can have. */
  spare: Map<ID, ID>;
}

const noCuts = (): Cuts => ({ pieces: new Map(), spare: new Map() });

const shared = (a: Span, b: Span): number => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);

/** The one of `pieces` that `span` shares the most frames with, or the nearest if it touches none. */
function bestPiece(pieces: readonly Piece[], span: Span): number {
  let best = 0;
  for (let i = 1; i < pieces.length; i++) {
    if (shared(pieces[i].span, span) > shared(pieces[best].span, span)) best = i;
  }
  return best;
}

/**
 * Who is linked with whom after cuts. Picture and sound do not have to begin and end together, so
 * a cut through one of them can miss the other. A piece therefore stays with the partner it lies
 * over: the clip of the group with the most pieces leads, and each of its pieces takes from every
 * other member what shares the most frames with it. The link itself stays where a partner is that
 * nothing touched, or with the first pieces that belong together. The others that do get a link of
 * their own, and a piece that is alone gets none. So does one that shares no frame any more with
 * the partner it lay over: pressed or deleted, it would take along something that lies elsewhere.
 */
function linksAfterCuts(p: Project, { pieces: cut, spare }: Cuts): Map<ID, ID | null> {
  const links = new Map<ID, ID | null>();
  const done = new Set<ID>();
  for (const id of cut.keys()) {
    const link = p.clips[id].linkId;
    if (!link || done.has(link)) continue;
    done.add(link);
    const members = linkedIds(p, id).map((m) => {
      const c = p.clips[m];
      const was: Span = [c.start, clipEnd(c)];
      return { was, whole: !cut.has(m), pieces: cut.get(m) ?? [{ id: m, span: was }] };
    });
    const lead = members.reduce((a, b) => (b.pieces.length > a.pieces.length ? b : a));
    if (!lead.pieces.length) continue;
    const groups = lead.pieces.map((piece) => ({ ids: [piece.id], whole: 0 }));
    for (const member of members) {
      if (member === lead) continue;
      const lay = shared(member.was, lead.was) > 0;
      // Two pieces of one clip never share a group: the one that fits it better has the place.
      const taken = new Map<number, Piece>();
      for (const piece of member.pieces) {
        const at = bestPiece(lead.pieces, piece.span);
        const other = taken.get(at);
        const over = lead.pieces[at].span;
        const fits = shared(piece.span, over);
        if ((lay && fits <= 0) || (other && shared(other.span, over) >= fits)) links.set(piece.id, null);
        else {
          if (other) links.set(other.id, null);
          taken.set(at, piece);
        }
      }
      for (const [at, piece] of taken) {
        groups[at].ids.push(piece.id);
        if (member.whole) groups[at].whole++;
      }
    }
    const keeps = groups.reduce((a, b) =>
      (b.whole - a.whole || Math.min(b.ids.length, 2) - Math.min(a.ids.length, 2)) > 0 ? b : a,
    );
    for (const group of groups) {
      let next: ID | null = null;
      if (group === keeps) next = link;
      else if (group.ids.length > 1) {
        next = spare.get(link) ?? newId();
        spare.delete(link);
      }
      for (const m of group.ids) links.set(m, group.ids.length > 1 ? next : null);
    }
  }
  return links;
}

/** `edits` with the links of what they cut put right (see `linksAfterCuts`). */
function relinked(p: Project, edits: Edit[], cuts: Cuts): Edit[] {
  const links = linksAfterCuts(p, cuts);
  if (!links.size) return edits;
  const out = edits.map((e): Edit => {
    const linkId = e.op === 'addClip' ? links.get(e.clip.id) : undefined;
    return e.op === 'addClip' && linkId !== undefined ? { ...e, clip: { ...e.clip, linkId } } : e;
  });
  for (const [id, linkId] of links) {
    if (p.clips[id] && p.clips[id].linkId !== linkId) out.push({ op: 'updateClip', id, patch: { linkId } });
  }
  return out;
}

/** Cut a clip in two at `frame`, which is inside it, and note that in `cuts` for `relinked`. */
function cutInTwo(p: Project, c: Clip, frame: number, cuts: Cuts): { edits: Edit[]; right: Clip } {
  const end = clipEnd(c);
  if (c.linkId && !cuts.spare.has(c.linkId)) cuts.spare.set(c.linkId, newId());
  const right: Clip = { ...c, ...cutPiece(c, frame, end, p), id: newId() };
  cuts.pieces.set(c.id, [
    { id: c.id, span: [c.start, frame] },
    { id: right.id, span: [frame, end] },
  ]);
  return {
    right,
    edits: [
      {
        op: 'updateClip',
        id: c.id,
        patch: cutPiece(c, c.start, frame, p),
      },
      { op: 'addClip', clip: right },
    ],
  };
}

/** Edits that remove the parts of `clip` covered by `regions` (trimming, splitting or deleting it). */
function carve(p: Project, clip: Clip, regions: Span[], cuts: Cuts): Edit[] {
  const end = clipEnd(clip);
  const pieces: Span[] = [];
  let cursor = clip.start;
  for (const [rs, re] of regions) {
    if (re <= cursor) continue;
    if (rs >= end) break;
    if (rs > cursor) pieces.push([cursor, Math.min(rs, end)]);
    cursor = Math.max(cursor, re);
    if (cursor >= end) break;
  }
  if (cursor < end) pieces.push([cursor, end]);
  if (pieces.length === 1 && pieces[0][0] === clip.start && pieces[0][1] === end) return [];
  const left = pieces.map((span, i): Piece => ({ id: i === 0 ? clip.id : newId(), span }));
  cuts.pieces.set(clip.id, left);
  if (left.length === 0) return [{ op: 'removeClip', id: clip.id }];

  return left.map(({ id, span: [s, e] }, i): Edit => {
    const patch = cutPiece(clip, s, e, p);
    return i === 0 ? { op: 'updateClip', id, patch } : { op: 'addClip', clip: { ...clip, ...patch, id } };
  });
}

/**
 * Make room on several tracks at once: everything overlapping a track's regions (except `exclude`)
 * is overwritten. What is left of linked clips stays linked where it belongs together.
 */
export function clearTracks(
  p: Project,
  regions: ReadonlyMap<ID, Span[]>,
  exclude: ReadonlySet<ID> = new Set(),
): Edit[] {
  const cuts = noCuts();
  const edits: Edit[] = [];
  for (const [trackId, spans] of regions) {
    const merged = mergeSpans(spans);
    if (!merged.length) continue;
    const lo = merged[0][0];
    const hi = merged[merged.length - 1][1];
    for (const c of clipsOnTrack(p, trackId)) {
      if (exclude.has(c.id)) continue;
      if (c.start >= hi) break;
      if (clipEnd(c) <= lo) continue;
      edits.push(...carve(p, c, merged, cuts));
    }
  }
  return relinked(p, edits, cuts);
}

/** Make room on a track: everything overlapping `regions` (except `exclude`) is overwritten. */
export function clearRegions(
  p: Project,
  trackId: ID,
  regions: Span[],
  exclude: ReadonlySet<ID> = new Set(),
): Edit[] {
  return clearTracks(p, new Map([[trackId, regions]]), exclude);
}

// ──────────────────────────────────────────────────────────────── placing ──

export interface Placement {
  id: ID;
  start: number;
  trackId: ID;
}

/** Move existing clips to new positions, overwriting whatever they land on. */
export function placeClips(p: Project, placements: Placement[]): Edit[] {
  const moving = new Set(placements.map((m) => m.id));
  const regions = new Map<ID, Span[]>();
  const valid: Placement[] = [];
  for (const m of placements) {
    const c = p.clips[m.id];
    const t = p.tracks[m.trackId];
    if (!c || !t || t.kind !== trackKindFor(c.type)) continue;
    const start = Math.max(0, Math.round(m.start));
    valid.push({ ...m, start });
    const list = regions.get(m.trackId) ?? [];
    list.push([start, start + c.duration]);
    regions.set(m.trackId, list);
  }
  const edits = clearTracks(p, regions, moving);
  for (const m of valid) {
    const c = p.clips[m.id];
    if (c.start !== m.start || c.trackId !== m.trackId) {
      edits.push({ op: 'updateClip', id: m.id, patch: { start: m.start, trackId: m.trackId } });
    }
  }
  return edits;
}

/** Add brand-new clips, overwriting whatever they land on. */
export function insertClips(p: Project, clips: Clip[]): OpResult {
  const regions = new Map<ID, Span[]>();
  for (const c of clips) {
    const list = regions.get(c.trackId) ?? [];
    list.push([c.start, clipEnd(c)]);
    regions.set(c.trackId, list);
  }
  const edits = clearTracks(p, regions);
  for (const c of clips) edits.push({ op: 'addClip', clip: c });
  return { edits, created: clips.map((c) => c.id) };
}

/** Shift every clip that starts at or after `from` on the given tracks. */
export function rippleShift(
  p: Project,
  trackIds: Iterable<ID>,
  from: number,
  delta: number,
  exclude: ReadonlySet<ID> = new Set(),
): Edit[] {
  if (delta === 0) return [];
  const edits: Edit[] = [];
  for (const trackId of new Set(trackIds)) {
    for (const c of clipsOnTrack(p, trackId)) {
      if (exclude.has(c.id) || c.start < from) continue;
      edits.push({ op: 'updateClip', id: c.id, patch: { start: Math.max(0, c.start + delta) } });
    }
  }
  return edits;
}

/** What the two halves of a clip that was cut in two can differ in without looking different. */
const PLACE = {
  id: '',
  name: '',
  label: null,
  start: 0,
  duration: 0,
  sourceIn: 0,
  keyframes: {},
  transIn: null,
  transOut: null,
};

/** What a title, a still or a layer looks like, without how it comes and goes and when its words are said. */
const lookOf = (c: Clip): string =>
  JSON.stringify({ ...c, ...PLACE, text: c.text && { ...c.text, animIn: null, animOut: null, words: null } });

/**
 * Whether two files of sound are made to run into one another: somebody has put a crossfade between
 * them, and a hole there would leave the one with nothing to go over into.
 */
const runsInto = (p: Project, a: Clip, b: Clip): boolean =>
  b.transIn !== null &&
  [a, b].every((c) => c.type === 'audio' && c.enabled && p.assets[c.assetId ?? '']?.hasVideo === false);

/**
 * Whether `b` goes on where `a` ends, as the second half does of a clip that was cut in two. Of a
 * sound its file says so, however loud either half is, since that is what music is cut for. Two
 * different songs do when there is a crossfade between them; where they only touch, the second is
 * another thing that begins there.
 *
 * Linked clips go with their partners and are never asked about here. Nor is a film that has sound:
 * its picture and its sound may be unlinked, and still lie on two tracks and belong together.
 */
function goesOn(p: Project, a: Clip, b: Clip): boolean {
  if (clipEnd(a) !== b.start || a.type !== b.type) return false;
  if (a.linkId || b.linkId || a.seqId != null || b.seqId != null) return false;
  if (runsInto(p, a, b)) return true;
  if (a.assetId !== b.assetId) return false;
  if (!hasSourceTime(a.type)) return a.text?.content === b.text?.content && lookOf(a) === lookOf(b);
  const file = a.assetId ? p.assets[a.assetId] : undefined;
  if (!file || (file.hasVideo && file.hasAudio) || a.speed !== b.speed || a.reverse !== b.reverse)
    return false;
  const apart = sourceTimeAt(a, a.duration, p) - sourceTimeAt(b, 0, p);
  return Math.abs(apart) < 0.5 / fpsOf(p.settings);
}

/**
 * The clips of a track that go on in one another (see `goesOn`) and together lie across `frame`: a
 * song that was cut into pieces and is heard all through, or songs with crossfades between them. None
 * where a single clip lies there.
 */
function piecesAcross(p: Project, trackId: ID, frame: number): Clip[] {
  const list = clipsOnTrack(p, trackId);
  let first = findIndexAtOrBefore(list, frame - 1);
  if (first < 0 || clipEnd(list[first]) < frame) return [];
  let last = first;
  while (last + 1 < list.length && goesOn(p, list[last], list[last + 1])) last++;
  while (first > 0 && goesOn(p, list[first - 1], list[first])) first--;
  return last > first && clipEnd(list[last]) > frame ? list.slice(first, last + 1) : [];
}

/**
 * The clips of a track that something put in at `frame` leaves where they are, although one of them
 * begins there: those of `piecesAcross`, and at the very start of the timeline a song that begins
 * with the film. That one is the music of all of it, also of a shot that is put before the first, and
 * would otherwise begin only after that. It is heard on past the first shot: a noise or a voice that
 * is not belongs to that shot and moves on with it, and so does the sound of a film.
 */
function playsOnOver(p: Project, trackId: ID, frame: number): Clip[] {
  const pieces = piecesAcross(p, trackId, frame);
  if (pieces.length || frame !== timelineStart(p)) return pieces;
  const list = clipsOnTrack(p, trackId);
  const [song] = list;
  if (song?.start !== frame || song.type !== 'audio' || song.linkId || !song.assetId) return [];
  if (p.assets[song.assetId]?.hasVideo !== false) return [];
  const opening = tracksOf(p)
    .video.map((t) => clipsOnTrack(p, t.id)[0])
    .find((c) => c?.start === frame);
  let last = 0;
  while (last + 1 < list.length && goesOn(p, list[last], list[last + 1])) last++;
  return opening && clipEnd(list[last]) > clipEnd(opening) ? list.slice(0, last + 1) : [];
}

/**
 * What an insert has to do with: the clips it cuts in two, those that move on, and those that lie
 * across the frame and stay as they are.
 */
export interface InsertedInto {
  cut: Clip[];
  behind: Clip[];
  whole: Clip[];
}

/**
 * What an insert at `frame` does to the clips of `trackIds` when something is laid down on the
 * tracks `onto`. Whatever begins there or later moves on. A clip that lies across the frame is cut
 * only where it has to be: on a track that something is laid down on, because it is in the way, and
 * where it is linked to a clip that is cut or moves on, because the two would come apart. Music,
 * a title or an overlay with its own sound that lies across stays whole.
 *
 * So does one that lies there in pieces which go on in one another, also when one of its cuts is at
 * the frame: a cut through every track goes through the music as well, and what is then put in
 * between the shots there is not to tear a hole into it. Two songs with a crossfade between them are
 * such pieces too. And so does the music that begins with the film when something is put before the
 * first shot (see `playsOnOver`).
 */
export function insertedInto(
  p: Project,
  trackIds: Iterable<ID>,
  frame: number,
  onto: Iterable<ID>,
): InsertedInto {
  const lands = new Set(onto);
  const [across, behind, whole]: Clip[][] = [[], [], []];
  for (const trackId of new Set(trackIds)) {
    const stay = lands.has(trackId) ? [] : playsOnOver(p, trackId, frame);
    for (const c of clipsOnTrack(p, trackId))
      if (clipEnd(c) > frame && !stay.includes(c)) (c.start < frame ? across : behind).push(c);
    whole.push(...stay);
  }
  const inTheWay = across.filter((c) => lands.has(c.trackId));
  const links = new Set([...inTheWay, ...behind].flatMap((c) => c.linkId ?? []));
  const isCut = (c: Clip): boolean => lands.has(c.trackId) || (!!c.linkId && links.has(c.linkId));
  return { cut: across.filter(isCut), behind, whole: [...whole, ...across.filter((c) => !isCut(c))] };
}

/**
 * Insert edit: open a gap of `length` frames at `frame` on the given tracks, for something that is
 * laid down on those in `onto`. What lies across the frame is cut in two only where it has to be
 * (see `insertedInto`).
 */
export function openGap(
  p: Project,
  trackIds: Iterable<ID>,
  frame: number,
  length: number,
  onto: Iterable<ID>,
): Edit[] {
  const edits: Edit[] = [];
  const cuts = noCuts();
  const tracks = new Set(trackIds);
  const { cut, behind } = insertedInto(p, tracks, frame, onto);
  const [inTwo, later] = [new Set(cut), new Set(behind)];
  for (const trackId of tracks) {
    for (const c of clipsOnTrack(p, trackId)) {
      if (later.has(c)) {
        edits.push({ op: 'updateClip', id: c.id, patch: { start: c.start + length } });
      } else if (inTwo.has(c)) {
        const two = cutInTwo(p, c, frame, cuts);
        two.right.start = frame + length;
        edits.push(...two.edits);
      }
    }
  }
  return relinked(p, edits, cuts);
}

// ──────────────────────────────────────────────────── creating from media ──

export const DEFAULT_STILL_SECONDS = 5;

/**
 * First unlocked track of `kind` where [start, end) is free, bottom-most video / top-most audio first.
 * Not a hidden one: what is put there would not be seen.
 */
export function findFreeTrack(p: Project, kind: TrackKind, start: number, end: number): Track | null {
  const list = kind === 'video' ? tracksOf(p).video : tracksOf(p).audio;
  for (const t of list) {
    if (t.locked || (kind === 'video' && t.hidden)) continue;
    if (isRegionFree(p, t.id, start, end)) return t;
  }
  return null;
}

/**
 * The track with room over [start, end) for the sound of a shot: the one where the sounds of other
 * shots are, so that the film's own sound stays together and apart from music that lies beside it, else
 * any other (see `findFreeTrack`).
 */
export function freeForFilmSound(p: Project, start: number, end: number): Track | null {
  const pictures = new Set<ID>();
  for (const c of Object.values(p.clips)) if (c.type !== 'audio' && c.linkId) pictures.add(c.linkId);
  const film = tracksOf(p).audio.filter((t) =>
    clipsOnTrack(p, t.id).some((c) => !!c.linkId && pictures.has(c.linkId)),
  );
  const free = film.find((t) => !t.locked && isRegionFree(p, t.id, start, end));
  return free ?? findFreeTrack(p, 'audio', start, end);
}

/** The order of a new track of `kind` that comes after all there are: on top of the picture, below the sound. */
export function nextOrder(p: Project, kind: TrackKind): number {
  const list = kind === 'video' ? tracksOf(p).video : tracksOf(p).audio;
  return list.length ? list[list.length - 1].order + 1 : 0;
}

/**
 * The track a new clip of `kind` over [start, end) goes on: the one asked for, when it is a track
 * of that kind and not locked, else the first with room there, else a new one, which is then
 * `made` and has still to be added.
 */
export function landingTrack(
  p: Project,
  kind: TrackKind,
  explicit: ID | null | undefined,
  start: number,
  end: number,
): { id: ID; made: Track | null } {
  const given = explicit ? p.tracks[explicit] : null;
  if (given && given.kind === kind && !given.locked) return { id: given.id, made: null };
  const free = findFreeTrack(p, kind, start, end);
  if (free) return { id: free.id, made: null };
  const track = trackFor(p, kind, nextOrder(p, kind));
  return { id: track.id, made: track };
}

export interface AddAssetOptions {
  frame: number;
  /** Explicit targets overwrite; omitted targets pick a free track (creating one if needed). */
  videoTrackId?: ID | null;
  audioTrackId?: ID | null;
  /** Source in / out, seconds. A still that is given an out is as long as from the one to the other. */
  sourceIn?: number;
  sourceOut?: number;
  /** Skip the audio (or video) half of a video asset. */
  only?: 'video' | 'audio';
}

export function addAssetToTimeline(p: Project, asset: Asset, opts: AddAssetOptions): OpResult {
  const edits: Edit[] = [];
  const start = Math.max(0, Math.round(opts.frame));
  const s = p.settings;
  const srcIn = Math.max(0, opts.sourceIn ?? 0);
  const srcOut = Math.min(asset.duration || Infinity, opts.sourceOut ?? asset.duration);
  const timed = asset.kind === 'video' || asset.kind === 'audio';
  const seconds = timed || opts.sourceOut ? srcOut - srcIn : DEFAULT_STILL_SECONDS;
  const duration = Math.max(1, secondsToFrame(Math.max(0, seconds), s));
  const end = start + duration;

  const wantVideo =
    (asset.kind === 'video' && asset.hasVideo && opts.only !== 'audio') || asset.kind === 'image';
  const wantAudio =
    (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio)) && opts.only !== 'video';
  const linkId = wantVideo && wantAudio ? newId() : null;
  const clips: Clip[] = [];
  let working = p;

  const resolveTrack = (kind: TrackKind, explicit: ID | null | undefined): ID => {
    const { id, made } = landingTrack(working, kind, explicit, start, end);
    if (made) {
      edits.push({ op: 'addTrack', track: made });
      working = { ...working, tracks: { ...working.tracks, [made.id]: made } };
    }
    return id;
  };

  if (wantVideo) {
    const trackId = resolveTrack('video', opts.videoTrackId);
    clips.push(
      makeClip(asset.kind === 'image' ? 'image' : 'video', trackId, {
        assetId: asset.id,
        name: asset.name,
        start,
        duration,
        sourceIn: timed ? srcIn : 0,
        linkId,
      }),
    );
  }
  if (wantAudio) {
    const film = wantVideo ? freeForFilmSound(p, start, end)?.id : null;
    const trackId = resolveTrack('audio', opts.audioTrackId ?? film);
    clips.push(
      makeClip('audio', trackId, {
        assetId: asset.id,
        name: asset.name,
        start,
        duration,
        sourceIn: srcIn,
        linkId,
      }),
    );
  }
  const ins = insertClips(working, clips);
  return { edits: [...edits, ...ins.edits], created: ins.created };
}

export interface AddGeneratorOptions {
  frame: number;
  trackId?: ID | null;
  duration?: number;
  text?: Partial<TextProps>;
  shape?: Partial<ShapeProps>;
  init?: Partial<Clip>;
}

/** Add a text / shape / solid / adjustment clip. */
export function addGenerator(
  p: Project,
  type: 'text' | 'shape' | 'solid' | 'adjustment',
  opts: AddGeneratorOptions,
): OpResult {
  const edits: Edit[] = [];
  const start = Math.max(0, Math.round(opts.frame));
  const duration = Math.max(
    1,
    Math.round(opts.duration ?? secondsToFrame(DEFAULT_STILL_SECONDS, p.settings)),
  );
  let working = p;
  let trackId = opts.trackId && p.tracks[opts.trackId]?.kind === 'video' ? opts.trackId : null;
  if (!trackId) {
    // Generators want to sit above the picture: use the top video track when it has room there,
    // otherwise open a new track on top.
    const video = tracksOf(p).video;
    const top = video[video.length - 1];
    if (top && !top.locked && !top.hidden && isRegionFree(p, top.id, start, start + duration)) {
      trackId = top.id;
    } else {
      const track = trackFor(p, 'video', nextOrder(p, 'video'));
      edits.push({ op: 'addTrack', track });
      working = { ...p, tracks: { ...p.tracks, [track.id]: track } };
      trackId = track.id;
    }
  }
  const names: Record<string, string> = {
    text: 'Title',
    shape: 'Shape',
    solid: 'Solid colour',
    adjustment: 'Adjustment layer',
  };
  const clip = makeClip(type, trackId, {
    name: names[type],
    start,
    duration,
    fit: type === 'solid' || type === 'adjustment' ? 'stretch' : 'none',
    text: type === 'text' ? { ...DEFAULT_TEXT, ...opts.text } : null,
    shape:
      type === 'shape'
        ? { ...DEFAULT_SHAPE, ...opts.shape }
        : type === 'solid'
          ? { ...DEFAULT_SHAPE, kind: 'rect', w: 1, h: 1, fill: '#1f2937', ...opts.shape }
          : null,
    ...opts.init,
  });
  const ins = insertClips(working, [clip]);
  return { edits: [...edits, ...ins.edits], created: ins.created };
}

// ────────────────────────────────────────────────────────────────── trim ──

export type Edge = 'start' | 'end';

/** How far the source media and the neighbouring clips let one edge of several clips move. */
function handleRange(p: Project, ids: ID[], edge: Edge, ripple: boolean): { min: number; max: number } {
  let min = -Infinity;
  let max = Infinity;
  const set = new Set(ids);
  for (const id of ids) {
    const c = p.clips[id];
    if (!c) continue;
    const h = handles(c, mediaExtent(p, c), p);
    const { prev, next } = neighbors(p, c);
    if (edge === 'start') {
      let ext = h.head;
      if (!ripple) {
        const floor = prev && !set.has(prev.id) ? clipEnd(prev) : 0;
        ext = Math.min(ext, c.start - floor);
      }
      min = Math.max(min, -ext);
      max = Math.min(max, c.duration - 1);
    } else {
      let ext = h.tail;
      if (!ripple && next && !set.has(next.id)) ext = Math.min(ext, next.start - clipEnd(c));
      max = Math.min(max, ext);
      min = Math.max(min, -(c.duration - 1));
    }
  }
  if (min === -Infinity) min = -1e9;
  if (max === Infinity) max = 1e9;
  return { min, max };
}

/**
 * Allowed range for a trim delta (frames) applied to the same edge of several clips at once. With
 * `ripple` it also ends where the ripple would first be refused, so a drag stops there like at any
 * other limit instead of turning into an edit that does nothing.
 */
export function trimRange(p: Project, ids: ID[], edge: Edge, ripple: boolean): { min: number; max: number } {
  const range = handleRange(p, ids, edge, ripple);
  return ripple ? rippleTrimRange(p, ids, edge, range) : range;
}

/** Trim one edge of the given clips by `delta` frames (positive = later). */
export function trimClips(p: Project, ids: ID[], edge: Edge, delta: number, ripple = false): Edit[] {
  if (ripple) return rippleTrim(p, ids, edge, delta).edits;
  const range = handleRange(p, ids, edge, false);
  const d = clamp(Math.round(delta), range.min, range.max);
  if (d === 0) return [];
  const edits: Edit[] = [];
  for (const id of ids) {
    const c = p.clips[id];
    if (!c) continue;
    const patch =
      edge === 'start' ? retime(c, c.start + d, clipEnd(c), p) : retime(c, c.start, clipEnd(c) + d, p);
    edits.push({ op: 'updateClip', id, patch });
  }
  return edits;
}

/** Roll edit: move the cut between two adjacent clips without changing overall length. */
export function rollEdit(p: Project, leftId: ID, rightId: ID, delta: number): Edit[] {
  const a = p.clips[leftId];
  const b = p.clips[rightId];
  if (!a || !b) return [];
  const ha = handles(a, mediaExtent(p, a), p);
  const hb = handles(b, mediaExtent(p, b), p);
  const min = Math.max(-(a.duration - 1), -hb.head);
  const max = Math.min(b.duration - 1, ha.tail);
  const d = clamp(Math.round(delta), min, max);
  if (d === 0) return [];
  return [
    { op: 'updateClip', id: a.id, patch: retime(a, a.start, clipEnd(a) + d, p) },
    { op: 'updateClip', id: b.id, patch: retime(b, b.start + d, clipEnd(b), p) },
  ];
}

/**
 * Keyframes of the clip `from`, at the frames at which the clip `to` shows the same moments of the file
 * the two have in common, whichever way each of them plays.
 */
export function carryKeyframes(p: Project, from: Clip, to: Clip, kfs: readonly Keyframe[]): Keyframe[] {
  if (!hasSourceTime(from.type) || from.freeze || to.freeze) return kfs.map((k) => ({ ...k }));
  const at = (k: Keyframe): number => {
    const u = frameOfMedia(to, sourceTimeAt(from, k.t, p), p);
    return roundHalfUp(to.reverse ? to.duration - 1 - u : u);
  };
  const out: Keyframe[] = [];
  if (from.reverse === to.reverse) out.push(...kfs.map((k) => ({ ...k, t: at(k) })));
  else
    // The other way round, a keyframe says how the value goes on to the one that was before it.
    for (let i = kfs.length - 1; i >= 0; i--) {
      const before = kfs[i - 1];
      out.push({ ...kfs[i], t: at(kfs[i]), e: before ? backwards(before.e) : 'linear' });
      // What was held until the next one is held from the frame after it, going back.
      if (before?.e === 'hold') out.push({ t: at(kfs[i]) + 1, v: before.v, e: 'hold' });
    }
  // One to a frame: the last of those that fall on the same one.
  const one = [...new Map(out.map((k) => [k.t, k])).values()].sort((a, b) => a.t - b.t);
  // The first also holds for all that is before it, as far as the file goes. Where it was held until the next
  // one and has fallen onto the same frame, it goes a frame earlier: that nothing was followed there is written
  // so, and would be forgotten with it.
  const first = out.reduce<Keyframe | null>((a, k) => (a && a.t <= k.t ? a : k), null);
  if (first?.e === 'hold' && first.v !== one[0].v) one.unshift({ ...first, t: first.t - 1 });
  return one;
}

/**
 * The keyframes of `now`, the clip `was` after it began to show other media, or the same at another speed
 * or the other way round, with those of its mask and of the areas hidden in it on the picture they were
 * on. These two are drawn round something in the picture, a face or a number plate, which would come out
 * from under them otherwise. Where a clip lies in the film and what it is graded with go by the timeline
 * and stay.
 */
export function onPicture(p: Project, was: Clip, now: Clip): Clip['keyframes'] {
  const hidden = new Set(was.effects.filter(isHiding).map((e) => e.id));
  const out = { ...now.keyframes };
  for (const [path, kfs] of Object.entries(was.keyframes))
    if (isOfMask(path) || (path.startsWith('fx:') && hidden.has(path.split(':')[1])))
      out[path] = carryKeyframes(p, was, now, kfs);
  return areasKept(p, was, { ...now, keyframes: out });
}

/** By how much an area may be off what it hides before it gets more keyframes, as a share of the picture's width. */
const AREA_OFF = 0.0012;

/** For longer than this (frames) no area is gone through picture by picture: an hour, 60 of them a second. */
const AREA_FRAMES = 216_000;

/** What a difference of one in each value of a hidden area comes to, as a share of the picture's width. */
const areaWeights = (shape: number): Record<string, number> => ({
  x: 1,
  y: shape,
  w: 0.5,
  h: shape / 2,
  turn: Math.PI / 720,
});

/**
 * The keyframes of `now`, which shows the file of the clip `was` at other frames than that did, with each
 * area hidden in it where it was in the very same picture. The keyframes `now` has are at their new times
 * already, and stay while that will do. On a ramp a straight way from one to the next is no longer the way
 * the picture goes, in slow motion a picture stands while the area goes on, and at another frame rate two
 * keyframes fall on one frame: what is hidden would come out for a moment. There the area is set anew,
 * picture by picture, with as many keyframes as that takes. `q` is the project `now` is in, when its frame
 * rate is another.
 */
export function areasKept(p: Project, was: Clip, now: Clip, q: Project = p): Clip['keyframes'] {
  let out = now.keyframes;
  if (!hasSourceTime(was.type) || was.freeze) return out;
  const file = was.assetId ? p.assets[was.assetId] : undefined;
  // How long a picture lasts. Of a file that does not say, one is reckoned for each frame.
  const lasts = 1 / (file?.fps || fpsOf(p.settings));
  const picture = (at: number): number => Math.floor((at + NEARLY) / lasts);
  /** The time in `was`, as a real number, at which that picture was seen that is seen at `at` of the file. */
  const then = (at: number): number => {
    const u = Math.floor(frameOfMedia(was, at, p) + 1e-6);
    const [n, a, b] = [at, mediaAt(was, u, p), mediaAt(was, u + 1, p)].map(picture);
    // Between two frames of the timeline there can have been pictures that were not seen at all.
    const on = a >= n ? u : b <= n ? u + 1 : u + (n - a) / (b - a);
    return was.reverse ? was.duration - 1 - on : on;
  };
  const weights = areaWeights(file && file.width > 0 && file.height > 0 ? file.height / file.width : 9 / 16);
  for (const { id } of was.effects.filter(isHiding)) {
    const keys = Object.keys(weights).filter((key) => was.keyframes[fxPath(id, key)]?.length > 1);
    if (!keys.length) continue;
    const paths = keys.map((key) => fxPath(id, key));
    const at = (t: number): number[] => paths.map((path) => evalKeyframes(was.keyframes[path], t));
    const write = (rows: { t: number; v: number[] }[]): void => {
      out = { ...out };
      paths.forEach((path, k) => (out[path] = rows.map((r) => ({ t: r.t, v: r.v[k], e: 'linear' }))));
    };
    if (now.freeze) {
      write([{ t: 0, v: at(then(now.sourceIn)) }]);
      continue;
    }
    // Also where the area goes on beyond the clip: a transition shows that, and so does a longer clip.
    let [first, last] = [0, now.duration - 1];
    for (const path of paths) {
      const kfs = now.keyframes[path] ?? [];
      if (!kfs.length) continue;
      first = Math.min(first, kfs[0].t);
      last = Math.max(last, kfs[kfs.length - 1].t);
    }
    if (!(last - first < AREA_FRAMES)) continue;
    const weight = keys.map((key) => weights[key]);
    const rows: { t: number; v: number[] }[] = [];
    let kept = true;
    for (let t = first; t <= last; t++) {
      const v = at(then(sourceTimeAt(now, t, q)));
      rows.push({ t, v });
      kept &&= paths.every(
        (path, k) => Math.abs(animated(now, path, t, v[k]) - v[k]) * weight[k] <= 2 * AREA_OFF,
      );
    }
    if (!kept) write(thinned(rows, weight, AREA_OFF));
  }
  return out;
}

/** Slip: change which part of the source a clip shows without moving it. `delta` in frames. */
export function slipClips(p: Project, ids: ID[], delta: number): Edit[] {
  const edits: Edit[] = [];
  // A compound clip is slipped by whole frames of its sequence, and a slip that comes to less than
  // one changes nothing. One that goes frame for frame lands on a frame. At another speed it can
  // begin between two, as a piece of a cut one does, and stays as far between them: pieces that
  // are slipped together still carry on from one another.
  const landed = (c: Clip, sourceIn: number, minIn: number, maxIn: number): number => {
    if (c.seqId == null || !Number.isFinite(sourceIn)) return sourceIn;
    if (frameForFrame(c)) {
      const to = secondsToFrame(sourceIn, p.settings);
      return to === secondsToFrame(c.sourceIn, p.settings) ? c.sourceIn : framesToSeconds(to, p.settings);
    }
    const slipped = (by: number): number => c.sourceIn + framesToSeconds(by, p.settings);
    let by = secondsToFrame(sourceIn - c.sourceIn, p.settings);
    // The nearest whole number of frames can lie past the end that the slip stopped at.
    if (by > 0 && slipped(by) > maxIn + SAME_MEDIA) by--;
    else if (by < 0 && slipped(by) < minIn - SAME_MEDIA) by++;
    return by === 0 ? c.sourceIn : slipped(by);
  };
  const patchTo = (c: Clip, sourceIn: number): Partial<Clip> => {
    if (!Object.keys(c.keyframes).length) return { sourceIn };
    const keyframes = onPicture(p, c, { ...c, sourceIn });
    return deepEqual(keyframes, c.keyframes) ? { sourceIn } : { sourceIn, keyframes };
  };
  const slip = (c: Clip, sourceIn: number, minIn: number, maxIn: number): void => {
    const to = landed(c, sourceIn, minIn, maxIn);
    if (Number.isFinite(to) && to !== c.sourceIn)
      edits.push({ op: 'updateClip', id: c.id, patch: patchTo(c, to) });
  };
  for (const id of ids) {
    const c = p.clips[id];
    if (!c || !hasSourceTime(c.type)) continue;
    // The media the clip can show: a file from 0 to its length, or what a compound clip's sequence
    // covers. With neither, only the start of the axis holds it.
    const extent = mediaExtent(p, c);
    const minIn = extent?.start ?? 0;
    if (c.ramp && !c.freeze) {
      // On a ramp the clip moves along the stream: every frame shows what the frame `delta` on
      // from it showed, and the ramp stays on the media. It stops where the clip would begin
      // before its media or end after it.
      const t = rampTable(c.ramp);
      const length = (c.duration * p.settings.fpsDen) / p.settings.fpsNum;
      const maxIn = extent
        ? Math.max(minIn, streamToMedia(t, mediaToStream(t, extent.end) - length))
        : Infinity;
      const sourceIn = clamp(
        delta === 0 ? c.sourceIn : mediaAt(c, c.reverse ? -delta : delta, p),
        minIn,
        maxIn,
      );
      slip(c, sourceIn, minIn, maxIn);
      continue;
    }
    const per = sourcePerFrame(c, p);
    const used = c.duration * per;
    const maxIn = extent ? Math.max(minIn, extent.end - used) : Infinity;
    const sourceIn = clamp(c.sourceIn + (c.reverse ? -delta : delta) * per, minIn, maxIn);
    slip(c, sourceIn, minIn, maxIn);
  }
  return edits;
}

/**
 * How far `ids` can be slipped together, in the frames `slipClips` counts in: the least that any of
 * them has left over on either side. `slipClips` stops each clip where its own file does, which takes
 * the picture and the sound of one recording out of step as soon as one of the two stops first. A
 * frozen frame and a clip without a file have nothing to slip and set no limit. With only such
 * clips the range is nothing at all.
 */
export function slipRange(p: Project, ids: readonly ID[]): { min: number; max: number } {
  const over = ids.flatMap((id) => {
    const c = p.clips[id];
    if (!c || !hasSourceTime(c.type) || c.freeze) return [];
    // Of a file whose length is not known only the beginning holds the clip.
    return [handles(c, mediaExtent(p, c) ?? { start: 0, end: Infinity }, p)];
  });
  if (!over.length) return { min: 0, max: 0 };
  return {
    // Never a negative zero, which nobody expects to be told apart from none.
    min: Math.max(-1e9, ...over.map(({ head }) => -head)) || 0,
    max: Math.min(1e9, ...over.map(({ tail }) => tail)),
  };
}

/** What gives way to clips that are slid: which of its edges go along with them. */
interface Giving {
  clip: Clip;
  start: boolean;
  end: boolean;
}

/** The clips that touch `ids` and are not among them, each with the edges that go along. */
function givingWay(p: Project, ids: readonly ID[]): Giving[] {
  const own = new Set(ids);
  const out = new Map<ID, Giving>();
  const gives = (clip: Clip, edge: Edge): void => {
    const was = out.get(clip.id) ?? { clip, start: false, end: false };
    out.set(clip.id, { ...was, [edge]: true });
  };
  for (const id of own) {
    const c = p.clips[id];
    if (!c) continue;
    const prev = adjacentPrev(p, c);
    const next = adjacentNext(p, c);
    if (prev && !own.has(prev.id)) gives(prev, 'end');
    if (next && !own.has(next.id)) gives(next, 'start');
  }
  return [...out.values()];
}

/**
 * How far `ids` can be slid between their neighbours, in frames. A neighbour that touches one of them
 * gives and takes: it can become one frame long at the least, and no longer than its file has
 * pictures for. Where nothing touches, a clip can go as far as the gap does, and behind the last clip
 * of a track as far as one likes. The tightest limit holds for all of them, so that picture and sound
 * stay together.
 */
export function slideRange(p: Project, ids: readonly ID[]): { min: number; max: number } {
  const own = new Set(ids);
  let min = -1e9;
  let max = 1e9;
  for (const id of own) {
    const c = p.clips[id];
    if (!c) continue;
    const { prev, next } = neighbors(p, c);
    if (!prev || (!own.has(prev.id) && clipEnd(prev) !== c.start))
      min = Math.max(min, (prev ? clipEnd(prev) : 0) - c.start);
    if (next && !own.has(next.id) && next.start !== clipEnd(c)) max = Math.min(max, next.start - clipEnd(c));
  }
  for (const { clip, start, end } of givingWay(p, ids)) {
    const { head, tail } = handles(clip, mediaExtent(p, clip), p);
    // A clip between two that are slid moves with both and keeps its length.
    if (end) max = Math.min(max, tail);
    if (start) min = Math.max(min, -head);
    if (end && !start) min = Math.max(min, 1 - clip.duration);
    if (start && !end) max = Math.min(max, clip.duration - 1);
  }
  return { min: min || 0, max: max || 0 };
}

/**
 * Slide: move clips between their neighbours, by `delta` frames. What they show stays as it is, and
 * so does everything else on the timeline: the clip in front ends later or sooner, and the one behind
 * begins as much later or sooner.
 */
export function slideClips(p: Project, ids: readonly ID[], delta: number): Edit[] {
  const { min, max } = slideRange(p, ids);
  const d = min > max ? 0 : clamp(Math.round(delta), min, max);
  if (!d) return [];
  const slid = [...new Set(ids)].flatMap((id): Edit[] => {
    const c = p.clips[id];
    return c ? [{ op: 'updateClip', id, patch: { start: c.start + d } }] : [];
  });
  const given = givingWay(p, ids).map(({ clip, start, end }): Edit => {
    const patch = retime(clip, clip.start + (start ? d : 0), clipEnd(clip) + (end ? d : 0), p);
    return { op: 'updateClip', id: clip.id, patch };
  });
  return [...slid, ...given];
}

// ───────────────────────────────────────────────────────── split / delete ──

/**
 * Split clips at `frame`. The halves of linked clips stay linked, each side with its own, and a
 * partner that is not cut keeps the half it lies under (see `linksAfterCuts`).
 */
export function splitClips(p: Project, ids: ID[], frame: number): OpResult {
  const edits: Edit[] = [];
  const created: ID[] = [];
  const cuts = noCuts();
  for (const id of new Set(ids)) {
    const c = p.clips[id];
    if (!c || frame <= c.start || frame >= clipEnd(c)) continue;
    const two = cutInTwo(p, c, frame, cuts);
    edits.push(...two.edits);
    created.push(two.right.id);
  }
  return { edits: relinked(p, edits, cuts), created };
}

/** Every clip under `frame` on unlocked tracks. */
export function clipsUnderFrame(p: Project, frame: number): ID[] {
  const out: ID[] = [];
  for (const c of Object.values(p.clips)) {
    if (p.tracks[c.trackId]?.locked) continue;
    if (c.start < frame && frame < clipEnd(c)) out.push(c.id);
  }
  return out;
}

export function deleteClips(p: Project, ids: ID[], ripple = false): Edit[] {
  if (ripple) return rippleDelete(p, ids).edits;
  return ids.filter((id) => p.clips[id]).map((id) => ({ op: 'removeClip', id }) as Edit);
}

/** Close the empty gap under `frame` on a track by pulling later clips left. */
export function closeGap(p: Project, trackId: ID, frame: number): Edit[] {
  return rippleCloseGap(p, trackId, frame).edits;
}

/** Remove a time range from the given tracks (lift) and optionally close it (extract). */
export function deleteRange(p: Project, trackIds: ID[], start: number, end: number, ripple: boolean): Edit[] {
  if (end <= start) return [];
  const edits = clearTracks(p, new Map(trackIds.map((id) => [id, [[start, end]]])));
  if (!ripple) return edits;
  const cleared = applyEdits(p, edits);
  return [...edits, ...rippleShift(cleared, trackIds, end, start - end)];
}

/** Seconds that a picture or a title is seen for at the least when time goes from under it, where it has them and there is room. */
const LEAST_SEEN = 0.5;

/** What `takeOutTime` does besides cutting. */
export interface TimeTakenOut {
  edits: Edit[];
  /** Clips that lay in the time that went, and had no room beside it. */
  gone: ID[];
  /** Clips that were not cut and are shorter now. */
  shortened: ID[];
}

/**
 * Take many stretches of time (`holes`, in order, none over another) out of the timeline at once,
 * on every track that is not locked and not in `leave`.
 *
 * The clips in `cut` lose what they play in them. No other clip is cut: it begins at the moment it
 * began at. A picture or a title also ends at the moment it ended at, and is shorter by what has gone
 * from under it, though never so short that it would only flash up. A sound that is linked with nothing,
 * music above all, goes on for as long as it is and there is room, and so does what began in a hole and
 * begins at the cut now. Neither goes on beyond the end of the film where it did not before, unless all of
 * it lay in the hole.
 *
 * The order on a track stays, and nothing overlaps: where two clips met, they meet again. Linked clips
 * go by the first of them, so that they stay in sync with one another as well, as long as none of them is
 * on a track that stays.
 */
export function takeOutTime(
  p: Project,
  holes: readonly Span[],
  cut: ReadonlySet<ID>,
  leave: ReadonlySet<ID> = new Set(),
): TimeTakenOut {
  const out: TimeTakenOut = { edits: [], gone: [], shortened: [] };
  if (!holes.length) return out;
  const cuts = noCuts();
  // Sums of what has gone before each hole, so that a film of a thousand pauses is quick.
  const before = [0];
  for (const [from, to] of holes) before.push(before[before.length - 1] + to - from);
  const holeAt = (frame: number): number => {
    let lo = 0;
    let hi = holes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (holes[mid][1] <= frame) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const went = (frame: number): number => {
    const i = holeAt(frame);
    return Math.min(frame, holes[i]?.[0] ?? frame) - before[i];
  };
  const begunIn = (frame: number): boolean => (holes[holeAt(frame)]?.[0] ?? Infinity) <= frame;
  const alone = (c: Clip): boolean => c.type === 'audio' && !c.linkId && !cut.has(c.id);
  const seen = Math.ceil(LEAST_SEEN * fpsOf(p.settings));
  const film = Object.values(p.clips).reduce((end, c) => (alone(c) ? end : Math.max(end, clipEnd(c))), 0);

  for (const track of Object.values(p.tracks)) {
    if (track.locked || leave.has(track.id)) continue;
    const list = clipsOnTrack(p, track.id);
    list.forEach((c, i) => {
      const end = clipEnd(c);
      if (end <= holes[0][0]) return;
      if (cut.has(c.id)) {
        const first = holeAt(c.start);
        const own: Span[] = [];
        for (let h = first; h < holes.length && holes[h][0] < end; h++) own.push(holes[h] as Span);
        const edits = carve(p, c, own, cuts);
        for (const e of edits) {
          if (e.op === 'updateClip') e.patch.start = went(e.patch.start ?? c.start);
          if (e.op === 'addClip') e.clip.start = went(e.clip.start);
        }
        const start = went(c.start);
        if (!edits.length && start !== c.start) edits.push({ op: 'updateClip', id: c.id, patch: { start } });
        out.edits.push(...edits);
        return;
      }
      // Where a hole parts the beginnings of a picture and its sound, the later one keeps its distance.
      const lead = c.linkId ? Math.min(...linkedIds(p, c.id).map((id) => p.clips[id].start)) : c.start;
      const start = c.start + went(lead) - lead;
      const next = i + 1 < list.length ? went(list[i + 1].start) : Infinity;
      let to = went(end);
      // With the film, unless it was on longer, or nothing else would be left of it.
      const most = end > film || to <= start ? Infinity : went(film);
      if (alone(c) || begunIn(lead)) to = Math.max(to, Math.min(start + c.duration, most));
      to = Math.max(to, start + Math.min(c.duration, seen));
      to = Math.min(to, next);
      if (to <= start) {
        out.gone.push(c.id);
        out.edits.push({ op: 'removeClip', id: c.id });
        return;
      }
      const patch: Partial<Clip> =
        to - start === c.duration ? {} : retime(c, c.start, c.start + to - start, p);
      if (patch.duration !== undefined) out.shortened.push(c.id);
      if (start !== c.start || patch.duration !== undefined) patch.start = start;
      if (Object.keys(patch).length) out.edits.push({ op: 'updateClip', id: c.id, patch });
    });
  }
  out.edits = relinked(p, out.edits, cuts);
  return out;
}

// ──────────────────────────────────────────────────────────────── ripple ──
//
// A ripple takes time out of the sequence (or puts it in) and moves what comes after. Every track
// follows, not only the one being edited, so picture, sound and titles further down keep lining up.
// Two things are never allowed to happen: an overlap, and a linked pair drifting apart.
//  - A track that has no room to follow stays exactly as it is. So does a track that could move
//    but would carry one half of a linked pair away from a half that cannot.
//  - When the half that has to move sits on the track being edited, there is no way to keep the
//    pair together and the whole ripple is refused, with a reason.

export interface RippleResult {
  edits: Edit[];
  /** Why the ripple was not carried out, worded for the person editing. `null` when it went through. */
  refused: string | null;
}

/** Frames each clip moves by (negative = earlier). Clips that stay put are absent. */
type Shifts = Map<ID, number>;

/** Works out the shifts of a ripple given which tracks take part, or says why it cannot be done. */
type RipplePlan = (follows: (t: Track) => boolean) => Shifts | string;

const trackName = (p: Project, t: Track): string => t.name || trackLabel(p, t);

/** Two linked clips that `shifts` would move by different amounts, if there are any. */
function partedPair(p: Project, shifts: Shifts): [Clip, Clip] | null {
  const seen = new Map<ID, Clip>();
  for (const c of Object.values(p.clips)) {
    if (!c.linkId) continue;
    const partner = seen.get(c.linkId);
    if (!partner) seen.set(c.linkId, c);
    else if ((shifts.get(partner.id) ?? 0) !== (shifts.get(c.id) ?? 0)) return [partner, c];
  }
  return null;
}

/**
 * Run `plan` until no linked pair is parted. The `edited` tracks always take part; the others
 * follow unless they are locked and not `freed`, and one that would pull half a pair away is made
 * to stand still and the plan is redone. Returns the shifts, the plan's own reason for giving up,
 * or the linked clip that cannot keep up with a partner the edit itself moves.
 */
function follow(
  p: Project,
  edited: ReadonlySet<ID>,
  plan: RipplePlan,
  freed: ReadonlySet<ID>,
): Shifts | string | Clip {
  const still = new Set<ID>();
  for (;;) {
    const shifts = plan((t) => edited.has(t.id) || ((!t.locked || freed.has(t.id)) && !still.has(t.id)));
    if (typeof shifts === 'string') return shifts;
    const pair = partedPair(p, shifts);
    if (!pair) return shifts;
    const followers = pair.filter((c) => shifts.get(c.id) && !edited.has(c.trackId));
    if (!followers.length) {
      const [a, b] = pair;
      return Math.abs(shifts.get(a.id) ?? 0) < Math.abs(shifts.get(b.id) ?? 0) ? a : b;
    }
    for (const c of followers) still.add(c.trackId);
  }
}

/** The shifts of a ripple that keeps every linked pair together, or the reason there is none. */
function settle(p: Project, edited: ReadonlySet<ID>, plan: RipplePlan): Shifts | string {
  // A lock is only to blame when the ripple goes through without it. The clip on the locked track
  // may just as well start before the cut or have no room, and then unlocking changes nothing. So
  // the locks in the way are tried open one by one before any of them is named.
  const freed = new Set<ID>();
  let unlock: Track | undefined;
  for (;;) {
    const outcome = follow(p, edited, plan, freed);
    if (typeof outcome === 'string') return outcome;
    if (outcome instanceof Map) {
      if (!unlock) return outcome;
      return `Unlock ${trackName(p, unlock)} to ripple: a linked clip on it has to move too.`;
    }
    const track = p.tracks[outcome.trackId];
    if (!track) return 'Cannot ripple here: a linked clip would fall out of sync.';
    if (!track.locked || freed.has(track.id)) {
      return `Cannot ripple here: a linked clip on ${trackName(p, track)} would fall out of sync.`;
    }
    freed.add(track.id);
    unlock ??= track;
  }
}

function shiftEdits(p: Project, shifts: Shifts, except?: { has(id: ID): boolean }): Edit[] {
  const edits: Edit[] = [];
  for (const [id, by] of shifts) {
    if (!except?.has(id)) edits.push({ op: 'updateClip', id, patch: { start: p.clips[id].start + by } });
  }
  return edits;
}

/** A stretch of a track that an edit has just emptied. */
interface Vacated {
  trackId: ID;
  start: number;
  end: number;
}

/**
 * The time an edit leaves empty, given what it removed from each track. Stretches that overlap in
 * time make one hole, and it counts only where all of their tracks are now empty: a split edit,
 * where the sound runs on after the picture, closes by what the two have in common and stays in
 * sync.
 */
function holesIn(q: Project, removed: Vacated[]): Span[] {
  const holes: Span[] = [];
  const sorted = removed.slice().sort((a, b) => a.start - b.start);
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i].start;
    let end = sorted[i].end;
    const tracks = new Set<ID>([sorted[i].trackId]);
    for (i++; i < sorted.length && sorted[i].start < end; i++) {
      end = Math.max(end, sorted[i].end);
      tracks.add(sorted[i].trackId);
    }
    const kept: Span[] = [];
    for (const trackId of tracks) {
      const list = clipsOnTrack(q, trackId);
      for (let k = Math.max(0, findIndexAtOrBefore(list, start)); k < list.length; k++) {
        if (list[k].start >= end) break;
        kept.push([list[k].start, clipEnd(list[k])]);
      }
    }
    let cursor = start;
    for (const [s, e] of mergeSpans(kept)) {
      if (s > cursor) holes.push([cursor, s]);
      cursor = Math.max(cursor, e);
    }
    if (cursor < end) holes.push([cursor, end]);
  }
  return holes;
}

/**
 * Close `holes` (ascending, not overlapping) by pulling later clips left on the tracks that take
 * part. A track whose later clips would run into its earlier ones keeps that hole: it is never
 * shifted part of the way.
 */
function closeHoles(q: Project, holes: Span[], follows: (t: Track) => boolean): Shifts {
  const shifts: Shifts = new Map();
  for (const track of Object.values(q.tracks)) {
    const list = clipsOnTrack(q, track.id);
    if (!list.length || !follows(track)) continue;
    // reach[i] is where the clips up to and including the i-th end.
    const reach: number[] = [];
    let far = 0;
    for (const c of list) reach.push((far = Math.max(far, clipEnd(c))));
    // Right to left, so the clips before a hole are still where the snapshot has them. `pulled` is
    // what the first clip after the hole has already travelled for the holes between it and this one.
    const closed: boolean[] = [];
    let first = -1;
    let pulled = 0;
    for (let h = holes.length - 1; h >= 0; h--) {
      const [from, to] = holes[h];
      const next = findIndexAtOrBefore(list, to - 1) + 1;
      if (next >= list.length) continue;
      if (next !== first) {
        first = next;
        pulled = 0;
      }
      const room = list[next].start - pulled - (next > 0 ? reach[next - 1] : 0);
      if (room < to - from) continue;
      closed[h] = true;
      pulled += to - from;
    }
    let total = 0;
    let h = 0;
    for (const c of list) {
      for (; h < holes.length && holes[h][1] <= c.start; h++) {
        if (closed[h]) total += holes[h][1] - holes[h][0];
      }
      if (total) shifts.set(c.id, -total);
    }
  }
  return shifts;
}

/** Delete clips and close the time they occupied. */
export function rippleDelete(p: Project, ids: ID[]): RippleResult {
  const gone: Clip[] = [];
  for (const id of new Set(ids)) if (p.clips[id]) gone.push(p.clips[id]);
  if (!gone.length) return { edits: [], refused: null };
  const removals = gone.map((c): Edit => ({ op: 'removeClip', id: c.id }));
  const q = applyEdits(p, removals);
  const holes = holesIn(
    q,
    gone.map((c) => ({ trackId: c.trackId, start: c.start, end: clipEnd(c) })),
  );
  const edited = new Set(gone.map((c) => c.trackId));
  const shifts = settle(q, edited, (follows) => closeHoles(q, holes, follows));
  if (typeof shifts === 'string') return { edits: [], refused: shifts };
  return { edits: [...removals, ...shiftEdits(q, shifts)], refused: null };
}

/**
 * Close the frames `[from, to)`, in which nothing is seen on any track, by pulling up what comes after
 * them. The gap of one track is not the measure here: a shot on V2 can begin before the one on V1 does,
 * and only what neither of them covers is closed. Everything that is seen from the frame `to` on has to
 * move by exactly that much, or titles and layers would come apart from what they lie on. Every other
 * track follows where it can, as in `rippleCloseGap`, so music that lies across the stretch stays.
 * Nothing is edited where no clip that is shown begins with `to`: then the stretch is no gap of this
 * timeline, but lies in a clip, or is its end.
 */
export function rippleCloseStretch(p: Project, from: number, to: number): RippleResult {
  const none: RippleResult = { edits: [], refused: null };
  if (to <= from) return none;
  const behind = Object.values(p.clips)
    .filter((c) => {
      const track = p.tracks[c.trackId];
      return c.start >= to && c.enabled && track?.kind === 'video' && !track.hidden;
    })
    .sort((a, b) => a.start - b.start);
  if (behind[0]?.start !== to) return none;
  const refuse = (refused: string): RippleResult => ({ edits: [], refused });
  const locked = behind.map((c) => p.tracks[c.trackId]).find((t) => t.locked);
  if (locked) return refuse(`Unlock ${trackName(p, locked)} to close this gap.`);
  const edited = new Set(behind.map((c) => c.trackId));
  const shifts = settle(p, edited, (follows) => closeHoles(p, [[from, to]], follows));
  if (typeof shifts === 'string') return refuse(shifts);
  // A track without room keeps its clips where they are.
  const stays = behind.find((c) => shifts.get(c.id) !== from - to);
  if (!stays) return { edits: shiftEdits(p, shifts), refused: null };
  const { trackId } = stays;
  const inTheWay = clipsOnTrack(p, trackId).find((c) => c.start < to && clipEnd(c) > from);
  const name = (inTheWay?.seqId != null && sequenceOf(p, inTheWay.seqId)?.name) || inTheWay?.name;
  return refuse(`${name ? `“${name}”` : 'A clip'} on ${trackName(p, p.tracks[trackId])} lies in the way.`);
}

/** Close the empty gap under `frame` on a track; the other tracks follow where they can. */
export function rippleCloseGap(p: Project, trackId: ID, frame: number): RippleResult {
  let prevEnd = 0;
  for (const c of clipsOnTrack(p, trackId)) {
    if (c.start > frame) {
      if (c.start <= prevEnd) break;
      const gap: Span[] = [[prevEnd, c.start]];
      const shifts = settle(p, new Set([trackId]), (follows) => closeHoles(p, gap, follows));
      if (typeof shifts === 'string') return { edits: [], refused: shifts };
      return { edits: shiftEdits(p, shifts), refused: null };
    }
    if (clipEnd(c) > frame) break;
    prevEnd = Math.max(prevEnd, clipEnd(c));
  }
  return { edits: [], refused: null };
}

interface TrimPlan {
  patches: Map<ID, Partial<Clip>>;
  shifts: Shifts;
  refused: string | null;
}

/** Work out a ripple trim of `d` frames (already within the clips' own limits) without committing to it. */
function planRippleTrim(p: Project, ids: ID[], edge: Edge, d: number): TrimPlan {
  const patches = new Map<ID, Partial<Clip>>();
  const edited = new Set<ID>();
  let firstStart = Infinity;
  let firstEnd = Infinity;
  for (const id of ids) {
    const c = p.clips[id];
    if (!c || patches.has(id)) continue;
    // A rippled head trim leaves the clip where it is; its content slides under the in point.
    patches.set(
      id,
      edge === 'start'
        ? { ...retime(c, c.start + d, clipEnd(c), p), start: c.start }
        : retime(c, c.start, clipEnd(c) + d, p),
    );
    edited.add(c.trackId);
    firstStart = Math.min(firstStart, c.start);
    firstEnd = Math.min(firstEnd, clipEnd(c));
  }
  const by = edge === 'start' ? -d : d;
  if (!patches.size || by === 0) return { patches, shifts: new Map(), refused: null };
  // On the trimmed clips' own tracks everything after them moves. Elsewhere the ripple starts at
  // the cut itself: for a head trim, where the removed (or added) head meets what is kept.
  const cut = edge === 'end' ? firstEnd : firstStart + Math.max(d, 0);
  const startOf = (c: Clip): number => patches.get(c.id)?.start ?? c.start;
  const endOf = (c: Clip): number => startOf(c) + (patches.get(c.id)?.duration ?? c.duration);

  const result = settle(p, edited, (follows) => {
    const shifts: Shifts = new Map();
    // The content of a head-trimmed clip travels with the ripple, which is what its linked
    // partners have to match.
    if (edge === 'start') for (const id of patches.keys()) shifts.set(id, by);
    for (const track of Object.values(p.tracks)) {
      if (!follows(track)) continue;
      const own = edited.has(track.id);
      const list = clipsOnTrack(p, track.id);
      const from = own ? firstEnd : cut;
      // Music plays on there, also when it was cut at that frame (see `insertedInto`).
      const stay = own || by < 0 ? [] : playsOnOver(p, track.id, cut);
      const moves = (c: Clip): boolean => c.start >= from && !patches.has(c.id) && !stay.includes(c);
      let clear = true;
      if (by < 0) {
        let reach = 0;
        for (const c of list) {
          if (!moves(c)) reach = Math.max(reach, endOf(c));
          else if (c.start + by < reach) clear = false;
        }
      } else {
        // Clips pushed right, and trimmed clips that grow, must stop short of the next one that stays.
        let floor = Infinity;
        for (let i = list.length - 1; i >= 0; i--) {
          const c = list[i];
          if (moves(c)) {
            if (clipEnd(c) + by > floor) clear = false;
            continue;
          }
          if (patches.has(c.id) && endOf(c) > floor) clear = false;
          floor = Math.min(floor, startOf(c));
        }
      }
      if (clear) {
        for (const c of list) if (moves(c)) shifts.set(c.id, by);
      } else if (own) {
        return `Cannot ripple here: there is no room on ${trackName(p, track)}.`;
      }
    }
    return shifts;
  });
  return typeof result === 'string'
    ? { patches, shifts: new Map(), refused: result }
    : { patches, shifts: result, refused: null };
}

/**
 * The delta nearest `limit` that `passes`, searching from `from`, which does. Only valid where a
 * delta beyond one that fails fails too.
 */
function furthest(from: number, limit: number, passes: (d: number) => boolean): number {
  if (limit === from || passes(limit)) return limit;
  const towards = Math.sign(limit - from);
  let lo = 0;
  let hi = Math.abs(limit - from);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (passes(from + towards * mid)) lo = mid;
    else hi = mid;
  }
  return from + towards * lo;
}

/**
 * The deltas, in ascending order and ending with `limit`, at which a ripple trim on its way to
 * `limit` changes which clips on the other tracks it has to carry along.
 */
function rippleStops(p: Project, ids: ID[], edge: Edge, limit: number): number[] {
  const stops = new Set([limit]);
  // Only cutting into a head does that: the cut travels along the other tracks, and a clip there
  // drops out of the ripple once the cut has passed its start.
  if (edge === 'start') {
    const trimmed = new Set<ID>();
    const own = new Set<ID>();
    let firstStart = Infinity;
    let firstEnd = Infinity;
    for (const id of ids) {
      const c = p.clips[id];
      if (!c) continue;
      trimmed.add(id);
      own.add(c.trackId);
      firstStart = Math.min(firstStart, c.start);
      firstEnd = Math.min(firstEnd, clipEnd(c));
    }
    // A refusal always starts from a linked clip the trim itself moves: a trimmed clip, or one after
    // them on their tracks. Its partners have to come along, with them the clips that ripple on
    // their tracks, the partners of those, and so on. A track outside that chain never decides
    // anything, and a locked one stays put whatever the trim, so neither adds stops.
    const needed = new Set<ID>();
    const need = (c: Clip): void => {
      if (c.linkId) for (const id of linkedIds(p, c.id)) needed.add(p.clips[id].trackId);
    };
    for (const trackId of own) {
      for (const c of clipsOnTrack(p, trackId)) if (trimmed.has(c.id) || c.start >= firstEnd) need(c);
    }
    // A set also hands out what is added to it while it is being walked, which follows the chain.
    for (const trackId of needed) {
      const track = p.tracks[trackId];
      if (!track || track.locked || own.has(trackId)) continue;
      const list = clipsOnTrack(p, trackId);
      for (let i = findIndexAtOrBefore(list, firstStart) + 1; i < list.length; i++) {
        need(list[i]);
        const d = list[i].start - firstStart;
        if (d < limit) stops.add(d);
      }
    }
  }
  return Array.from(stops).sort((a, b) => a - b);
}

/**
 * The part of `range` a ripple trim can be dragged through, starting from no trim at all, before
 * the ripple is refused. A longer trim may go through again further on; the range only covers what
 * a drag reaches without crossing a delta that would do nothing.
 */
function rippleTrimRange(
  p: Project,
  ids: ID[],
  edge: Edge,
  range: { min: number; max: number },
): { min: number; max: number } {
  const passes = (d: number): boolean => planRippleTrim(p, ids, edge, d).refused === null;
  // While the same clips ripple, a longer trim is refused wherever a shorter one is. So the search
  // goes from one stop to the next and ends at the first one it cannot reach.
  let max = 0;
  for (const stop of rippleStops(p, ids, edge, range.max)) {
    max = furthest(max, stop, passes);
    if (max !== stop) break;
  }
  return { min: furthest(0, range.min, passes), max };
}

/** Trim one edge of the given clips by `delta` frames and move everything after them by as much. */
export function rippleTrim(p: Project, ids: ID[], edge: Edge, delta: number): RippleResult {
  const range = handleRange(p, ids, edge, true);
  const d = clamp(Math.round(delta), range.min, range.max);
  if (d === 0) return { edits: [], refused: null };
  const plan = planRippleTrim(p, ids, edge, d);
  if (plan.refused) return { edits: [], refused: plan.refused };
  const edits: Edit[] = [];
  for (const [id, patch] of plan.patches) edits.push({ op: 'updateClip', id, patch });
  edits.push(...shiftEdits(p, plan.shifts, plan.patches));
  return { edits, refused: null };
}

/**
 * Cut the clips lying under `frame` back to it, so that they end there (`end`) or begin there
 * (`start`), and close the time that takes out of the sequence. Unlike `rippleTrim` each clip
 * loses what it has on that side of the frame, however much that is, and the hole they leave in
 * common closes once.
 */
export function rippleTrimTo(p: Project, ids: ID[], edge: Edge, frame: number): RippleResult {
  const at = Math.round(frame);
  const trims: Edit[] = [];
  const removed: Vacated[] = [];
  for (const id of new Set(ids)) {
    const c = p.clips[id];
    if (!c || at <= c.start || at >= clipEnd(c)) continue;
    if (edge === 'start') {
      trims.push({ op: 'updateClip', id, patch: retime(c, at, clipEnd(c), p) });
      removed.push({ trackId: c.trackId, start: c.start, end: at });
    } else {
      trims.push({ op: 'updateClip', id, patch: retime(c, c.start, at, p) });
      removed.push({ trackId: c.trackId, start: at, end: clipEnd(c) });
    }
  }
  if (!trims.length) return { edits: [], refused: null };
  const q = applyEdits(p, trims);
  const holes = holesIn(q, removed);
  const edited = new Set(removed.map((r) => r.trackId));
  const shifts = settle(q, edited, (follows) => closeHoles(q, holes, follows));
  if (typeof shifts === 'string') return { edits: [], refused: shifts };
  return { edits: [...trims, ...shiftEdits(q, shifts)], refused: null };
}

// ───────────────────────────────────────────────────────────────── speed ──

/**
 * The stretch of media that each of some clips holds, in seconds, by clip. A length is a whole number of
 * frames, and on a fast clip one frame is many of the media. So what a clip plays is up to half a
 * frame off the stretch its length was worked out from, and each change that goes by what it plays
 * now is off by a little more. Whoever has kept the stretch from before the first change hands it on, and
 * the clip comes back as long as it was.
 */
export type Stretches = Readonly<Record<ID, { in: number; out: number }>>;

/**
 * Set the speed of clips, and with it their length: twice as fast is half as long. No clip's start
 * moves, so a clip that grows stops at the one after it on its track. That holds just as much when
 * the one after it is among `ids`: it stays where it is whatever its own new speed.
 *
 * For a clip on a ramp this means one speed instead, for it and for every clip linked to it, by the
 * rules of `setRamp`: they play the stretches of media they played and stay in step. Clips of a J cut
 * go by those rules too when all of them are among `ids` (see `isJCut`): the sound then begins
 * as much later or sooner as its lead takes at the new speed.
 *
 * Sound whose speed changes keeps its pitch from then on, unless that has been decided for it.
 *
 * A clip that `held` names keeps the stretch given there, any other the one it plays.
 *
 * Nothing is changed when the change would reach the sound of a compound clip and take it off
 * normal speed (see `speedRefusal`).
 */
export function setSpeed(p: Project, ids: ID[], speed: number, reverse?: boolean, held?: Stretches): Edit[] {
  if (speedRefusal(p, ids, { speed, reverse })) return [];
  const sp = clamp(speed, 0.05, 100);
  const named = new Set(ids);
  const off = asGroups(p, named, sp, reverse, held);
  const edits: Edit[] = off.edits;
  const q = applyEdits(p, edits);
  for (const id of named) {
    const c = q.clips[id];
    if (!c || !hasSourceTime(c.type) || c.freeze || off.ids.has(id)) continue;
    const holds = sp === c.speed ? undefined : held?.[id];
    const begins = sourceInFor(c, { ...c, speed: sp }, q) + (holds ? holds.in - c.sourceIn : 0);
    const plays = holds ? (holds.out - holds.in) * fpsOf(q.settings) : c.duration * c.speed;
    const rounded = Math.max(1, holds ? roundHalfUp(plays / sp) : Math.round(plays / sp));
    const natural = lengthShown(c, { ...c, speed: sp, sourceIn: begins, duration: rounded }, q);
    let duration = natural;
    const { next } = neighbors(q, c);
    if (next) duration = Math.min(duration, Math.max(1, next.start - c.start));
    const patch: Partial<Clip> = { speed: sp, duration };
    if (reverse !== undefined) patch.reverse = reverse;
    if (begins !== c.sourceIn) patch.sourceIn = begins;
    // A reversed clip plays its source range from the top down, so what no longer fits before the
    // next clip comes off the bottom of the range and the first frame stays the one it was.
    if (duration < natural && (reverse ?? c.reverse)) {
      const per = (sp * q.settings.fpsDen) / q.settings.fpsNum;
      patch.sourceIn = begins + (natural - duration) * per;
    }
    // Keyframes follow the picture, so they stretch with the speed even when the clip is cut short.
    if (Object.keys(c.keyframes).length) {
      patch.keyframes = scaleKeyframes(c.keyframes, c.speed / sp);
      patch.keyframes = onPicture(p, c, { ...c, ...patch });
    }
    if (c.fadeIn > duration) patch.fadeIn = duration;
    if (c.fadeOut > duration) patch.fadeOut = duration;
    if (keepsPitch(c) && c.keepPitch === null && sp !== c.speed) patch.keepPitch = true;
    edits.push({ op: 'updateClip', id, patch });
  }
  return edits;
}

/**
 * Whether the clips of a link group are in step and do not begin together, as in a J cut. With one speed
 * set on each by itself none would move, and the sound would go on beside the lips.
 */
export function isJCut(p: Project, group: readonly Clip[]): boolean {
  const lead = group.find((c) => c.type !== 'audio') ?? group[0];
  return group.some((c) => c.start !== lead.start && inStep(p, lead, c) !== null);
}

/** Whether a clip is sound that can keep its pitch at another speed: the sound of a compound clip has no other speed. */
const keepsPitch = (c: Clip): boolean => c.type === 'audio' && c.seqId == null;

/** Whether a clip is the sound of a compound clip. */
const isSoundHalf = (c: Clip | undefined): boolean => !!c && c.type === 'audio' && c.seqId != null;

/** Why the sound of a compound clip is not given another speed, a ramp or the other direction. */
export const SOUND_AT_NORMAL_SPEED =
  "A compound clip's sound plays at normal speed only. Unlink or delete its sound clip to change the speed of the picture.";
/**
 * The same of a sound that is linked to nothing. There is no link left to undo: it is in the way
 * only because it is selected with other clips, as the two are right after they were unlinked.
 */
export const LOOSE_SOUND_AT_NORMAL_SPEED =
  "A compound clip's sound plays at normal speed only. Leave its sound clip out of the selection to change the speed of the others.";
/** The same of such a sound on its own, or among others like it: there is no speed to change. */
export const ONLY_SOUND_AT_NORMAL_SPEED = "A compound clip's sound plays at normal speed only.";

/** A change of speed as it is asked for: one speed and perhaps a direction, a direction alone, or ramps. */
export interface SpeedAsk {
  speed?: number;
  reverse?: boolean;
  /** As `RampChange.ramps`. With this the change is one of ramps, and the two above are not looked at. */
  ramps?: RampChange['ramps'];
}

/**
 * Why a change of speed to the clips `ids` is not made, or null when it can be. The sound of a
 * compound clip plays at normal speed, forwards, or not at all, so a change that would give it
 * another speed, a ramp or the other direction is refused as a whole: for the clips named and for
 * those the change reaches through their links, which is every clip linked to one that goes on a
 * ramp or comes off one. A change back to normal speed is always made. The picture of a compound
 * clip takes any speed once its sound is not among the clips reached.
 */
export function speedRefusal(p: Project, ids: Iterable<ID>, ask: SpeedAsk): string | null {
  const named = new Set(ids);
  /** What the person can do about the sound `c`, which depends on how it came to be reached. */
  const because = (c: Clip): string => {
    if (linkedIds(p, c.id).length > 1) return SOUND_AT_NORMAL_SPEED;
    const others = [...named].some((id) => speedable(p.clips[id]) && !isSoundHalf(p.clips[id]));
    return others ? LOOSE_SOUND_AT_NORMAL_SPEED : ONLY_SOUND_AT_NORMAL_SPEED;
  };
  if (ask.ramps) {
    const ramps = ask.ramps;
    const asked = (c: Clip): RampPoint[] | null =>
      ramps[c.id] ? tidyRamp(ramps[c.id] as RampPoint[]) : null;
    for (const members of speedGroups(p, named, () => true)) {
      const lead = rampLead(members, ramps);
      if (!lead) continue;
      for (const c of members) {
        if (!isSoundHalf(c)) continue;
        // A clip in step with the lead goes where the lead goes, whatever is asked for the clip
        // itself; any other gets the ramp that is asked for it, or else the lead's.
        const own = c === lead || (Object.hasOwn(ramps, c.id) && inStep(p, lead, c) === null);
        if (asked(own ? c : lead) !== null) return because(c);
      }
    }
    return null;
  }
  const off = (ask.speed !== undefined && clamp(ask.speed, 0.05, 100) !== 1) || ask.reverse === true;
  if (!off) return null;
  for (const id of named) {
    const c = p.clips[id];
    if (!speedable(c)) continue;
    if (isSoundHalf(c)) return because(c);
    // A clip on a ramp goes to one speed with every clip linked to it.
    if (ask.speed !== undefined && c.ramp && speedGroup(p, c).some(isSoundHalf)) return SOUND_AT_NORMAL_SPEED;
  }
  return null;
}

// ───────────────────────────────────────────────────────────────── ramps ──

const speedable = (c: Clip | undefined): c is Clip => !!c && hasSourceTime(c.type) && !c.freeze;

/** The order `clipsOnTrack` lists the clips of a track in: by where they start, then by id. */
const byStart = (a: Clip, b: Clip): number => a.start - b.start || (a.id < b.id ? -1 : 1);

/**
 * The clips of a clip's link group that have a speed, in an order that does not depend on who asks
 * or in what order.
 */
function speedGroup(p: Project, c: Clip): Clip[] {
  return linkedIds(p, c.id)
    .map((id) => p.clips[id])
    .filter(speedable)
    .sort(byStart);
}

/** The link groups of the clips among `ids` that `has` picks, each once, in order of where they start. */
function speedGroups(p: Project, ids: Iterable<ID>, has: (c: Clip) => boolean): Clip[][] {
  const groups = new Map<string, Clip[]>();
  for (const id of ids) {
    const c = p.clips[id];
    if (!speedable(c) || !has(c)) continue;
    const key = c.linkId ? `link:${c.linkId}` : `clip:${c.id}`;
    if (!groups.has(key)) groups.set(key, speedGroup(p, c));
  }
  return [...groups.values()].sort((a, b) => byStart(a[0], b[0]));
}

/**
 * The tracks as they stand while one operation places clip after clip: what `clipsOnTrack` lists,
 * with every clip that has been placed where it was put. A project made anew for each clip would
 * say the same, and would sort the whole timeline again to say it.
 */
interface Lanes {
  /** The clips before and after `c` on its track, as `neighbors` gives them. */
  around(c: Clip): { prev: Clip | null; next: Clip | null };
  /** `c` now stands as `as`: the same clip at another start or length. */
  place(c: Clip, as: Clip): void;
}

function lanesOf(p: Project): Lanes {
  const lanes = new Map<ID, Clip[]>();
  /** Where each clip of those tracks is in its lane. */
  const seats = new Map<ID, number>();
  const laneOf = (trackId: ID): Clip[] => {
    let lane = lanes.get(trackId);
    if (!lane) {
      lanes.set(trackId, (lane = clipsOnTrack(p, trackId).slice()));
      lane.forEach((c, i) => seats.set(c.id, i));
    }
    return lane;
  };
  return {
    around(c) {
      const lane = laneOf(c.trackId);
      const i = seats.get(c.id);
      if (i === undefined) return { prev: null, next: null };
      return { prev: lane[i - 1] ?? null, next: lane[i + 1] ?? null };
    },
    place(c, as) {
      const lane = laneOf(c.trackId);
      let i = seats.get(c.id);
      if (i === undefined) return;
      const seat = (clip: Clip, at: number): void => {
        lane[at] = clip;
        seats.set(clip.id, at);
      };
      // A clip seldom changes places with another, and then with one near it: each clip it now
      // comes before or after moves over by one.
      for (; i > 0 && byStart(as, lane[i - 1]) < 0; i--) seat(lane[i - 1], i);
      for (; i < lane.length - 1 && byStart(as, lane[i + 1]) > 0; i++) seat(lane[i + 1], i);
      seat(as, i);
    },
  };
}

/** What a clip is put on: a ramp, or, with none, one speed. */
interface Aim {
  ramp: RampPoint[] | null;
  speed: number;
}

/** The clock of an aim: when the media reaches a second, and where it is at a time. Seconds. */
interface Clock {
  stream(m: number): number;
  media(tau: number): number;
}

function clockOf(aim: Aim): Clock {
  if (aim.ramp) {
    const t = rampTable(aim.ramp);
    return { stream: (m) => mediaToStream(t, m), media: (tau) => streamToMedia(t, tau) };
  }
  const { speed } = aim;
  return { stream: (m) => m / speed, media: (tau) => tau * speed };
}

/** Where a retimed clip stands and what it plays. */
type Place = Pick<Clip, 'start' | 'duration' | 'sourceIn'>;

/**
 * Seconds of media that count as one place: far less than a sample, and far more than the last
 * bits that going through a clock and back leaves on a number.
 */
const SAME_MEDIA = 1e-9;

interface Retiming {
  /** Do not stop at the next clip. */
  free: boolean;
  /** The direction the clips are given in the same edit, if any. */
  reverse?: boolean;
  /** Write the speed on every clip, also where it is the one the clip has. */
  speed: boolean;
  /** The stretches the clips hold, where that is known better than by what they play. */
  held?: Stretches;
}

/**
 * Put the clips of one link group on new clocks: `lead` on `aim`, and each other clip either in
 * step with the lead, when it was in step with it before, or by itself on `aimOf` it.
 *
 * Every clip keeps the stretch of media it played (or holds, see `Stretches`), and its length
 * follows from the new clock: that is what a change of speed is. The lead, and a clip by itself,
 * keeps its start and stops at the clip after it.
 *
 * A clip that was in step keeps its stretch too, and is placed where the lead's new
 * stream reaches it, so that the two show the same media on every frame they share: a sound that
 * began a second before its picture still begins on the same word, however long that second now
 * takes. It ends where the lead reaches the word it ended on, and with the lead when the two ended
 * on the same word. Where the clip before it on its track is in the way its head is cut there, and
 * where its in point would lie before the start of its file it begins on the first frame that has
 * media: it is never moved out of step to fit. Only a clip that its neighbours leave no room for
 * where its media now plays gives that up: one frame of it is left, of its own media. Clips that
 * play backwards are aligned at their first frame, which is the top of their stretch, and all of
 * this holds for them the other way up.
 *
 * Each clip finds its neighbours on `lanes`, and is placed there for the clips and the groups that
 * come after it. Returns the edits, or null when a length or a place comes out as no finite number
 * (a document can hold an in point that no clock resolves): then nothing of the group is changed,
 * on `lanes` either.
 */
function retimeGroup(
  p: Project,
  lanes: Lanes,
  members: Clip[],
  lead: Clip,
  aim: Aim,
  aimOf: (c: Clip) => Aim,
  how: Retiming,
): Edit[] | null {
  const { fpsNum, fpsDen } = p.settings;
  const frames = (seconds: number): number => (seconds * fpsNum) / fpsDen;
  const seconds = (count: number): number => (count * fpsDen) / fpsNum;
  const turned = (c: Clip): boolean => how.reverse !== undefined && how.reverse !== c.reverse;

  // Who is in step with the lead is a matter of the project as it was found. A clip that is turned
  // round in the same edit is taken by itself: turning a split edit round parts it at any speed.
  const stepped = (a: Clip, b: Clip): number | null => (turned(a) || turned(b) ? null : inStep(p, a, b));
  // The picture of a compound clip can have to begin a little beside where it does (`sourceInFor`),
  // and everything is worked out from there.
  const begin = (c: Clip, to: Aim): Clip => {
    const sourceIn = sourceInFor(c, { ...c, ...to }, p);
    return sourceIn === c.sourceIn ? c : { ...c, sourceIn };
  };
  const first = lead;
  lead = begin(first, aim);
  members = members.map((c) => (c === first ? lead : begin(c, stepped(first, c) === null ? aimOf(c) : aim)));
  const offsets = new Map<ID, number>();
  for (const c of members) {
    if (c === lead) continue;
    const offset = stepped(lead, c);
    // To the microsecond, as the points of a ramp are kept: the clip is then exactly in step on a
    // ramp that is exactly the lead's, that far along.
    if (offset !== null) offsets.set(c.id, Math.round(offset * 1e6) / 1e6);
  }

  const edits: Edit[] = [];
  const placed: [was: Clip, now: Clip][] = [];
  /** Note the patch of `c`, unless a number of it is not finite. The next clip is placed around it. */
  const put = (c: Clip, patch: Partial<Clip>): boolean => {
    const times = Object.values(patch.keyframes ?? {}).flatMap((list) => list.map((k) => k.t));
    if (![patch.duration, patch.sourceIn ?? 0, patch.start ?? 0, ...times].every(Number.isFinite))
      return false;
    edits.push({ op: 'updateClip', id: c.id, patch });
    const now = { ...c, ...patch };
    lanes.place(c, now);
    placed.push([c, now]);
    return true;
  };
  /** Nothing comes of the group: the clips of it that were placed stand as they stood again. */
  const undone = (): null => {
    for (const [was, now] of placed) lanes.place(now, was);
    return null;
  };

  /** The patch that takes `c` to `place` on the clock of `to`. */
  const patchOf = (c: Clip, to: Aim, clock: Clock, place: Place, follows: boolean): Partial<Clip> => {
    const reverse = how.reverse ?? c.reverse;
    const sameRamp = deepEqual(to.ramp, c.ramp);
    const retimed = !sameRamp || (to.ramp === null && to.speed !== c.speed);
    // An in point that comes out as the one the clip has, give or take the last bits, is that one.
    const sourceIn = Math.abs(place.sourceIn - c.sourceIn) <= SAME_MEDIA ? c.sourceIn : place.sourceIn;
    const patch: Partial<Clip> = { ramp: sameRamp ? c.ramp : to.ramp, duration: place.duration };
    if (how.speed || (to.ramp === null && to.speed !== c.speed)) patch.speed = to.speed;
    if (how.reverse !== undefined) patch.reverse = how.reverse;
    // An edit to a new clock carries all that was worked out by it, changed or not: whoever plans
    // around the edit reads the clip's place off it. The store writes what differs.
    if (retimed || sourceIn !== c.sourceIn) patch.sourceIn = sourceIn;
    if (follows && (retimed || place.start !== c.start)) patch.start = place.start;
    const moved =
      retimed || reverse !== c.reverse || sourceIn !== c.sourceIn || place.duration !== c.duration;
    if (moved && Object.keys(c.keyframes).length) {
      // Keyframes follow the picture: each goes to the frame that now shows the media it stood on.
      const tauIn = clock.stream(sourceIn);
      const keyframes = remapKeyframes(c.keyframes, (t) => {
        const u = frames(clock.stream(sourceTimeAt(c, t, p)) - tauIn);
        return reverse ? place.duration - 1 - u : u;
      });
      if (keyframes !== c.keyframes) patch.keyframes = keyframes;
      if (keyframes !== c.keyframes || reverse !== c.reverse)
        patch.keyframes = onPicture(p, c, { ...c, ...patch });
    }
    if (moved && c.fadeIn > place.duration) patch.fadeIn = place.duration;
    if (moved && c.fadeOut > place.duration) patch.fadeOut = place.duration;
    if (keepsPitch(c) && c.keepPitch === null && retimed) patch.keepPitch = true;
    return patch;
  };

  /**
   * The stretch of media that `c` keeps on the clock of `to`. On the clock it has already it plays what
   * it plays: that is no change. What `begin` has made of its in point is made of the stretch too.
   */
  const stretchOf = (c: Clip, to: Aim): { in: number; out: number } => {
    const holds = how.held?.[c.id];
    if (!holds || (deepEqual(to.ramp, c.ramp) && (to.ramp !== null || to.speed === c.speed)))
      return sourceSpan(c, p);
    const by = c.sourceIn - p.clips[c.id].sourceIn;
    return { in: holds.in + by, out: holds.out + by };
  };

  /** A clip by itself: its stretch on the new clock, from where it starts, as far as the next clip. */
  const alone = (c: Clip, to: Aim): { clock: Clock; place: Place; natural: number } | null => {
    const clock = clockOf(to);
    const { in: a, out: b } = stretchOf(c, to);
    const rounded = Math.max(1, roundHalfUp(frames(clock.stream(b) - clock.stream(a))));
    if (!Number.isFinite(rounded)) return null;
    const natural = lengthShown(c, { ...c, ...to, duration: rounded }, p);
    let duration = natural;
    const { next } = lanes.around(c);
    if (!how.free && next) duration = Math.min(duration, Math.max(1, next.start - c.start));
    // A reversed clip plays its stretch from the top down, so what no longer fits before the next
    // clip comes off the bottom of it and the first frame stays the one it was.
    const sourceIn =
      duration < natural && (how.reverse ?? c.reverse)
        ? clock.media(clock.stream(a) + seconds(natural - duration))
        : a;
    return { clock, natural, place: { start: c.start, duration, sourceIn } };
  };

  const led = alone(lead, aim);
  if (!led || !put(lead, patchOf(lead, aim, led.clock, led.place, false))) return null;
  const leadSpan = stretchOf(lead, aim);

  /**
   * A clip in step with the lead, `offset` seconds of media from it. `leadAt` is the stream time
   * of the lead at the start of a frame of the timeline: for clips that play backwards, the top of
   * that frame, with the stream running down.
   */
  const following = (c: Clip, offset: number): { to: Aim; clock: Clock; place: Place } | null => {
    const to: Aim = { ramp: aim.ramp && shiftRamp(aim.ramp, offset), speed: aim.speed };
    const clock = clockOf(to);
    const { in: a, out: b } = stretchOf(c, to);
    const { prev, next } = lanes.around(c);
    const floor = prev ? clipEnd(prev) : 0;
    const tauLead = led.clock.stream(led.place.sourceIn);
    const down = c.reverse;
    // The words it starts and ends on, in the order it plays them.
    const [first, last] = down ? [b, a] : [a, b];
    const leadAt = (frame: number): number =>
      down
        ? tauLead + seconds(led.place.duration - (frame - lead.start))
        : tauLead + seconds(frame - lead.start);
    /** The frame, as a real number, at which the lead's stream reaches a second of this clip's media. */
    const reaches = (m: number): number => {
      const tau = led.clock.stream(m - offset);
      return lead.start + (down ? frames(leadAt(lead.start) - tau) : frames(tau - tauLead));
    };
    /** The second of this clip's media that is in step with the lead at the start of a frame. */
    const mediaIn = (frame: number): number => led.clock.media(leadAt(frame)) + offset;
    /** An in point that comes out as the beginning of the stretch, give or take the last bits, is that. */
    const inPoint = (m: number): number => (Math.abs(m - a) <= SAME_MEDIA ? a : Math.max(0, m));

    // It starts on the frame where the lead reaches the word it started on.
    const at = reaches(first);
    const want = roundHalfUp(at);
    let start = Math.max(want, floor);
    if (!down && mediaIn(start) < -SAME_MEDIA) {
      // Its file does not go back that far. It begins on the first frame that has media.
      start = Math.max(start, Math.ceil(reaches(0)));
      for (let i = 0; i < 2 && mediaIn(start) < -SAME_MEDIA; i++) start += 1;
    }
    if (!Number.isFinite(start)) return null;
    if (!how.free && next && start >= next.start) {
      // The clip after it stands where its media now plays. One frame of it is left before that
      // clip, on the word it started on: it gives up being in step sooner than play other media.
      const word = down ? Math.max(a, clock.media(clock.stream(b) - seconds(1))) : a;
      const place = { start: Math.max(floor, next.start - 1), duration: 1, sourceIn: Math.max(0, word) };
      return { to, clock, place };
    }
    // It ends on the frame where the lead reaches the word it ended on: when that is the lead's own
    // last word, where the lead ends with nothing in its way.
    const together = Math.abs(last - offset - (down ? leadSpan.in : leadSpan.out)) <= 1e-6;
    const ends = together ? lead.start + led.natural : roundHalfUp(reaches(last));
    if (!Number.isFinite(ends)) return null;
    let natural = ends - start;
    if (natural < 1 && start === want) {
      // A stretch shorter than a frame, with both ends rounded to the same one. It has that frame, in
      // step, or the one before it when that is where it begins or where the lead ends.
      const before = start > floor && (down || mediaIn(start - 1) >= -SAME_MEDIA);
      if ((together || at < start) && before) start -= 1;
      natural = 1;
    }
    const room = !how.free && next ? next.start - start : Infinity;
    if (down) {
      // Nothing of its stretch is left below where the lead now is: one frame, the last it played.
      if (natural < 1) return { to, clock, place: { start, duration: 1, sourceIn: Math.max(0, a) } };
      const top = leadAt(start);
      let duration = Math.min(natural, room);
      const low = (): number => led.clock.media(top - seconds(duration)) + offset;
      // A length that was rounded up must not reach back before the start of the file.
      if (low() < -SAME_MEDIA) {
        duration = Math.max(1, Math.min(duration, Math.floor(frames(top - led.clock.stream(-offset)))));
        for (let i = 0; i < 2 && duration > 1 && low() < -SAME_MEDIA; i++) duration -= 1;
      }
      return { to, clock, place: { start, duration, sourceIn: inPoint(low()) } };
    }
    // Nothing of its stretch is left after where the lead now is: one frame, the last it played.
    if (natural < 1) {
      const word = Math.max(0, a, clock.media(clock.stream(b) - seconds(1)));
      return { to, clock, place: { start, duration: 1, sourceIn: word } };
    }
    const place = { start, duration: Math.min(natural, room), sourceIn: inPoint(mediaIn(start)) };
    return { to, clock, place };
  };

  for (const c of members) {
    if (c === lead) continue;
    const offset = offsets.get(c.id);
    if (offset === undefined) {
      const to = aimOf(c);
      const by = alone(c, to);
      if (!by || !put(c, patchOf(c, to, by.clock, by.place, false))) return undone();
    } else {
      const by = following(c, offset);
      if (!by || !put(c, patchOf(c, by.to, by.clock, by.place, true))) return undone();
    }
  }
  return edits;
}

/**
 * `setSpeed` for the clips among `ids` that are on a ramp: each goes to the one speed `sp` with its
 * whole link group, named or not, and each group is taken once. So does the group of a J cut that is
 * named as a whole and not turned round. Returns the edits and the clips that are done.
 */
function asGroups(
  p: Project,
  ids: ReadonlySet<ID>,
  sp: number,
  reverse: boolean | undefined,
  held: Stretches | undefined,
): { edits: Edit[]; ids: ReadonlySet<ID> } {
  const edits: Edit[] = [];
  const done = new Set<ID>();
  const lanes = lanesOf(p);
  const aim: Aim = { ramp: null, speed: sp };
  const how: Retiming = { free: false, reverse, speed: true, held };
  const turned = (c: Clip): boolean => reverse !== undefined && reverse !== c.reverse;
  for (const members of speedGroups(p, ids, () => true)) {
    const onRamp = members.some((c) => c.ramp !== null && ids.has(c.id));
    if (!onRamp && !(members.every((c) => ids.has(c.id) && !turned(c)) && isJCut(p, members))) continue;
    for (const c of members) done.add(c.id);
    const lead = members.find((c) => c.type !== 'audio') ?? members[0];
    const group = retimeGroup(p, lanes, members, lead, aim, () => aim, how);
    if (group) edits.push(...group);
  }
  return { edits, ids: done };
}

export interface RampChange {
  /** The ramp each clip goes to, by clip. Null: back to its one speed. */
  ramps: Readonly<Record<ID, RampPoint[] | null>>;
  /** The stretches the clips hold, where that is known better than by what they play. */
  held?: Stretches;
}

/**
 * The clip whose ramp a link group takes: the first of its clips that `ramps` names and that is
 * not sound, else the first it names. None when it names none of them.
 */
function rampLead(members: Clip[], ramps: RampChange['ramps']): Clip | undefined {
  const named = members.filter((c) => Object.hasOwn(ramps, c.id));
  return named.find((c) => c.type !== 'audio') ?? named[0];
}

/**
 * Put clips on a speed ramp, or take them off one (`null`: back to the speed they have stored).
 * The same stretch of media plays, faster here and slower there, so the length changes as it does
 * with the speed: no start moves, and a clip that grows stops at the one after it on its track
 * unless `free` (which whoever makes room for it asks for). Keyframes follow the picture.
 *
 * A ramp is set on a whole link group, whichever of its clips `ids` names. The group's ramp is
 * that of the first of its clips that `change` names and that is not sound, else of the first it
 * names; a group it names none of is left alone. Clips that were in step with that clip stay in
 * step with it (see `retimeGroup`), which can move where such a clip starts; with `free` too, its
 * head is cut where the clip before it on its track is in the way. Each other clip of the group
 * gets the ramp `change` names for it, or else the group's, by itself.
 *
 * Every edit carries `ramp` and `duration`; one that changes the ramp carries `sourceIn` and, for a
 * clip placed by another, `start` as well, changed or not. The store writes those that differ from
 * what the clip has, as for any edit. Setting the ramp a clip has changes nothing. Sound whose ramp
 * changes keeps its pitch from then on, unless that has been decided.
 *
 * Nothing is changed when a ramp would reach the sound of a compound clip (see `speedRefusal`).
 */
export function setRamp(p: Project, ids: ID[], change: RampChange, free = false): Edit[] {
  if (speedRefusal(p, ids, { ramps: change.ramps })) return [];
  const edits: Edit[] = [];
  const lanes = lanesOf(p);
  const asked = (c: Clip): RampPoint[] | null => {
    const points = change.ramps[c.id];
    return points ? tidyRamp(points) : null;
  };
  const aimAt = (c: Clip, ramp: RampPoint[] | null): Aim => ({ ramp, speed: c.speed });
  for (const members of speedGroups(p, new Set(ids), () => true)) {
    const lead = rampLead(members, change.ramps);
    if (!lead) continue;
    const ramp = asked(lead);
    const group = retimeGroup(
      p,
      lanes,
      members,
      lead,
      aimAt(lead, ramp),
      (c) => aimAt(c, Object.hasOwn(change.ramps, c.id) ? asked(c) : ramp),
      { free, speed: false, held: change.held },
    );
    if (group) edits.push(...group);
  }
  return edits;
}

// ───────────────────────────────────────────────────────── copy & paste ──

/**
 * Freeze frame: hold the picture under `frame` for `hold` frames. Everything from `frame` onwards
 * ripples right on every unlocked track (so sync is kept; what lies across it on another track
 * stays whole, see `insertedInto`), and a still copy of the clip — same
 * look, no motion, no sound — fills the gap. The clip is a video clip with media, or the picture
 * of a compound clip.
 */
export function freezeFrame(p: Project, clipId: ID, frame: number, hold: number): OpResult {
  const c = p.clips[clipId];
  const length = Math.max(1, Math.round(hold));
  if (!c || c.type !== 'video' || (!c.assetId && c.seqId == null) || frame < c.start || frame >= clipEnd(c))
    return { edits: [], created: [] };
  // A compound clip shows whole frames of its sequence: the still holds the one that was showing.
  const sourceIn =
    c.seqId != null
      ? framesToSeconds(innerFrameAt(c, frame - c.start, p), p.settings)
      : sourceTimeAt(c, frame - c.start, p);
  const unlocked = Object.values(p.tracks)
    .filter((t) => !t.locked)
    .map((t) => t.id);
  const edits = openGap(p, unlocked, frame, length, [c.trackId]);
  const still: Clip = {
    ...c,
    id: newId(),
    start: frame,
    duration: length,
    sourceIn,
    freeze: true,
    reverse: false,
    speed: 1,
    // A still has no speed to vary and no sound to keep the pitch of.
    ramp: null,
    keepPitch: null,
    linkId: null,
    transIn: null,
    transOut: null,
    fadeIn: 0,
    fadeOut: 0,
    // The hold shows the clip exactly as it looked at that instant.
    keyframes: {},
    ...frozenValues(c, frame - c.start),
  };
  still.steady = steadyPiece(p, still);
  edits.push({ op: 'addClip', clip: still });
  return { edits, created: [still.id] };
}

/** Every animated property of `clip` (its own and its effects'), evaluated at `localFrame`. */
function frozenValues(clip: Clip, localFrame: number): Partial<Clip> {
  const out: Record<string, unknown> = {};
  let effects: EffectInstance[] | null = null;
  for (const path in clip.keyframes) {
    const kfs = clip.keyframes[path];
    if (!kfs.length || baseValue(clip, path) === undefined) continue;
    const v = evalKeyframes(kfs, localFrame);
    if (path.startsWith('fx:')) {
      const [, fxId, key] = path.split(':');
      effects ??= clip.effects;
      effects = effects.map((e) => (e.id === fxId ? { ...e, params: { ...e.params, [key]: v } } : e));
    } else if (maskKeyOf(path)) out.mask = maskAt(clip, localFrame);
    else out[path] = v;
  }
  if (effects) out.effects = effects;
  return out as Partial<Clip>;
}

/** Why a compound clip that was copied in another project is not pasted: what it shows is not here. */
export const PASTE_FROM_ELSEWHERE = 'Compound clips cannot be pasted into another project.';

export interface PasteResult extends OpResult {
  /** How many of the clips were left out: compound clips that cannot be where they were pasted. */
  leftOut: number;
  /** Why, in sentences for the person pasting, each once. Empty when nothing was left out. */
  notes: string[];
}

/**
 * Paste clips at `frame`, keeping their spacing. Clips go back onto the track they were copied
 * from, overwriting what is there. When that track is gone, locked or of the wrong kind, everything
 * copied from it moves together to one free track (a new one if need be), so layers that were
 * stacked stay on separate tracks and nothing else is overwritten.
 *
 * A pasted compound clip shows the sequence the copied one shows. It is left out, and `notes` says
 * why, when the project has no such sequence, or when it would come to lie inside itself or too
 * deep (`nestRefusal`) in the timeline it is pasted into.
 */
export function pasteClips(p: Project, clips: Clip[], frame: number): PasteResult {
  const notes: string[] = [];
  const items = clips.filter((src) => {
    if (src.seqId == null) return true;
    const why = sequenceOf(p, src.seqId) ? nestRefusal(p, src.seqId) : PASTE_FROM_ELSEWHERE;
    if (why === null) return true;
    if (!notes.includes(why)) notes.push(why);
    return false;
  });
  const leftOut = clips.length - items.length;
  if (!items.length) return { edits: [], created: [], leftOut, notes };
  const minStart = Math.min(...items.map((c) => c.start));
  const startOf = (src: Clip): number => Math.max(0, frame + (src.start - minStart));

  // Everything copied from one track travels as a lane.
  interface Lane {
    kind: TrackKind;
    /** The track the clips were copied from, when it still exists as a track of their kind. */
    home: Track | null;
    spans: Span[];
  }
  const lanes = new Map<string, Lane>();
  const laneKey = (src: Clip): string => `${trackKindFor(src.type)}:${src.trackId}`;
  for (const src of items) {
    const kind = trackKindFor(src.type);
    let lane = lanes.get(laneKey(src));
    if (!lane) {
      const track = p.tracks[src.trackId];
      lanes.set(laneKey(src), (lane = { kind, home: track?.kind === kind ? track : null, spans: [] }));
    }
    lane.spans.push([startOf(src), startOf(src) + src.duration]);
  }

  /** Lane key → the track its clips land on. */
  const targets = new Map<string, ID>();
  const displaced: [string, Lane][] = [];
  for (const [key, lane] of lanes) {
    if (lane.home && !lane.home.locked) targets.set(key, lane.home.id);
    else displaced.push([key, lane]);
  }
  // Lanes that cannot go home: those from a locked track first, in stacking order, then the ones
  // whose track is unknown, in the order they were copied.
  const rank = (lane: Lane): number => lane.home?.order ?? Infinity;
  displaced.sort(([, x], [, y]) => (rank(x) === rank(y) ? 0 : rank(x) - rank(y)));
  const taken = new Set(targets.values());

  const edits: Edit[] = [];
  let working = p;
  let below = -Infinity;
  for (const [key, lane] of displaced) {
    const video = lane.kind === 'video';
    // Picture stacks upwards: stay above the track the clips came from and the lane placed before.
    const floor = video ? Math.max(below, lane.home?.order ?? -Infinity) : -Infinity;
    let target = (video ? tracksOf(working).video : tracksOf(working).audio).find(
      (t) =>
        !t.locked &&
        !taken.has(t.id) &&
        t.order > floor &&
        lane.spans.every(([s, e]) => isRegionFree(working, t.id, s, e)),
    );
    if (!target) {
      target = trackFor(working, lane.kind, nextOrder(working, lane.kind));
      edits.push({ op: 'addTrack', track: target });
      working = { ...working, tracks: { ...working.tracks, [target.id]: target } };
    }
    targets.set(key, target.id);
    taken.add(target.id);
    if (video) below = target.order;
  }

  const linkMap = new Map<ID, ID>();
  const pasted: Clip[] = [];
  for (const src of items) {
    let linkId: ID | null = null;
    if (src.linkId) {
      linkId = linkMap.get(src.linkId) ?? newId();
      linkMap.set(src.linkId, linkId);
    }
    const trackId = targets.get(laneKey(src)) ?? src.trackId;
    pasted.push({ ...src, id: newId(), trackId, start: startOf(src), linkId });
  }
  // A link group of one is not a link.
  const counts = new Map<ID, number>();
  for (const c of pasted) if (c.linkId) counts.set(c.linkId, (counts.get(c.linkId) ?? 0) + 1);
  for (const c of pasted) if (c.linkId && counts.get(c.linkId) === 1) c.linkId = null;
  const ins = insertClips(working, pasted);
  return { edits: [...edits, ...ins.edits], created: ins.created, leftOut, notes };
}

// ──────────────────────────────────────────────────────────────── tracks ──

export function addTrack(p: Project, kind: TrackKind): { edits: Edit[]; trackId: ID } {
  const track = trackFor(p, kind, nextOrder(p, kind));
  return { edits: [{ op: 'addTrack', track }], trackId: track.id };
}

export function removeTrack(p: Project, id: ID): Edit[] {
  if (!p.tracks[id]) return [];
  const edits: Edit[] = clipsOnTrack(p, id).map((c) => ({ op: 'removeClip', id: c.id }) as Edit);
  edits.push({ op: 'removeTrack', id });
  return edits;
}

/** Swap a track with its neighbour. `dir` = +1 moves it up in the stacking order. */
export function moveTrack(p: Project, id: ID, dir: 1 | -1): Edit[] {
  const t = p.tracks[id];
  if (!t) return [];
  const list = t.kind === 'video' ? tracksOf(p).video : tracksOf(p).audio;
  const i = list.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return [];
  const other = list[j];
  // Orders can collide after concurrent edits; renumber the pair explicitly.
  const a = t.order === other.order ? t.order + dir : other.order;
  return [
    { op: 'updateTrack', id: t.id, patch: { order: a } },
    { op: 'updateTrack', id: other.id, patch: { order: t.order } },
  ];
}

// ─────────────────────────────────────────────────────────────── linking ──

export function linkClips(p: Project, ids: ID[]): Edit[] {
  const valid = ids.filter((id) => p.clips[id]);
  if (valid.length < 2) return [];
  const linkId = newId();
  return valid.map((id) => ({ op: 'updateClip', id, patch: { linkId } }) as Edit);
}

export function unlinkClips(p: Project, ids: ID[]): Edit[] {
  return ids
    .filter((id) => p.clips[id]?.linkId)
    .map((id) => ({ op: 'updateClip', id, patch: { linkId: null } }) as Edit);
}

// ─────────────────────────────────────────────────────────── transitions ──

/** The clip immediately before `clip` on its track if it butts up against it. */
export function adjacentPrev(p: Project, clip: Clip): Clip | null {
  const { prev } = neighbors(p, clip);
  return prev && clipEnd(prev) === clip.start ? prev : null;
}

export function adjacentNext(p: Project, clip: Clip): Clip | null {
  const { next } = neighbors(p, clip);
  return next && next.start === clipEnd(clip) ? next : null;
}

export function maxTransitionDuration(p: Project, clip: Clip, side: 'in' | 'out'): number {
  if (side === 'in') {
    const prev = adjacentPrev(p, clip);
    return prev ? Math.max(1, Math.min(clip.duration, prev.duration)) : clip.duration;
  }
  return clip.duration;
}

/**
 * The stretch of its file that a clip has a picture of. Of a file that was cut off it is shorter than
 * what the clip can be trimmed to, which is as long as the file would be whole (`mediaExtent`): from
 * there on it holds the last frame there is.
 */
function pictured(p: Project, c: Clip): MediaExtent | undefined {
  const extent = mediaExtent(p, c);
  const ends = c.assetId ? p.assets[c.assetId]?.videoEnds : undefined;
  return extent && ends !== undefined ? { ...extent, end: Math.min(extent.end, ends) } : extent;
}

/**
 * How many frames of the transition on the cut into `clip` stand still because a file has no more to
 * show. Both clips run on past the cut for the length of the transition: the one after it begins
 * `head` frames too late for that and holds its first frame until then, and the one before it ends
 * `tail` frames too soon and holds its last. Null when both have enough, and when there is no such
 * transition; one at the open end of a clip needs nothing beyond it. A crossfade of two sounds holds
 * no frame: it takes what the files have (`crossfadeAt`).
 */
export function transitionRepeats(p: Project, clip: Clip): { head: number; tail: number } | null {
  const prev = clip.type !== 'audio' && clip.transIn && adjacentPrev(p, clip);
  const window = prev && prev.enabled && clip.enabled ? cutTransitionWindow(prev, clip) : null;
  if (!prev || !window) return null;
  const { duration, before } = window;
  const head = Math.max(0, before - handles(clip, pictured(p, clip), p).head);
  const tail = Math.max(0, duration - before - handles(prev, pictured(p, prev), p).tail);
  return head || tail ? { head, tail } : null;
}

export function setTransition(p: Project, clipId: ID, side: 'in' | 'out', t: Transition | null): Edit[] {
  const c = p.clips[clipId];
  if (!c) return [];
  const value = t
    ? { ...t, duration: clamp(Math.round(t.duration), 1, maxTransitionDuration(p, c, side)) }
    : null;
  return [{ op: 'updateClip', id: clipId, patch: side === 'in' ? { transIn: value } : { transOut: value } }];
}

// ───────────────────────────────────────────────── properties & keyframes ──

/** Read the stored (un-animated) value of a property path. */
export function baseValue(clip: Clip, path: string): number | undefined {
  if (path.startsWith('fx:')) {
    const [, fxId, key] = path.split(':');
    const v = clip.effects.find((e) => e.id === fxId)?.params[key];
    return typeof v === 'number' ? v : undefined;
  }
  const mask = maskKeyOf(path);
  if (mask) return clip.mask?.[mask];
  const v = (clip as unknown as Record<string, unknown>)[path];
  return typeof v === 'number' ? v : undefined;
}

function writeBase(clip: Clip, path: string, value: number): Partial<Clip> {
  if (path.startsWith('fx:')) {
    const [, fxId, key] = path.split(':');
    return {
      effects: clip.effects.map((e) => (e.id === fxId ? { ...e, params: { ...e.params, [key]: value } } : e)),
    };
  }
  const mask = maskKeyOf(path);
  if (mask) return clip.mask ? { mask: { ...clip.mask, [mask]: value } } : {};
  return { [path]: value } as Partial<Clip>;
}

/**
 * Write a numeric property. If the property is animated a keyframe is set at `localFrame`,
 * otherwise the base value changes.
 */
export function writeProp(clip: Clip, path: string, value: number, localFrame: number): Partial<Clip> {
  const kfs = clip.keyframes[path];
  if (kfs && kfs.length) {
    const t = clamp(Math.round(localFrame), 0, Math.max(0, clip.duration - 1));
    const existing = kfs.find((k) => k.t === t);
    return {
      keyframes: {
        ...clip.keyframes,
        [path]: upsertKeyframe(kfs, { t, v: value, e: existing?.e ?? 'easeInOut' }),
      },
    };
  }
  return writeBase(clip, path, value);
}

/** Add a keyframe at `localFrame` capturing the current value, or remove the one already there. */
export function toggleKeyframe(clip: Clip, path: string, localFrame: number, current: number): Partial<Clip> {
  const t = clamp(Math.round(localFrame), 0, Math.max(0, clip.duration - 1));
  const kfs = clip.keyframes[path] ?? [];
  const keyframes = { ...clip.keyframes };
  if (kfs.some((k) => k.t === t)) {
    const rest = kfs.filter((k) => k.t !== t);
    if (rest.length) keyframes[path] = rest;
    else delete keyframes[path];
    // When the last keyframe goes, keep what the user was looking at.
    return rest.length ? { keyframes } : { keyframes, ...writeBase(clip, path, current) };
  }
  keyframes[path] = upsertKeyframe(kfs, { t, v: current, e: 'easeInOut' });
  return { keyframes };
}

export function clearKeyframes(clip: Clip, path: string, current: number): Partial<Clip> {
  const keyframes = { ...clip.keyframes };
  delete keyframes[path];
  return { keyframes, ...writeBase(clip, path, current) };
}

/**
 * Choose how the value travels from the keyframe at clip-local frame `t` to the next one: `linear`,
 * `hold` (no change until the next keyframe), `ease`, `easeIn`, `easeOut`, `easeInOut`, or a custom
 * bezier `[x1, y1, x2, y2]` as in CSS. Returns an empty patch when there is nothing to change.
 */
export function setKeyframeEasing(clip: Clip, path: string, t: number, e: Easing): Partial<Clip> {
  const kfs = clip.keyframes[path];
  const easing = conformEasing(e);
  if (!kfs || !kfs.some((k) => k.t === t && !deepEqual(k.e, easing))) return {};
  return {
    keyframes: {
      ...clip.keyframes,
      [path]: kfs.map((k): Keyframe => (k.t === t ? { ...k, e: easing } : k)),
    },
  };
}

export function setEffectParam(clip: Clip, effectId: ID, key: string, value: ParamValue): Partial<Clip> {
  return {
    effects: clip.effects.map((e): EffectInstance =>
      e.id === effectId ? { ...e, params: { ...e.params, [key]: value } } : e,
    ),
  };
}

/** Removing an effect also drops its keyframes. */
export function removeEffect(clip: Clip, effectId: ID): Partial<Clip> {
  const keyframes: Record<string, Keyframe[]> = {};
  for (const [k, v] of Object.entries(clip.keyframes)) if (!k.startsWith(`fx:${effectId}:`)) keyframes[k] = v;
  return { effects: clip.effects.filter((e) => e.id !== effectId), keyframes };
}

// ───────────────────────────────────────────────────────────── conforming ──

type Frames = { start: number; end: number };

/**
 * Re-time the whole project for a new frame rate, preserving real-time positions: every clip of
 * every sequence, whichever of them `p` shows, and the markers of the main timeline. Clips that
 * are in the document without a track (`ProjectStore.hiddenClips`) are not in the snapshot; the
 * store re-times those itself when it commits the new rate.
 *
 * A compound clip that showed nothing but its contents still does afterwards. Its two ends and the
 * ends of the clips inside are rounded each on their own, so its length and the length of what it
 * shows can come to differ by a frame or two. One frame past the end is let be: that frame shows
 * the last one (`innerFrameAt`). Beyond that the clip begins a frame earlier in its sequence where
 * there is one, and failing that ends a frame earlier on its timeline.
 */
export function changeFrameRate(p: Project, fpsNum: number, fpsDen: number): Edit[] {
  const to: Fps = { fpsNum, fpsDen };
  const edits: Edit[] = [{ op: 'settings', patch: { fpsNum, fpsDen } }];
  const k = fpsOf(to) / fpsOf(p.settings);
  if (sameRate(k)) return edits;
  const q = { ...p, settings: { ...p.settings, ...to } };
  const all = everySequence(p);
  /** The frames a sequence covers, now and at the new rate. */
  const spans = new Map<ID, { from: Frames; to: Frames }>();
  // A sequence that shows no other first, then those that show only such ones, and so on: what a
  // compound clip shows is settled before the clip is.
  const order = Object.values(all).sort((a, b) => below(p, a.id) - below(p, b.id));
  for (const s of order) {
    const from: Frames = { start: Infinity, end: -Infinity };
    const at: Frames = { start: Infinity, end: -Infinity };
    for (const c of Object.values(s.clips)) {
      const patch = clipAtFps(c, p.settings, to);
      if (c.effects.some(isHiding)) patch.keyframes = areasKept(p, c, { ...c, ...patch }, q);
      const start = patch.start ?? c.start;
      let duration = patch.duration ?? c.duration;
      const shown = c.seqId != null ? spans.get(c.seqId) : undefined;
      // Only a clip that showed none of what lies outside its sequence is held to it.
      if (shown && keepsTo(c, p.settings, shown.from)) {
        const there = { ...c, ...patch };
        const held = heldTo(there, to, shown.to);
        duration = held.duration;
        patch.duration = duration;
        if (beginsAt(c, to) === held.begins) delete patch.sourceIn;
        else if (beginsAt(there, to) !== held.begins) patch.sourceIn = framesToSeconds(held.begins, to);
      }
      edits.push({ op: 'updateClip', id: c.id, patch });
      from.start = Math.min(from.start, c.start);
      from.end = Math.max(from.end, c.start + c.duration);
      at.start = Math.min(at.start, start);
      at.end = Math.max(at.end, start + duration);
    }
    if (from.start < from.end) spans.set(s.id, { from, to: at });
  }
  for (const m of Object.values(rootOf(p).markers))
    edits.push({ op: 'setMarker', marker: { ...m, frame: Math.round(m.frame * k) } });
  return edits;
}

/** Default chip colour for a clip: its label colour, else that of a compound clip or of its type. */
export const clipColor = (c: Clip): string =>
  c.label ?? (c.seqId != null ? COMPOUND_COLOR : CLIP_TYPE_COLORS[c.type]);
