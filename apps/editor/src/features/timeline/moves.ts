/**
 * Moving clips so that they go in between the others instead of over them: the drop that puts shot
 * three before shot one. Pure functions of the project, so they can be tested without a browser.
 */
import {
  applyEdits,
  clamp,
  clipEnd,
  clipsOnTrack,
  insertedInto,
  openGap,
  type Clip,
  type Edit,
  type ID,
  type Placement,
  type Project,
  type Track,
} from '@tandem/core';
import { lockedInsert, roomAt, type RippleSpan } from '../../state/edits';

export interface InsertMove {
  edits: Edit[];
  /** What the move does to time, for the markers that go along. */
  spans: RippleSpan[];
  /** The frame the moved clips begin at afterwards. */
  at: number;
  /** Why the clips cannot go in between here. Nothing is changed then. */
  refused: string | null;
}

/**
 * By how many lanes clips that are dragged `wanted` lanes away can go: `tracks` are those of the
 * kind that is held, in the order they are drawn. They keep their distance to one another, so they
 * go as far as the outermost of them can, and nowhere when one would come onto a locked track. Were
 * it alone to stay behind, another could land on top of it.
 */
export function laneShift(tracks: readonly Track[], clips: readonly Clip[], wanted: number): number {
  const from = clips.map((c) => tracks.findIndex((t) => t.id === c.trackId)).filter((i) => i >= 0);
  if (!from.length) return 0;
  const shift = clamp(wanted, -Math.min(...from), tracks.length - 1 - Math.max(...from));
  return from.some((i) => tracks[i + shift].locked) ? 0 : shift;
}

/**
 * The tracks an insert rearranges: those the clips leave and those they land on, and every track
 * that holds a clip linked to one on a track already taking part. Picture and its own sound are
 * shifted by the same frames that way, while a title above or a music bed below stays put: only
 * the shots change places.
 */
function tracksTakingPart(p: Project, moved: readonly Clip[], placements: readonly Placement[]): Set<ID> {
  const tracks = new Set<ID>([...moved.map((c) => c.trackId), ...placements.map((m) => m.trackId)]);
  const groups = new Map<ID, Set<ID>>();
  for (const c of Object.values(p.clips)) {
    if (!c.linkId) continue;
    let on = groups.get(c.linkId);
    if (!on) groups.set(c.linkId, (on = new Set()));
    on.add(c.trackId);
  }
  for (let grown = true; grown;) {
    grown = false;
    for (const on of groups.values()) {
      if (![...on].some((id) => tracks.has(id))) continue;
      for (const id of on) {
        if (tracks.has(id)) continue;
        tracks.add(id);
        grown = true;
      }
    }
  }
  return tracks;
}

/** `steps`, one after the other, as what they come to for each clip of `p`, without what changes nothing. */
function inOne(p: Project, steps: readonly Edit[]): Edit[] {
  const patches = new Map<ID, Partial<Clip>>();
  const rest: Edit[] = [];
  for (const e of steps) {
    if (e.op === 'updateClip') patches.set(e.id, { ...patches.get(e.id), ...e.patch });
    else rest.push(e);
  }
  const out: Edit[] = [];
  for (const [id, { start, trackId, ...patch }] of patches) {
    const c = p.clips[id];
    if (start !== undefined && start !== c.start) Object.assign(patch, { start });
    if (trackId !== undefined && trackId !== c.trackId) Object.assign(patch, { trackId });
    if (Object.keys(patch).length) out.push({ op: 'updateClip', id, patch });
  }
  return [...out, ...rest];
}

/**
 * Take the clips named by `placements` out of where they are, close the time they took up, and
 * put them in at the cut nearest to where the placements ask for, pushing what follows along. It
 * all happens on the tracks that take part (see `tracksTakingPart`) and nowhere else, and every
 * one of them is shifted by the same frames, the length the moved clips span: the sequence is as
 * long afterwards as it was, and nothing is overwritten. A placement's track is where its clip
 * goes; its start only says how far the clips were dragged. With `cut`, a frame of the timeline as
 * it is, they go in there and not at the nearest cut. A clip that lies across that frame on another
 * of the tracks is cut in two when it is linked to one of those that move (a split edit). When it is
 * not, it stays whole where it is, as music does (see `insertedInto`).
 *
 * Where another clip on one of those tracks lies alongside the moved ones, the place they came from
 * cannot close: that clip was not picked up. Then it stays open, and room is made where the clips
 * go, on every unlocked track, as for a file from the pool.
 *
 * The move is refused when one of the tracks that would have to shift is locked.
 */
export function insertMove(p: Project, placements: readonly Placement[], cut?: number): InsertMove {
  const wanted = placements.filter((m) => p.clips[m.id] && p.tracks[m.trackId]);
  const moved = wanted.map((m) => p.clips[m.id]);
  const none: InsertMove = { edits: [], spans: [], at: 0, refused: null };
  if (!moved.length) return none;
  const ids = new Set(moved.map((c) => c.id));
  const from = Math.min(...moved.map((c) => c.start));
  const to = Math.max(...moved.map(clipEnd));
  const length = to - from;
  const asked = Math.max(0, Math.min(...wanted.map((m) => m.start)));
  const tracks = tracksTakingPart(p, moved, wanted);
  const onto = new Set(wanted.map((m) => m.trackId));
  const without = applyEdits(
    p,
    moved.map((c) => ({ op: 'removeClip', id: c.id })),
  );
  /** All of it, once what is there has made room at `at`: the moved clips go there last. */
  const done = (before: Edit[], at: number, spans: RippleSpan[]): InsertMove => {
    const places = wanted.map((m): Edit => {
      const start = p.clips[m.id].start + (at - from);
      return { op: 'updateClip', id: m.id, patch: { start, trackId: m.trackId } };
    });
    return { edits: inOne(p, [...before, ...places]), spans, at, refused: null };
  };

  const rest: Clip[] = [];
  let beside = false;
  for (const trackId of tracks) {
    const others = p.tracks[trackId] ? clipsOnTrack(without, trackId) : [];
    if (others.length && p.tracks[trackId].locked) return { ...none, refused: lockedInsert(p, trackId) };
    beside ||= others.some((c) => c.start < to && clipEnd(c) > from);
    rest.push(...others);
  }
  if (beside) {
    const at = cut ?? asked;
    const room = roomAt(without, at, length, onto);
    return room.refused ? { ...none, refused: room.refused } : done(room.edits, at, room.spans);
  }

  // Where every other clip stands once the moved ones are out and the time they took is closed.
  const earlier = (c: Clip): Edit => ({ op: 'updateClip', id: c.id, patch: { start: c.start - length } });
  const behind = rest.filter((c) => c.start >= to);
  const shut = applyEdits(without, behind.map(earlier));
  const cutAt = (frame: number): Clip[] => insertedInto(shut, tracks, frame, onto).cut;
  let at = cut ?? 0;
  if (cut === undefined) at = nearestCut(shut, rest, asked, (frame) => !cutAt(frame).length);
  else if (cut >= to) at = cut - length;
  // What lies across the place and is not cut does not move at all: neither when the old place closes
  // nor when room is made. Only a clip whose other half ends in front of the place, and comes earlier
  // with everything there, goes along with it.
  const inTwo = new Set(cutAt(at).map((c) => c.id));
  const comeEarlier = new Set(behind.filter((c) => clipEnd(c) - length <= at).map((c) => c.linkId));
  const stays = new Set(
    rest.filter((c) => {
      const { start } = shut.clips[c.id];
      const across = start < at && start + c.duration > at;
      return across && !inTwo.has(c.id) && !(c.linkId && comeEarlier.has(c.linkId));
    }),
  );
  const closing = behind.filter((c) => !stays.has(c)).map(earlier);
  const closed = applyEdits(without, [
    ...closing,
    ...Array.from(stays, (c): Edit => ({ op: 'removeClip', id: c.id })),
  ]);
  return done(
    [...closing, ...openGap(closed, tracks, at, length, onto)],
    at,
    at === from
      ? []
      : [
          { from, by: -length },
          { from: at, by: length },
        ],
  );
}

/**
 * The cut nearest to `asked` among `clips` of `p`, or the frame itself when there are none to go
 * between. A cut on one track can lie inside a clip on another: `cutsNone` says whether nothing
 * would have to be cut in two for it.
 */
function nearestCut(
  p: Project,
  clips: readonly Clip[],
  asked: number,
  cutsNone: (frame: number) => boolean,
): number {
  if (!clips.length) return asked;
  const cuts = new Set([0, ...clips.flatMap((c) => [p.clips[c.id].start, clipEnd(p.clips[c.id])])]);
  // The nearest first, and of two that are as near the earlier one.
  const byDistance = [...cuts].sort((a, b) => Math.abs(a - asked) - Math.abs(b - asked) || a - b);
  return byDistance.find(cutsNone) ?? 0;
}

/**
 * Whether the place that moved clips came from closes behind them when ripple editing is on and
 * they are dropped where nothing is in their way: when they stood in a row, with a clip right behind
 * them that can move up. Clips that stood by themselves, like the titles over a scene, leave no
 * place to close, and the others keep standing over their shots.
 */
export function closesUp(p: Project, placements: readonly Placement[]): boolean {
  const moved = placements.map((m) => p.clips[m.id]);
  if (!moved.length) return false;
  const ids = new Set(moved.map((c) => c.id));
  const from = Math.min(...moved.map((c) => c.start));
  const to = Math.max(...moved.map(clipEnd));
  const asked = Math.min(...placements.map((m) => m.start));
  // Dropped over part of where they stood, they have not left it.
  if (asked < to && asked + to - from > from) return false;
  const others = Array.from(tracksTakingPart(p, moved, placements)).flatMap((id) =>
    clipsOnTrack(p, id).filter((c) => !ids.has(c.id)),
  );
  return (
    others.some((c) => c.start === to) &&
    !others.some((c) => p.tracks[c.trackId].locked || (c.start < to && clipEnd(c) > from))
  );
}
