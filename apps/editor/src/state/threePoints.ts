/**
 * Three-point editing: what the marks of a file and those of the timeline make of each other, which
 * track is meant, and what is said about it. Two marks in the one and one in the other are enough to
 * say where a piece goes and how long it is. Pure functions of the project, for the source monitor.
 */
import {
  addTrack,
  applyEdits,
  clipEnd,
  clipsOnTrack,
  DEFAULT_STILL_SECONDS,
  framesToSeconds,
  isRegionFree,
  linkedIds,
  secondsToFrame,
  sequenceEnd,
  splitClips,
  timelineStart,
  trackLabel,
  tracksOf,
  type Asset,
  type Edit,
  type Fps,
  type ID,
  type MarkedRange,
  type Project,
} from '@tandem/core';
import { pictureEnd } from '../features/library/pool';
import { landNew, type Landing, type Load } from '../features/timeline/landing';
import { spell, wasOrWere } from '../features/timeline/trimLabel';
import { isFilm } from './looks';
import { cutSoundNotice, replacedNotice } from './makeWay';
import type { SourceMarks } from './ui';

/** What is marked of a file, in seconds. An end that says nothing is null. */
export interface FilePoints {
  in: number | null;
  out: number | null;
  length: number;
  /** A picture that stands still: it has no stretch of its own and is as long as it is wanted. */
  still: boolean;
}

/**
 * Where a piece goes and which piece it is. `said` is what somebody may not have expected of it: it
 * is too `short` for the marked range, it was `cut` off at its end to fit there, or it would have
 * begun before the timeline does and begins `late`.
 */
export interface Placing {
  frame: number;
  sourceIn: number;
  sourceOut: number;
  said: 'short' | 'cut' | 'late' | null;
  /** How many frames that is about. */
  rest: number;
  /** The marks of the timeline had a say in it. */
  marked: boolean;
}

/** How a piece is put on the timeline: what is there moves along, is replaced, or is left alone. */
export type PlacingHow = 'insert' | 'over' | 'free';

/** The marks of a file as far as they mark something: they can be older than the file is long. */
export function pointsOf(asset: Asset, marks: SourceMarks | undefined): FilePoints {
  const length = asset.duration;
  const still = asset.kind === 'image';
  if (still) return { in: null, out: null, length, still };
  const from = marks?.in ?? null;
  const start = from !== null && from < length ? Math.max(0, from) : null;
  const to = marks?.out ?? null;
  const end = to !== null && Math.min(to, length) > (start ?? 0) ? Math.min(to, length) : null;
  return { in: start, out: end, length, still };
}

/**
 * Which piece of a file goes where. The marks of the timeline come first, and in and out together say
 * how long the piece is; an out point alone says where it ends. Whatever is not marked follows from
 * the rest. The speed of a shot is never changed to make it fit. `from` is where the timeline begins.
 *
 * With `insert` an out point alone says nothing: making room needs a place, not an end.
 */
export function threePoints(
  src: FilePoints,
  line: MarkedRange | null,
  playhead: number,
  from: number,
  fps: Fps,
  insert: boolean,
): Placing {
  const seconds = (frames: number): number => framesToSeconds(frames, fps);
  const a = src.still ? 0 : (src.in ?? 0);
  const b = src.still ? DEFAULT_STILL_SECONDS : (src.out ?? src.length);
  const span = Math.max(1, secondsToFrame(b - a, fps));
  const lineIn = line?.in ?? null;
  const lineOut = insert && lineIn === null ? null : (line?.out ?? null);
  // Counted back from its end, a piece can come out a fraction of a frame longer than what is
  // marked, and would begin with a picture before the in point.
  const upTo = (frames: number) => ({ sourceIn: Math.max(a, b - seconds(frames)), sourceOut: b });

  if (lineIn !== null && lineOut !== null) {
    const want = lineOut - lineIn;
    if (src.still)
      return { frame: lineIn, sourceIn: 0, sourceOut: seconds(want), said: null, rest: 0, marked: true };
    const n = Math.min(want, span);
    const both = src.in !== null && src.out !== null;
    const said = n < want ? 'short' : both && span > want ? 'cut' : null;
    const about = { said, rest: said ? Math.abs(want - span) : 0, marked: true } as const;
    return src.in === null && src.out !== null
      ? { frame: lineOut - n, ...upTo(n), ...about }
      : { frame: lineIn, sourceIn: a, sourceOut: a + seconds(n), ...about };
  }
  if (lineOut !== null && lineOut > from) {
    const n = Math.min(span, lineOut - from);
    const piece = src.still ? { sourceIn: 0, sourceOut: seconds(n) } : upTo(n);
    return { frame: lineOut - n, ...piece, said: n < span ? 'late' : null, rest: span - n, marked: true };
  }
  const marked = lineIn !== null;
  return { frame: lineIn ?? playhead, sourceIn: a, sourceOut: b, said: null, rest: 0, marked };
}

/** The picture tracks somebody can see and may write on, from the lowest one up. */
const openTracks = (p: Project) => tracksOf(p).video.filter((t) => !t.locked && !t.hidden);

/**
 * The picture track an insert or an overwrite goes to: that of the selected shot, the topmost of
 * several. Without one it is the track with a shot that fills the marked range exactly, which is the
 * one it was marked around, and else the lowest. A title says nothing: the film is what is meant,
 * and not what lies over it. Nor does a track that is hidden, where nobody would see what became
 * of it. None when no track is left.
 */
export function pictureTarget(
  p: Project,
  selection: readonly ID[],
  range: MarkedRange | null = null,
): ID | undefined {
  const open = openTracks(p);
  const chosen = new Set(
    selection.flatMap((id) => (p.clips[id] && isFilm(p.clips[id]) ? [p.clips[id].trackId] : [])),
  );
  const fills = (trackId: ID): boolean =>
    clipsOnTrack(p, trackId).some((c) => isFilm(c) && c.start === range?.in && clipEnd(c) === range.out);
  const track = open.findLast((t) => chosen.has(t.id)) ?? open.findLast((t) => fills(t.id)) ?? open[0];
  return track?.id;
}

/**
 * The track sound without a picture is overwritten on: that of the selected sound, and none without
 * one. It goes on a free track then and replaces nothing, because nobody sees which voice or which
 * music would go. A sound that is only selected along with its picture does not count either.
 */
export function soundTarget(p: Project, selection: readonly ID[]): ID | undefined {
  const chosen = new Set(selection);
  const alone = selection
    .map((id) => p.clips[id])
    .filter((c) => c?.type === 'audio' && !p.tracks[c.trackId]?.locked)
    .filter((c) => !linkedIds(p, c.id).some((id) => chosen.has(id) && p.clips[id].type !== 'audio'));
  const tracks = new Set(alone.map((c) => c.trackId));
  return tracksOf(p).audio.find((t) => tracks.has(t.id))?.id;
}

/**
 * The lowest track on which a picture replaces nothing and is seen: above every shot that lies over
 * these frames. Null when there has to be a new one, on top.
 */
export function freeOnTop(p: Project, start: number, end: number): ID | null {
  const { video } = tracksOf(p);
  const film = video.findLastIndex(
    (t) =>
      !t.hidden &&
      clipsOnTrack(p, t.id).some((c) => isFilm(c) && c.enabled && c.start < end && clipEnd(c) > start),
  );
  const above = video.slice(film + 1);
  return above.find((t) => !t.locked && !t.hidden && isRegionFree(p, t.id, start, end))?.id ?? null;
}

/**
 * A picture without sound that is laid into the middle of a shot leaves the sound of that shot as it
 * is, and the sound would then belong to two pictures: moved or deleted, either one would take all
 * of it along. So the sound is cut where the second picture begins, which nobody hears, and each
 * picture has the sound it starts. Returns the edits for that, to be made before the overwriting.
 */
function soundsShared(p: Project, trackId: ID, start: number, end: number): Edit[] {
  const shot = clipsOnTrack(p, trackId).find((c) => c.start < start && clipEnd(c) > end);
  if (!shot) return [];
  const sounds = linkedIds(p, shot.id)
    .map((id) => p.clips[id])
    .filter((c) => c.type === 'audio' && c.start < end && clipEnd(c) > end && !p.tracks[c.trackId]?.locked);
  if (!sounds.length) return [];
  return splitClips(p, [shot.id, ...sounds.map((c) => c.id)], end).edits;
}

export interface FromSource {
  /** What `load` is of the file for a piece of it. */
  load: (sourceIn: number, sourceOut: number) => Load;
  points: Placing;
  how: PlacingHow;
  selection: readonly ID[];
  range: MarkedRange | null;
  /** Linked selection is on. */
  linked: boolean;
}

/** Put a piece of a file on the timeline. It is one list of edits, to be made as one step. */
export function placeFromSource(p: Project, o: FromSource): Landing {
  const { points, how, selection, range } = o;
  const load = o.load(points.sourceIn, points.sourceOut);
  const [start, end] = [points.frame, points.frame + load.length];
  const target =
    how === 'free'
      ? undefined
      : load.picture
        ? pictureTarget(p, selection, range)
        : how === 'over'
          ? soundTarget(p, selection)
          : undefined;
  let before: Edit[] = [];
  let videoTrackId = load.picture ? target : undefined;
  if (load.picture && !videoTrackId) {
    const top = freeOnTop(p, start, end);
    if (top) videoTrackId = top;
    else {
      const made = addTrack(p, 'video');
      before = made.edits;
      videoTrackId = made.trackId;
    }
  }
  // The voice that was recorded with a picture is not what is replaced by a picture without sound:
  // one sees which picture goes, and would have to listen to find out that something else did.
  const linked = o.linked && load.sound;
  if (how === 'over' && videoTrackId && !linked)
    before = [...before, ...soundsShared(p, videoTrackId, start, end)];
  const landing = landNew(applyEdits(p, before), load, {
    frame: points.frame,
    ripple: false,
    other: false,
    between: how === 'insert',
    linked,
    videoTrackId,
    audioTrackId: load.picture ? undefined : target,
  });
  return landing.edits.length ? { ...landing, edits: [...before, ...landing.edits] } : landing;
}

/** What there is to say of a piece that was put there, in one notice. Null when it went as anyone would expect. */
export function placedNotice(p: Project, landing: Landing, points: Placing, src: FilePoints): string | null {
  const { settings } = p;
  const piece = src.in !== null || src.out !== null ? 'What is marked in the file' : 'The file';
  const rest = spell(points.rest, settings);
  const were = wasOrWere(rest);
  const about = {
    short: `${piece} is ${rest} too short for the marked range.`,
    cut: `${rest} ${were} left off at the end to fit the marked range.`,
    late: `It would have begun before the timeline does: ${rest} ${were} left off at its beginning.`,
  };
  const said = [
    replacedNotice(p, landing.lost),
    cutSoundNotice(p, landing.shortened, landing.lost),
    points.said && about[points.said],
  ].filter((text) => text !== null);
  return said.length ? said.join(' ') : null;
}

/** What a track is called in a sentence. */
const calledTrack = (p: Project, id: ID): string => p.tracks[id].name || trackLabel(p, p.tracks[id]);

// What the buttons do now, in a sentence each: where the piece goes, and what becomes of what is there.

export const ADD_HINT = 'Add on a free track. Nothing is replaced.';

/**
 * Whether the picture that is added now is the first one, over sound that was there before it: that
 * begins with the sound, as long as nobody has said otherwise. The playhead stands at the start, or at
 * the end, where adding the sound has left it, and there is no mark.
 */
export const beginsPicture = (p: Project, playhead: number, range: MarkedRange | null = null): boolean =>
  !(range && (range.in !== null || range.out !== null)) &&
  sequenceEnd(p) > 0 &&
  pictureEnd(p) === 0 &&
  (playhead === timelineStart(p) || playhead === sequenceEnd(p));

/** What an insert and an overwrite do with that one. */
const FIRST_HINT = 'Put it over the sound, from the start. Nothing is replaced.';

export const insertHint = (range: MarkedRange | null, first = false): string =>
  first
    ? FIRST_HINT
    : `Insert at the ${range && range.in !== null ? 'in point' : 'playhead'}. What follows moves along.`;

export function overwriteHint(
  p: Project,
  asset: Pick<Asset, 'kind' | 'hasVideo'>,
  selection: readonly ID[],
  range: MarkedRange | null,
  first = false,
): string {
  if (first) return FIRST_HINT;
  const picture = asset.kind === 'image' || (asset.kind === 'video' && asset.hasVideo);
  const track = picture ? pictureTarget(p, selection, range) : soundTarget(p, selection);
  if (!track)
    return picture ? 'Add on a new track. The others are locked or hidden.' : 'Add on a free audio track.';
  const from = !!range && range.in !== null;
  const out = !!range && range.out !== null && range.out > timelineStart(p);
  const where = from
    ? out
      ? 'between in and out'
      : 'from the in point'
    : out
      ? 'up to the out point'
      : 'from the playhead';
  return `Overwrite on ${calledTrack(p, track)} ${where}.`;
}
