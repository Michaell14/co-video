/**
 * What becomes of the clips that are there when something is dropped on them: whether they make
 * room or are replaced, and by which edits. It is the same for clips that are moved, for copies of
 * them and for something new, so it is decided here once. Pure functions of the project, so they
 * can be tested without a browser.
 */
import {
  applyEdits,
  clipEnd,
  clipsOnTrack,
  isRegionFree,
  newId,
  pasteClips,
  placeClips,
  snapTo,
  timelineStart,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type OpResult,
  type Placement,
  type Project,
  type Span,
} from '@tandem/core';
import { copyNotes, cutsOn, insertTrack, roomAt, type RippleSpan } from '../../state/edits';
import { makeWay, soundTrackUnder, type Lost, type Shortened, type Stretch } from '../../state/makeWay';
import { placeAssets, soundAlone } from '../library/pool';
import { closesUp, insertMove } from './moves';

/** What the person has switched on, or holds down, as far as a drop goes by it. */
export interface DropRules {
  /** Ripple editing is on: what is dropped makes room, and the place it came from closes. */
  ripple: boolean;
  /** Ctrl or ⌘ is down, which asks for the other one of making room and replacing. */
  other: boolean;
  /** Linked selection is on: a picture and its sound are one. */
  linked: boolean;
  /**
   * Whether it goes in between, where that is asked for by name and not by where it is dropped: a cut
   * says nothing then. Only `landNew` goes by it.
   */
  between?: boolean;
}

export interface Landing {
  edits: Edit[];
  /** The clips that were made, to be selected afterwards. */
  created: ID[];
  /** Clips that are gone, or most of which is, because something was put on them. */
  lost: Lost[];
  /** Clips that lost less than that. */
  shortened: Shortened[];
  /** What it does to time, for the markers that follow. */
  spans: RippleSpan[];
  /** The frame it goes in at, when it goes in between: that need not be where it is held. */
  at: number | null;
  /** What is said beside the pointer, when it is not the plain drop that lies over what is there. */
  mode: string | null;
  /** It makes room, and with Ctrl or ⌘ it would replace what is there instead. */
  orReplaces: boolean;
  /** Why nothing can be dropped here. */
  refused: string | null;
  /** What did not come along, in sentences. */
  notes: string[];
}

const nothing: Landing = {
  edits: [],
  created: [],
  lost: [],
  shortened: [],
  spans: [],
  at: null,
  mode: null,
  orReplaces: false,
  refused: null,
  notes: [],
};

/**
 * Whether what is dropped goes in between the clips that are there. It does where it begins on a
 * cut between two of them, or where a shot begins (see `cutsOn`), which is where someone aims who
 * wants to put it there, and with ripple editing on wherever something is in its way. The key asks
 * for the other one.
 */
export function goesBetween(
  { ripple, other }: Pick<DropRules, 'ripple' | 'other'>,
  onCut: boolean,
  free: boolean,
): boolean {
  if (ripple) return !other && (onCut || !free);
  return onCut !== other;
}

/** Where something that is dropped lies while it is held, and the track it goes by. */
export interface Lands {
  frame: number;
  /** Where it ends, when that is known. */
  until?: number;
  onto: ID | undefined;
  /** The clips that leave their place to go there, which leaves no cut where they were. */
  leaving?: ReadonlySet<ID>;
}

/**
 * The frame between two clips, or before one, that something goes to which is held with its beginning
 * within `threshold` frames of it (see `cutsOn`), or null when there is none. In front of a clip with
 * a gap before it a short one can be near with both its ends. When its end is the nearer one, and
 * the gap has room for it, it is held there to fill the gap and not to go in between.
 */
export function cutToSnapTo(p: Project, lands: Lands, threshold: number): number | null {
  const { frame, until = frame, onto, leaving } = lands;
  const cut = onto ? snapTo(frame, cutsOn(p, onto, leaving), threshold) : null;
  if (!onto || cut === null) return null;
  const from = cut - (until - frame);
  const fills =
    Math.abs(until - cut) < Math.abs(frame - cut) &&
    !clipsOnTrack(p, onto).some((c) => !leaving?.has(c.id) && c.start < cut && clipEnd(c) > from);
  return fills ? null : cut;
}

/** What the drop is called beside the pointer: only when it is not the one that is expected. */
const modeOf = (rules: DropRules, onCut: boolean, between: boolean, copy: boolean): string | null => {
  if (between) return copy ? 'Insert a copy' : 'Insert';
  if (copy) return 'Duplicate';
  return rules.other && (rules.ripple || onCut) ? 'Overwrite' : null;
};

export const NO_ROOM = 'No room to insert';

/**
 * The placed clips of each track in order, to be gone through once however many there are: this is
 * asked at every step of the pointer, with everything that is selected in the hand.
 */
function inRows(p: Project, placements: readonly Placement[]): Map<ID, Span[]> {
  const rows = new Map<ID, Span[]>();
  for (const { id, start, trackId } of placements) {
    const span: Span = [start, start + p.clips[id].duration];
    const row = rows.get(trackId);
    if (row) row.push(span);
    else rows.set(trackId, [span]);
  }
  for (const row of rows.values()) row.sort((a, b) => a[0] - b[0]);
  return rows;
}

/** Whether two of the placed clips would lie on each other. */
const collide = (p: Project, placements: readonly Placement[]): boolean =>
  Array.from(inRows(p, placements).values()).some((row) =>
    row.some(([start], i) => i > 0 && start < row[i - 1][1]),
  );

/** Whether nothing but clips that are `moving` themselves lies where the clips are placed. */
function isFree(p: Project, placements: readonly Placement[], moving: ReadonlySet<ID>): boolean {
  for (const [trackId, row] of inRows(p, placements)) {
    let i = 0;
    for (const c of clipsOnTrack(p, trackId)) {
      if (moving.has(c.id)) continue;
      while (i < row.length && row[i][1] <= c.start) i++;
      if (i === row.length) break;
      if (row[i][0] < clipEnd(c)) return false;
    }
  }
  return true;
}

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
  const pictures = new Map<ID, Placement>();
  for (const m of placements) {
    const { linkId, type } = p.clips[m.id];
    if (linkId && type !== 'audio' && !pictures.has(linkId)) pictures.set(linkId, m);
  }
  const out = placements.map((m) => {
    const sound = p.clips[m.id];
    const over = sound.type === 'audio' && sound.linkId ? pictures.get(sound.linkId) : null;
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

/**
 * Whether clips are moved to the very start, where a shot is that would be under them: they go
 * before it, like anything that begins at the start (see `cutsOn`). It need not be the picture that
 * is held, nor the picture that begins first: where the sound of a pair leads, the picture cannot
 * come any nearer to the start than that.
 */
function goesFirst(p: Project, placements: readonly Placement[], moving: ReadonlySet<ID>): boolean {
  const begins = timelineStart(p);
  const leading = placements.filter((m) => m.start === begins).map((m) => p.clips[m.id]);
  return placements.some(({ id, start, trackId }) => {
    const { type, linkId } = p.clips[id];
    if (type === 'audio' || !leading.some((c) => c.id === id || (linkId && c.linkId === linkId)))
      return false;
    const first = clipsOnTrack(p, trackId).find((c) => !moving.has(c.id));
    return first?.start === begins && start < clipEnd(first);
  });
}

/**
 * Whether what is held goes to a cut (see `cutsOn`): by the track it lands on, or by the picture that
 * begins with it, when it is the sound of a shot that is held. Either half takes the shot there.
 */
function goesToCut(
  p: Project,
  placements: readonly Placement[],
  moving: ReadonlySet<ID>,
  { onto, begins }: MoveOptions,
): boolean {
  if (cutsOn(p, onto, moving).includes(begins)) return true;
  const leading = placements.filter((m) => m.start === begins).map((m) => ({ m, clip: p.clips[m.id] }));
  const held = new Set(leading.flatMap(({ m, clip }) => (m.trackId === onto && clip.linkId) || []));
  return leading.some(
    ({ m, clip }) =>
      clip.type !== 'audio' &&
      !!clip.linkId &&
      held.has(clip.linkId) &&
      cutsOn(p, m.trackId, moving).includes(begins),
  );
}

/** Move clips to `placements`, or put copies of them there. */
export function landMove(p: Project, placements: readonly Placement[], o: MoveOptions): Landing {
  if (!placements.length) return nothing;
  // A copy leaves the clip it is of behind, and that is one of those it can land on.
  const moving = new Set(o.copy ? [] : placements.map((m) => m.id));
  const free = isFree(p, placements, moving);
  let cut: number | null = null;
  if (goesToCut(p, placements, moving, o)) cut = o.begins;
  else if (goesFirst(p, placements, moving)) cut = timelineStart(p);
  const onCut = cut !== null;
  const between = goesBetween(o, onCut, free);
  const mode = modeOf(o, onCut, between, o.copy);
  const orReplaces = between && !o.other;
  const asPairs = o.linked && o.byPicture && !between;
  const placed = asPairs ? soundUnderPicture(p, placements, moving) : placements;

  if (o.copy) {
    const from = Math.min(...placements.map((m) => m.start));
    const to = Math.max(...placements.map((m) => m.start + p.clips[m.id].duration));
    const at = between && cut !== null ? cut : from;
    const tracks = placed.map((m) => m.trackId);
    const room = between ? roomAt(p, at, to - from, tracks) : null;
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
      orReplaces,
      notes: pasted.leftOut ? copyNotes(pasted.notes) : [],
    };
  }

  if (between || (o.ripple && !o.other && free && closesUp(p, placements))) {
    // Without a cut under it, it goes to the nearest one. Where nothing is in its way it stays.
    const first = Math.min(...placements.map((m) => m.start));
    const at = cut ?? (between ? undefined : first);
    const { edits, spans, at: landed, refused } = insertMove(p, placements, at);
    return refused
      ? { ...nothing, mode: NO_ROOM, refused }
      : { ...nothing, edits, spans, at: landed, ...(edits.length ? { mode, orReplaces } : {}) };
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
  const { frame } = o;
  let { videoTrackId, audioTrackId } = o;
  const onto = (load.picture && videoTrackId) || (load.sound && audioTrackId) || undefined;
  const span: Span = [frame, frame + load.first];
  const free = !onto || isRegionFree(p, onto, frame, frame + load.length);
  const onCut = !!onto && cutsOn(p, onto).includes(frame);
  const between = o.between ?? goesBetween(o, onCut, free);
  const mode = modeOf(o, onCut, between, false);
  let before: Edit[];
  let lost: Lost[] = [];
  let shortened: Shortened[] = [];
  let spans: RippleSpan[] = [];
  if (between) {
    if (!onto) {
      // Let go of beside the tracks, with the key that asks for room, it goes to where the film is.
      if (load.picture) videoTrackId = insertTrack(p, 'video');
      else audioTrackId = insertTrack(p, 'audio');
    }
    const tracks = [load.picture && videoTrackId, load.sound && audioTrackId];
    const room = roomAt(
      p,
      frame,
      load.length,
      tracks.flatMap((id) => id || []),
    );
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
    ({ lost, shortened } = way);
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
    shortened: placed.created.length ? shortened : [],
    spans: placed.created.length ? spans : [],
    mode,
    orReplaces: between && !o.other,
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
 * The track that files go in between on: the one they were dropped on, or where the film is. `sound`
 * says that there is no picture among them.
 */
const filesOnto = (p: Project, { trackId }: Spot, sound: boolean): ID | undefined =>
  trackId && p.tracks[trackId] && !p.tracks[trackId].locked
    ? trackId
    : insertTrack(p, sound ? 'audio' : 'video');

/** Why files that would go in between at a place cannot (see `roomAt`), or null when they can. */
export function filesRefused(p: Project, spot: Spot, sound: boolean): string | null {
  const onto = filesOnto(p, spot, sound);
  return roomAt(p, spot.frame, 1, onto ? [onto] : []).refused;
}

/**
 * Lay files down at the place they were dropped, one after another. They replace nothing, because
 * nobody could see how far they would reach: where they do not go in between, they go to their
 * track if that is free for all of them, and else to one that is.
 */
export function landFiles(p: Project, files: Asset[], spot: Spot): Landing {
  const between = filesGoBetween(p, spot);
  const { frame } = spot;
  const sound = files.every((a) => soundAlone(a));
  const refused = between ? filesRefused(p, spot, sound) : null;
  if (refused) return { ...nothing, mode: NO_ROOM, refused };
  const trackId = between ? filesOnto(p, spot, sound) : spot.trackId;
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
