/**
 * What becomes of the clips that are there when something is dropped on them: whether they make
 * room or are replaced, and by which edits. It is the same for clips that are moved, for copies of
 * them and for something new, so it is decided here once. Pure functions of the project, so they
 * can be tested without a browser.
 */
import {
  applyEdits,
  isRegionFree,
  newId,
  pasteClips,
  placeClips,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type OpResult,
  type Placement,
  type Project,
  type Span,
} from '@tandem/core';
import { copyNotes, cutsOn, roomAt, type RippleSpan } from '../../state/edits';
import { makeWay, soundTrackUnder, type Lost, type Stretch } from '../../state/makeWay';
import { placeAssets } from '../library/pool';
import { closesUp, insertMove } from './moves';

/** What the person has switched on, or holds down, as far as a drop goes by it. */
export interface DropRules {
  /** Ripple editing is on: what is dropped makes room, and the place it came from closes. */
  ripple: boolean;
  /** Ctrl or ⌘ is down, which asks for the other one of making room and replacing. */
  other: boolean;
  /** Linked selection is on: a picture and its sound are one. */
  linked: boolean;
}

export interface Landing {
  edits: Edit[];
  /** The clips that were made, to be selected afterwards. */
  created: ID[];
  /** Clips that are gone, or most of which is, because something was put on them. */
  lost: Lost[];
  /** What it does to time, for the markers that follow. */
  spans: RippleSpan[];
  /** The frame it goes in at, when it goes in between: that need not be where it is held. */
  at: number | null;
  /** What is said beside the pointer, when it is not the plain drop that lies over what is there. */
  mode: string | null;
  /** Why nothing can be dropped here. */
  refused: string | null;
  /** What did not come along, in sentences. */
  notes: string[];
}

const nothing: Landing = {
  edits: [],
  created: [],
  lost: [],
  spans: [],
  at: null,
  mode: null,
  refused: null,
  notes: [],
};

/**
 * Whether what is dropped goes in between the clips that are there. It does where it begins on a
 * cut between two of them, which is where someone aims who wants to put it between them, and with
 * ripple editing on wherever something is in its way. The key asks for the other one.
 */
export function goesBetween(
  { ripple, other }: Pick<DropRules, 'ripple' | 'other'>,
  onCut: boolean,
  free: boolean,
): boolean {
  if (ripple) return !other && (onCut || !free);
  return onCut !== other;
}

/** What the drop is called beside the pointer: only when it is not the one that is expected. */
const modeOf = (rules: DropRules, onCut: boolean, between: boolean, copy: boolean): string | null => {
  if (between) return copy ? 'Insert a copy' : 'Insert';
  if (copy) return 'Duplicate';
  return rules.other && (rules.ripple || onCut) ? 'Overwrite' : null;
};

export const NO_ROOM = 'No room to insert';

/** Whether two of the placed clips would lie on each other. */
const collide = (p: Project, placements: readonly Placement[]): boolean =>
  placements.some((a, i) =>
    placements
      .slice(i + 1)
      .some(
        (b) =>
          a.trackId === b.trackId &&
          a.start < b.start + p.clips[b.id].duration &&
          b.start < a.start + p.clips[a.id].duration,
      ),
  );

/**
 * `placements` with the sound of every picture that is taken to another track, and lands on a shot
 * there, on the track of that shot's own sound: a pair takes the place of a pair. A picture that
 * stays on its track leaves its sound on its own.
 */
function soundUnderPicture(
  p: Project,
  placements: readonly Placement[],
  moving: ReadonlySet<ID>,
): Placement[] {
  const out = placements.map((m) => {
    const sound = p.clips[m.id];
    if (sound.type !== 'audio' || !sound.linkId) return m;
    const over = placements.find(
      (x) => p.clips[x.id].linkId === sound.linkId && p.clips[x.id].type !== 'audio',
    );
    if (!over || over.trackId === p.clips[over.id].trackId) return m;
    const picture = { ...over, end: over.start + p.clips[over.id].duration };
    const trackId = soundTrackUnder(p, picture, [m.start, m.start + sound.duration], moving);
    return trackId ? { ...m, trackId } : m;
  });
  return collide(p, out) ? [...placements] : out;
}

export interface MoveOptions extends DropRules {
  /** The track that decides, which is the one the clip that is held lands on. */
  onto: ID;
  /** The frame at which the first of the moved clips on that track begins. */
  begins: number;
  /** Leave the clips where they are and put copies of them there. */
  copy: boolean;
  /** Whether the sounds follow their pictures: not when it is a sound that is held. */
  byPicture: boolean;
}

/** Move clips to `placements`, or put copies of them there. */
export function landMove(p: Project, placements: readonly Placement[], o: MoveOptions): Landing {
  if (!placements.length) return nothing;
  // A copy leaves the clip it is of behind, and that is one of those it can land on.
  const moving = new Set(o.copy ? [] : placements.map((m) => m.id));
  const end = (m: Placement): number => m.start + p.clips[m.id].duration;
  const free = placements.every((m) => isRegionFree(p, m.trackId, m.start, end(m), moving));
  const onCut = cutsOn(p, o.onto, moving).includes(o.begins);
  const between = goesBetween(o, onCut, free);
  const mode = modeOf(o, onCut, between, o.copy);
  const asPairs = o.linked && o.byPicture && !between;
  const placed = asPairs ? soundUnderPicture(p, placements, moving) : placements;

  if (o.copy) {
    const from = Math.min(...placements.map((m) => m.start));
    const at = between && onCut ? o.begins : from;
    const room = between ? roomAt(p, at, Math.max(...placements.map(end)) - from) : null;
    if (room?.refused) return { ...nothing, mode: NO_ROOM, refused: room.refused };
    const way = room ? { edits: room.edits, lost: [] } : over(p, placed, moving, o.linked);
    const copies = placed.map((m) => ({ ...p.clips[m.id], start: m.start, trackId: m.trackId }));
    const pasted = pasteClips(applyEdits(p, way.edits), copies, at);
    return {
      ...nothing,
      ...(pasted.created.length
        ? { edits: [...way.edits, ...pasted.edits], lost: way.lost, spans: room?.spans ?? [] }
        : {}),
      created: pasted.created,
      at: between ? at : null,
      mode,
      notes: pasted.leftOut ? copyNotes(pasted.notes) : [],
    };
  }

  if (between || (o.ripple && !o.other && free && closesUp(p, placements))) {
    // Without a cut under it, it goes to the nearest one. Where nothing is in its way it stays.
    const first = Math.min(...placements.map((m) => m.start));
    const at = onCut ? o.begins : between ? undefined : first;
    const { edits, spans, at: landed, refused } = insertMove(p, placements, at);
    return refused
      ? { ...nothing, mode: NO_ROOM, refused }
      : { ...nothing, edits, spans, at: landed, mode: edits.length ? mode : null };
  }
  const way = over(p, placed, moving, o.linked);
  const edits = [...way.edits, ...placeClips(applyEdits(p, way.edits), [...placed])];
  return { ...nothing, edits, lost: way.lost, mode: edits.length ? mode : null };
}

const over = (p: Project, placements: readonly Placement[], moving: ReadonlySet<ID>, linked: boolean) =>
  makeWay(
    p,
    placements.map((m) => ({
      trackId: m.trackId,
      start: m.start,
      end: m.start + p.clips[m.id].duration,
    })),
    { linked, moving },
  );

/** Something new to put on the timeline: a file, a compound clip, a title. */
export interface Load {
  /** How many frames of the timeline it takes, and how many of them its first part does. */
  length: number;
  first: number;
  picture: boolean;
  sound: boolean;
  /** Put it on the timeline. A track that is not named is one that is free there, or a new one. */
  place: (on: Project, at: { frame: number; videoTrackId?: ID; audioTrackId?: ID }) => OpResult;
}

export interface NewOptions extends DropRules {
  frame: number;
  /** The unlocked tracks it was dropped on. */
  videoTrackId?: ID;
  audioTrackId?: ID;
}

/** Put something new at a frame. */
export function landNew(p: Project, load: Load, o: NewOptions): Landing {
  const { frame, videoTrackId } = o;
  const onto = (load.picture && videoTrackId) || (load.sound && o.audioTrackId) || undefined;
  const span: Span = [frame, frame + load.first];
  const free = !onto || isRegionFree(p, onto, frame, frame + load.length);
  const onCut = !!onto && cutsOn(p, onto).includes(frame);
  const between = goesBetween(o, onCut, free);
  const mode = modeOf(o, onCut, between, false);
  let audioTrackId = o.audioTrackId;
  let before: Edit[];
  let lost: Lost[] = [];
  let spans: RippleSpan[] = [];
  if (between) {
    const room = roomAt(p, frame, load.length);
    if (room.refused) return { ...nothing, mode: NO_ROOM, refused: room.refused };
    before = room.edits;
    spans = room.spans;
  } else {
    const stretch = (trackId: ID): Stretch => ({ trackId, start: span[0], end: span[1] });
    if (load.picture && load.sound && videoTrackId && !audioTrackId && o.linked)
      audioTrackId = soundTrackUnder(p, stretch(videoTrackId), span) ?? undefined;
    const onTracks = [load.picture && videoTrackId, load.sound && audioTrackId];
    const way = makeWay(
      p,
      onTracks.flatMap((id) => (id ? [stretch(id)] : [])),
      { linked: o.linked },
    );
    before = way.edits;
    lost = way.lost;
  }
  const placed = load.place(applyEdits(p, before), {
    frame,
    videoTrackId: load.picture ? videoTrackId : undefined,
    audioTrackId: load.sound ? audioTrackId : undefined,
  });
  return {
    ...nothing,
    edits: placed.created.length ? [...before, ...placed.edits] : [],
    created: placed.created,
    lost: placed.created.length ? lost : [],
    spans: placed.created.length ? spans : [],
    mode,
  };
}

/**
 * A place where files from the computer were dropped. How long they are, and whether they can be
 * read at all, is known once they are in the project, and until then others can go on with it. So
 * the place is kept with what the person had switched on, and is looked at again then.
 */
export interface Spot extends DropRules {
  /** The timeline that was open. */
  seq: ID;
  frame: number;
  /** The track they were dropped on, when it is one that takes what they are. */
  trackId?: ID;
}

/**
 * Whether files go in between the clips at a place: by the same rule as anything else that is
 * dropped, though all that is known of what is in their way is whether a clip lies at that frame.
 */
export function filesGoBetween(p: Project, spot: Spot): boolean {
  const onto = spot.trackId && p.tracks[spot.trackId] && !p.tracks[spot.trackId].locked ? spot.trackId : null;
  return goesBetween(spot, !!onto && cutsOn(p, onto).includes(spot.frame), roomFor(p, spot));
}

/** Whether there is nothing at the frame of a place on its track. Without a track there never is. */
export const roomFor = (p: Project, { trackId, frame }: Spot): boolean =>
  !trackId || !p.tracks[trackId] || isRegionFree(p, trackId, frame, frame + 1);

/**
 * Lay files down at the place they were dropped, one after another. They replace nothing, because
 * nobody could see how far they would reach: where they do not go in between, they go to their
 * track if that is free for all of them, and else to one that is.
 */
export function landFiles(p: Project, files: Asset[], spot: Spot): Landing {
  const between = filesGoBetween(p, spot);
  const { frame, trackId } = spot;
  const refused = between ? roomAt(p, frame, 1).refused : null;
  if (refused) return { ...nothing, mode: NO_ROOM, refused };
  const target = { frame, videoTrackId: trackId, audioTrackId: trackId };
  const { edits, created, spans } = placeAssets(p, files, target, between);
  return { ...nothing, edits, created, spans, mode: between ? 'Insert' : null };
}

/** `landing` with the clips it makes under the ids in `ids`, which grows as it is needed. */
export function underIds(landing: Landing, ids: ID[]): Landing {
  const now = new Map(landing.created.map((id, i) => [id, (ids[i] ??= newId())]));
  const named = (c: Clip): Clip => ({ ...c, id: now.get(c.id) ?? c.id });
  return {
    ...landing,
    created: landing.created.map((id) => now.get(id)!),
    edits: landing.edits.map((e) => (e.op === 'addClip' ? { op: 'addClip', clip: named(e.clip) } : e)),
  };
}
