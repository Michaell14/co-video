/**
 * A sound that comes by itself: a song, a noise, a voice that was recorded apart, with no picture in
 * the same hand and linked to none. By itself it never moves the film and never replaces anything.
 * Where its place is taken it goes to another track, or changes places with the sounds beside it.
 * Pure functions of the project, for whatever puts sound on the timeline: a drop, a move, a copy, a
 * paste, the plus.
 */
import {
  addTrack,
  applyEdits,
  clipEnd,
  clipsOnTrack,
  isRegionFree,
  linkedIds,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Placement,
  type Project,
  type Span,
} from '@tandem/core';

const NONE: ReadonlySet<ID> = new Set();

/** Whether a clip is linked to a picture: as the sound of a shot it goes with that. */
const hasPictureLinked = (p: Project, c: Clip): boolean =>
  !!c.linkId && linkedIds(p, c.id).some((id) => p.clips[id].type !== 'audio');

/** Whether clips are sound alone: none of them has a picture or is linked to one. */
export const areSoundAlone = (p: Project, clips: readonly Clip[]): boolean =>
  clips.length > 0 && clips.every((c) => c.type === 'audio' && !hasPictureLinked(p, c));

/** Whether a track carries the sound of the film itself, as far as that is linked to its pictures. */
export const carriesFilm = (p: Project, trackId: ID): boolean =>
  clipsOnTrack(p, trackId).some((c) => hasPictureLinked(p, c));

/** A track something goes to, and the edits that make it when it is a new one. */
export interface Found {
  trackId: ID;
  made: Edit[];
}

/**
 * The track a sound goes to that nobody has named one for, or that has no room on the one that was
 * named, `after`: the next one down that is free for all of `spans`, then the first above, else a new
 * one. Not a locked track, nor one that is muted, where nobody would hear it, nor the one with the
 * sound of the film: a song that lies there cannot be made quieter for the voices in it. The clips in
 * `moving` are on their way out, and those in `not` are spoken for.
 */
export function soundTrackFor(
  p: Project,
  spans: readonly Span[],
  { after, moving = NONE, not = NONE }: { after?: ID; moving?: ReadonlySet<ID>; not?: ReadonlySet<ID> } = {},
): Found {
  const { audio } = tracksOf(p);
  const from = audio.findIndex((t) => t.id === after) + 1;
  const found = [...audio.slice(from), ...audio.slice(0, from)].find(
    (t) =>
      t.id !== after &&
      !t.locked &&
      !t.muted &&
      !not.has(t.id) &&
      !carriesFilm(p, t.id) &&
      spans.every(([start, end]) => isRegionFree(p, t.id, start, end, moving)),
  );
  if (found) return { trackId: found.id, made: [] };
  const { trackId, edits } = addTrack(p, 'audio');
  return { trackId, made: edits };
}

/** A sound and the place it is meant for. */
type Meant = Pick<Clip, 'trackId' | 'start' | 'duration'>;

/**
 * The track each row of sounds goes to, by the one it is meant for: that one where it is free for all
 * of the row, and else another (see `soundTrackFor`), so that nothing is replaced. A track that is
 * locked, or not in this project, is not free. The clips in `moving` leave the places they have now.
 */
export function placedBeside(
  p: Project,
  meant: readonly Meant[],
  moving: ReadonlySet<ID> = NONE,
): { goes: ReadonlyMap<ID, ID>; made: Edit[] } {
  const rows = new Map<ID, Span[]>();
  for (const { trackId, start, duration } of meant)
    rows.set(trackId, [...(rows.get(trackId) ?? []), [start, start + duration]]);
  const free = ([trackId, spans]: [ID, Span[]]): boolean =>
    p.tracks[trackId]?.kind === 'audio' &&
    !p.tracks[trackId].locked &&
    spans.every(([start, end]) => isRegionFree(p, trackId, start, end, moving));
  const goes = new Map(Array.from(rows).flatMap((row) => (free(row) ? [[row[0], row[0]] as const] : [])));
  const made: Edit[] = [];
  const known = tracksOf(p).audio.flatMap(({ id }) => (rows.has(id) ? [id] : []));
  for (const id of new Set([...known, ...rows.keys()])) {
    const spans = rows.get(id);
    if (!spans || goes.has(id)) continue;
    const not = new Set(goes.values());
    const found = soundTrackFor(applyEdits(p, made), spans, { after: id, moving, not });
    goes.set(id, found.trackId);
    made.push(...found.made);
  }
  return { goes, made };
}

/**
 * Sounds that are taken to a cut between others on their own track, or in front of the row they stand
 * in, change places with those they pass: pieces of a voice are put in another order. It all happens
 * between where they were and where they go, so nothing before or behind it moves, and nothing on any
 * other track. Null where they are not taken to such a place, something lies alongside them, or a
 * sound would have to move that is linked to something, which would come apart from it.
 */
export function changePlaces(p: Project, placements: readonly Placement[]): Placement[] | null {
  const moved = placements.map((m) => p.clips[m.id]);
  const trackId = moved[0]?.trackId;
  if (!moved.length || placements.some((m, i) => m.trackId !== trackId || moved[i].trackId !== trackId))
    return null;
  const ids = new Set(moved.map((c) => c.id));
  const [from, to] = [Math.min(...moved.map((c) => c.start)), Math.max(...moved.map(clipEnd))];
  const cut = Math.min(...placements.map((m) => m.start));
  const others = clipsOnTrack(p, trackId).filter((c) => !ids.has(c.id));
  if (others.some((c) => c.start < to && clipEnd(c) > from)) return null;
  const at = others.findIndex((c) => c.start === cut);
  if (at < 0 || cut === to) return null;
  const earlier = cut < from;
  const passed = others.filter((c) =>
    earlier ? c.start >= cut && c.start < from : c.start >= to && c.start < cut,
  );
  // With nothing right in front of it, it is no cut. The first of a row that has no hole in it up to
  // the sounds that are held is the beginning of that row all the same.
  const touches = at > 0 && clipEnd(others[at - 1]) === cut;
  const inRow = earlier && passed.every((c, i) => clipEnd(c) === (passed[i + 1]?.start ?? from));
  if (!(touches || inRow) || passed.some((c) => linkedIds(p, c.id).length > 1)) return null;
  const length = to - from;
  const by = earlier ? cut - from : cut - to;
  return [
    ...placements.map((m, i) => ({ ...m, start: moved[i].start + by })),
    ...passed.map((c) => ({ id: c.id, start: c.start + (earlier ? length : -length), trackId })),
  ];
}
