/**
 * What a project sounds like, as a plan for whoever mixes it: which clips sound, where each may
 * sound, and what its sound passes through on the way to the master.
 *
 * On a timeline without compound clips that is the audio clips on the tracks that can be heard,
 * each into its track and each track into the master. The sound of a compound clip is the mix of
 * the sequence it shows: every clip of that sequence that sounds within the stretch the compound
 * clip shows becomes a voice of its own, placed on the timeline being played. The voices pass
 * through tracks that are this compound clip's own copies of the sequence's tracks, those into the
 * compound clip itself (its volume, fades and pan), and that into the track the compound clip is
 * on. A sequence shown by two compound clips sounds twice, each time through tracks of its own.
 *
 * Unless the one carries on where the other stops. A compound clip that is cut in two has to sound
 * as it did in one piece, and with tracks of its own for each piece it would not: a compressor or
 * an EQ on a track inside would begin afresh at the cut. So compound clips that continue one
 * another are a run. They lie on one track, show the same sequence and are each heard, and each
 * begins on the frame the one before it ends on and shows the sequence at the same distance, as
 * the pieces of a clip that was cut do. A run plays its sequence once, over the frames of all its
 * pieces: one copy of the tracks and one voice for each clip, however many pieces the clip sounds
 * through, all under the key of the run's first piece. Every piece is still a send of its own,
 * with its own volume, fades and pan, and is heard over its own frames only. A compound clip that
 * continues none and is continued by none is a run of one piece.
 *
 * Where two sounds of one track crossfade, each is heard beyond the cut as well. The clips in a plan
 * are the ones that are played for that (`withCrossfades` in `crossfade.ts`): longer than those in the
 * document, with a fade over the frames they share with their neighbour. What belongs together as a
 * run is settled by the clips as the document has them. A run is then longer at its two ends.
 *
 * Everything in a plan is counted in frames of the timeline being played ("root frames"), and
 * everything has a key that says which occurrence it is: the ids of the compound clips gone into,
 * outermost first, then its own, joined by '/'. On the timeline itself a key is the bare id.
 */
import { asWritten, distanceOf, playsOn, withCrossfades } from './crossfade';
import { audibleTracks, clipEnd, clipsOnTrack, tracksOf } from './query';
import { instanceState, onIdentityClock, viewOf } from './sequences';
import { fpsOf } from './time';
import type { Clip, ID, Project, Track } from './types';
import { memoByRef } from './util';

/** A track's chain of EQ, compressor, fader and pan, and where it plays into. */
export interface AudioBus {
  key: string;
  track: Track;
  /**
   * How many frames later than in its own sequence what is on the track lies on the root timeline:
   * 0 for a track of that timeline.
   */
  by: number;
  /** Whether a track of its sequence is marked as one somebody speaks on, be it this one, another or a muted one. */
  marked: boolean;
  /**
   * The key of the send it plays into: the compound clip this is a track of. For a track of a run
   * that is the run's first piece, and every piece of the run takes the sound from here (see
   * `piecesOf`). Null: the master.
   */
  into: string | null;
}

/** A compound clip's own gain and pan, which the tracks of its sequence play into. */
export interface AudioSend {
  key: string;
  /** The compound clip, in root frames: its volume, keyframes, fades and pan are what the send does. */
  clip: Clip;
  /** The key of the bus it plays into: the track the compound clip is on. */
  into: string;
  /** The frames `[from, to)` of the root timeline in which the compound clip is heard. */
  from: number;
  to: number;
  /**
   * On a piece of a run of two or more: the key of the run's first piece, which is what the run's
   * buses name as the send they play into. Sends with the same `mix` share those buses and all
   * that plays through them. Not set on a compound clip that is a run by itself: its buses name it.
   */
  mix?: string;
  /**
   * On a piece of a run: the key of the piece that is heard up to the frame `from`, and of the
   * piece that is heard from the frame `to` on. An edge with such a neighbour is a cut inside the
   * run: the sound goes on across it, and there the one piece has to stop being heard and the
   * other to start on the same sample. An edge without one is an end of the run, where nothing is
   * cut off: what the tracks inside still give out after the last piece is heard through it.
   */
  prev?: string;
  next?: string;
}

/** A clip that plays a file. */
export interface AudioVoice {
  key: string;
  /**
   * The clip as it lies on the root timeline, whole: where it starts there, and its own length,
   * gain, fades and keyframes. A compound clip that shows only a part of it does not cut it short
   * here, so that its fades stay where they are in the sequence. At a crossfade it is the longer
   * clip that is played: the frames that are the clip's own are those of the clip of this id in the
   * document.
   */
  clip: Clip;
  /** The key of the bus it plays into. */
  bus: string;
  /**
   * The frames `[from, to)` of the root timeline in which it may sound: never more than the clip's
   * own. Inside a run they are cut by the run as a whole and by no piece of it: which piece the
   * voice is heard through at a frame is for the sends to say (see `heardThrough`).
   */
  from: number;
  to: number;
}

export interface AudioPlan {
  buses: AudioBus[];
  sends: AudioSend[];
  voices: AudioVoice[];
  /**
   * The keys of the voices that break off at their frame `to`: the clip ends there without a fade,
   * or the compound clip it is heard through does, and nothing goes on from there on the same track.
   * Cut off in the middle of a wave a sound clicks, so whoever mixes the plan takes these down over
   * their last few milliseconds. A cut to another sound is as hard as it was made, and is not one
   * of them, unless it is a voice that is cut.
   */
  stops: ReadonlySet<string>;
  /**
   * The keys of the voices in which somebody speaks and that begin at a cut (at `from`), and of those
   * that end at one (at `to`) with another sound behind it. Where an "um" is cut out of what somebody
   * says, the two sides hardly ever meet in one wave, and the cut clicks. So whoever mixes the plan
   * brings these up from nothing and takes them down to it, faster than anybody hears. Music and
   * effects stay as they were cut: a drum that was cut to its beat would lose its attack.
   *
   * Somebody speaks in a sound that is linked to a picture, and in all that is on a track marked as
   * one somebody speaks on. Where one take goes on over the cut (`playsOn`) there is nothing to soften,
   * and none where a fade or a crossfade does it.
   */
  softIn: ReadonlySet<string>;
  softOut: ReadonlySet<string>;
}

/**
 * The most that compound clips add to one plan, counted in voices, sends and buses. Every compound
 * clip adds what it shows once more, and one that shows many others, each of which shows many,
 * multiplies: a document of a few thousand clips can be put together to ask for billions of
 * voices. No project that was edited by hand comes near this many. Past it, compound clips add
 * nothing more, in an order that depends on the document alone, so everyone hears the same.
 */
export const PLAN_LIMIT = 200_000;

const heard = new WeakMap<Project['tracks'], Track[]>();

/**
 * The audio tracks of the sequence `view` shows that are heard, in the order they are listed. Mute
 * and solo count within the one sequence: a solo inside a compound clip silences nothing outside it.
 *
 * Kept for each record of tracks. A sequence is gone into once for every compound clip that shows
 * it, and going through all its tracks each time, muted ones too, would cost the one number times
 * the other.
 */
export function heardTracks(view: Project): Track[] {
  let list = heard.get(view.tracks);
  if (!list) {
    const audible = audibleTracks(view);
    heard.set(view.tracks, (list = tracksOf(view).audio.filter((t) => audible.has(t.id))));
  }
  return list;
}

/** Whether one of the audio tracks among `tracks` is marked as one somebody speaks on. */
const anyMarked = memoByRef((tracks: Project['tracks']): boolean =>
  Object.values(tracks).some((t) => t.kind === 'audio' && t.speech),
);

/**
 * Whether a clip can sound at all, wherever it is shown from: sound that is switched on, not muted,
 * and has a file, or is that of a compound clip at the one speed at which it is heard.
 */
export const canSound = (c: Clip): boolean =>
  c.type === 'audio' && c.enabled && !c.audioMuted && (c.seqId != null ? onIdentityClock(c) : !!c.assetId);

/**
 * The clips of a track that can sound, in order of start. Kept for each list of clips: a sequence is
 * gone through once for every compound clip that shows it, and those that never sound would be
 * looked at every time and leave nothing in the plan to count them by.
 */
const soundingOf = memoByRef((list: Clip[]): Clip[] => list.filter(canSound));

/** The clips of a track that are played, in order of start: those that can sound, with their crossfades. */
const playedOn = (view: Project, trackId: ID): Clip[] =>
  soundingOf(withCrossfades(clipsOnTrack(view, trackId), view));

/** For a track's clips in order of start: how far the clips up to and including each one reach. */
const reachOf = memoByRef((list: Clip[]): number[] => {
  const reach: number[] = [];
  let most = -Infinity;
  for (const c of list) reach.push((most = Math.max(most, clipEnd(c))));
  return reach;
});

/**
 * The clips of `list` (in order of start, as those of a track are) that share a frame with
 * `[from, to)`, in that order. Found without looking at the rest: a sequence is gone through once
 * for every compound clip that shows it, and a long one can be shown in many short pieces.
 */
export function within(list: Clip[], from: number, to: number): Clip[] {
  // The first clip that starts at `from` or later.
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start < from) lo = mid + 1;
    else hi = mid;
  }
  const out: Clip[] = [];
  // Before it: on a track whose clips do not overlap, the one clip that can reach into the
  // stretch. Where they do overlap there can be more, as far back as any clip reaches this far.
  const reach = reachOf(list);
  for (let i = lo - 1; i >= 0 && reach[i] > from; i--) if (clipEnd(list[i]) > from) out.push(list[i]);
  out.reverse();
  for (let i = lo; i < list.length && list[i].start < to; i++) out.push(list[i]);
  return out;
}

/**
 * Those of a track's clips, in order of start and as they are played, that end without a fade where
 * none of the others goes on, by id.
 */
const endingShort = memoByRef((list: Clip[]): ReadonlySet<ID> => {
  const reach = reachOf(list);
  const goesOn = (frame: number): boolean => {
    // How many clips begin at `frame` or before it, and whether one of them reaches past it.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].start <= frame) lo = mid + 1;
      else hi = mid;
    }
    return reach[lo - 1] > frame;
  };
  return new Set(list.filter((c) => !c.fadeOut && !goesOn(clipEnd(c))).map((c) => c.id));
});

/** Of a track's clips as they are played, by id: those that begin and those that end at a cut. */
interface Cuts {
  fps: number;
  begin: ReadonlySet<ID>;
  end: ReadonlySet<ID>;
}
const cuts = new WeakMap<Clip[], Cuts>();
/**
 * How many clips that end on one frame of a track are looked at for the one that goes on there. There is
 * one, but for clips that two people have put on the same frames, and a document can hold any number.
 */
const SIDE_BY_SIDE = 4;

/**
 * Those of a track's clips, in order of start and as they are played, that begin without a fade, and
 * those that end without one, but for the places at which the same take goes on in another clip.
 */
function cutsOf(list: Clip[], p: Project): Cuts {
  const fps = fpsOf(p.settings);
  const known = cuts.get(list);
  if (known?.fps === fps) return known;
  const begin = new Set<ID>();
  const end = new Set<ID>();
  // What reaches over a crossfade is asked about as it is in the document: there the clips touch.
  const ending = new Map<number, Clip[]>();
  for (const c of list) {
    const own = asWritten(c);
    const at = clipEnd(own);
    const others = ending.get(at);
    if (!others) ending.set(at, [own]);
    else if (others.length < SIDE_BY_SIDE) others.push(own);
    if (!c.fadeOut) end.add(c.id);
  }
  for (const c of list) {
    const own = asWritten(c);
    const before = ending.get(own.start)?.filter((a) => playsOn(a, own, p)) ?? [];
    for (const a of before) end.delete(a.id);
    if (!c.fadeIn && !before.length) begin.add(c.id);
  }
  const made: Cuts = { fps, begin, end };
  cuts.set(list, made);
  return made;
}

/** The links that hold a picture to what is linked with it, on one timeline. */
const pictured = memoByRef(
  (clips: Project['clips']): ReadonlySet<ID> =>
    new Set(
      Object.values(clips).flatMap((c) => ((c.type === 'video' || c.type === 'image') && c.linkId) || []),
    ),
);

/** One end of what a compound clip plays: the frame of the root timeline, and how it ends there. */
interface Close {
  at: number;
  /** It breaks off: it has no fade there, and nothing follows it. */
  short: boolean;
  /** It is cut: it has no fade there, and is not carried on. */
  cut: boolean;
}

/** The timeline itself, which cuts nothing off. */
const NEVER: Close = { at: Infinity, short: false, cut: false };
const EVER: Close = { ...NEVER, at: -Infinity };

/**
 * How the sound of `c`, a clip in root frames, ends where it is over. `list` are the clips of its track,
 * and `out` is where the compound clip around it is over, which cuts off what would go on.
 */
function endOf(c: Clip, list: Clip[], p: Project, out: Close): Close {
  const at = clipEnd(c);
  if (at < out.at) return { at, short: endingShort(list).has(c.id), cut: cutsOf(list, p).end.has(c.id) };
  return at === out.at && c.fadeOut ? { ...NEVER, at } : out;
}

/** The same of its beginning, where nothing breaks off. */
function beginOf(c: Clip, list: Clip[], p: Project, into: Close): Close {
  const at = c.start;
  if (at > into.at) return { at, short: false, cut: cutsOf(list, p).begin.has(c.id) };
  return at === into.at && c.fadeIn ? { ...NEVER, at } : into;
}

/** A clip moved to another place on the timeline, and the count of plans at which it was last asked for. */
interface Moved {
  clip: Clip;
  used: number;
}
/** The copies of one clip at other places, by how far each is moved, and the size at which to look for ones to let go. */
interface Copies {
  by: Map<number, Moved>;
  sweepAt: number;
}
const copies = new WeakMap<Clip, Copies>();
/** Plans made so far. */
let plans = 0;
/** A copy that no plan has asked for while this many were made is let go when its clip gets another. */
const STALE = 8;

/**
 * `c` as it lies `by` frames later: the same object every time for the same clip and the same
 * distance, for as long as plans keep asking for it. Whoever mixes a plan tells a clip that has
 * changed from one that has not by its identity, and one made anew for every plan would look
 * changed every time. A compound clip that is dragged asks for a new distance at every step, so
 * the copies that plans have stopped asking for are let go.
 */
function movedBy(c: Clip, by: number): Clip {
  if (by === 0) return c;
  let known = copies.get(c);
  if (!known) copies.set(c, (known = { by: new Map(), sweepAt: 8 }));
  let moved = known.by.get(by);
  if (moved) moved.used = plans;
  else {
    if (known.by.size >= known.sweepAt) {
      for (const [distance, old] of known.by) if (plans - old.used > STALE) known.by.delete(distance);
      // The next look comes when it has grown as much again: every look is paid for by that growth.
      known.sweepAt = Math.max(8, 2 * known.by.size);
    }
    known.by.set(by, (moved = { clip: { ...c, start: c.start + by }, used: plans }));
  }
  return moved.clip;
}

/** A plan being put together, with the keys it has given out. */
interface Draft extends AudioPlan {
  stops: Set<string>;
  softIn: Set<string>;
  softOut: Set<string>;
  /** The keys of its buses. */
  busKeys: Set<string>;
  /** The keys of its voices and sends. */
  clipKeys: Set<string>;
  /** How many more voices, sends and buses compound clips may add. */
  room: number;
}

/**
 * Whether `key` may be given out, which it may once. Keys differ by construction as long as no id
 * has a '/' in it, and no id that Tandem makes has. A document is free to hold one, and two things
 * with one key would be one thing to the mixer: the second is left out.
 */
function free(keys: Set<string>, key: string): boolean {
  if (keys.has(key)) return false;
  keys.add(key);
  return true;
}

/** Note for the voice `key` how it begins and ends. `spoken` is whether somebody speaks in it. */
function edges(plan: Draft, key: string, spoken: boolean, begins: Close, ends: Close): void {
  if (ends.short) plan.stops.add(key);
  else if (spoken && ends.cut) plan.softOut.add(key);
  if (spoken && begins.cut) plan.softIn.add(key);
}

/**
 * A compound clip on its way into a plan: as it is played and as the document has it, both in the
 * frames of its own timeline, its key, and how far the frames it shows lie from those it shows them at.
 */
interface Shown {
  clip: Clip;
  own: Clip;
  key: string;
  distance: number;
}

/** One that has its place in a run: itself in root frames, and the frames in which it is heard. */
interface Piece {
  clip: Clip;
  key: string;
  from: number;
  to: number;
}

/** Compound clips that carry on one another, and how far the frames of their sequence lie from the root's. */
interface Run {
  key: string;
  pieces: Piece[];
  by: number;
}

/**
 * The runs of one track that have been begun, by what the piece that carries one on has to be:
 * which sequence it shows, at what distance, and the frame it begins on. They wait in the order
 * they came to end there, and `taken` of them have been carried on.
 */
type Open = Map<string, { runs: Shown[][]; taken: number }>;

/**
 * Put `piece` at the end of the run it carries on, or begin a run with it; returns the run it
 * began. The pieces of a track have to come in an order the document settles: on a track on which
 * clips lie over one another, two runs can end where a piece begins, and it carries on the one
 * that came to end there first. Every piece is looked at once, so the work does not grow with
 * the number of pieces times itself.
 */
function chain(open: Open, piece: Shown): Shown[] | null {
  const c = piece.own;
  const at = (frame: number): string => `${piece.distance}|${frame}|${c.seqId}`;
  const ended = open.get(at(c.start));
  const carried = ended && ended.taken < ended.runs.length ? ended.runs[ended.taken++] : null;
  const run = carried ?? [];
  run.push(piece);
  const end = at(clipEnd(c));
  const ending = open.get(end);
  if (ending) ending.runs.push(run);
  else open.set(end, { runs: [run], taken: 0 });
  return carried ? null : run;
}

/** The compound clip that is played as `clip`, on its way into a plan under the key `key`. */
function shown(clip: Clip, key: string, p: Project): Shown {
  const own = asWritten(clip);
  return { clip, own, key, distance: distanceOf(own, p) };
}

/**
 * The run of `list`, `by` frames later and in the frames `[from, to)`. Only its two ends reach over a
 * cut. Between two pieces the sound goes on, and the one is heard up to the frame the other begins on.
 */
function settled(list: readonly Shown[], by: number, from: number, to: number): Run {
  const last = list.length - 1;
  const pieces = list.map(({ clip, own, key }, i): Piece => {
    const start = (i ? own : clip).start + by;
    const end = clipEnd(i < last ? own : clip) + by;
    return { clip: movedBy(clip, by), key, from: Math.max(from, start), to: Math.min(to, end) };
  });
  // Where clips lie over one another, a piece can be in the frames only by what it reaches over a cut
  // that is not the end of the run after all.
  return {
    key: list[0].key,
    pieces: pieces.filter((piece) => piece.from < piece.to),
    by: list[0].distance + by,
  };
}

const NO_RUNS: Run[] = [];

/**
 * The compound clips among `list` that are heard within the frames `[from, to)`, as runs, in the
 * order their first pieces lie in. `list` holds clips of one track of a sequence in order of
 * start, shown `by` frames later on the root timeline, where their keys begin with `prefix`;
 * `path` is the sequences gone into on the way to them.
 *
 * One that is silent because of where it is reached from cannot be left out before: it takes up
 * room in the plan as if it were heard, so that a plan full of them comes to an end as well.
 */
function runsOn(
  plan: Draft,
  p: Project,
  list: Clip[],
  by: number,
  from: number,
  to: number,
  prefix: string,
  path: readonly ID[],
): Run[] {
  let pieces: Shown[] | null = null;
  for (const c of list) {
    if (c.seqId == null) continue;
    if (Math.min(to, clipEnd(c) + by) <= Math.max(from, c.start + by)) continue;
    if (!sounds(p, c, path)) {
      plan.room--;
      continue;
    }
    (pieces ??= []).push(shown(c, prefix + c.id, p));
  }
  if (!pieces) return NO_RUNS;
  if (pieces.length === 1) return [settled(pieces, by, from, to)];
  const open: Open = new Map();
  const runs: Shown[][] = [];
  for (const piece of pieces) {
    const begun = chain(open, piece);
    if (begun) runs.push(begun);
  }
  return runs.map((run) => settled(run, by, from, to));
}

/**
 * Add what the run `run` of compound clips plays to the plan: each piece as a send, the tracks of
 * their sequence as buses into the first of them, and the clips of the sequence that sound in the
 * frames of the run as voices. The pieces are in root frames, `into` is the bus of the track they
 * are on, `path` the sequences gone into on the way to them, the one being played first. `around` is
 * what the run lies among: the clips of its track as they are played, where the compound clip around
 * it begins and is over, and whether that track is one somebody speaks on.
 */
function enter(
  plan: Draft,
  p: Project,
  run: Run,
  into: string,
  path: readonly ID[],
  around: { list: Clip[]; open: Close; close: Close; speaks: boolean },
): void {
  // The pieces the plan has room and a key for. From the first that it has neither for, the run
  // is left out: what is in the plan of a run is one stretch without a hole.
  const pieces: Piece[] = [];
  for (const piece of run.pieces) {
    if (plan.room <= 0 || !free(plan.clipKeys, piece.key)) break;
    plan.room--;
    pieces.push(piece);
  }
  if (!pieces.length) return;
  const { clip: half, key, from } = pieces[0];
  const { to, clip: last } = pieces[pieces.length - 1];
  const open: Close = { ...beginOf(half, around.list, p, around.open), at: from };
  const close: Close = { ...endOf(last, around.list, p, around.close), at: to };
  pieces.forEach((piece, i) => {
    const send: AudioSend = { key: piece.key, clip: piece.clip, into, from: piece.from, to: piece.to };
    if (pieces.length > 1) {
      send.mix = key;
      if (i > 0) send.prev = pieces[i - 1].key;
      if (i < pieces.length - 1) send.next = pieces[i + 1].key;
    }
    plan.sends.push(send);
  });
  const seq = half.seqId as ID;
  const view = viewOf(p, seq);
  const inside = [...path, seq];
  // A piece begins at the frame of its sequence that `sourceIn` names, and from there on a frame
  // of the sequence is a frame of the timeline: its contents lie this many frames later out here.
  // That is the same number for every piece of a run.
  const { by } = run;
  for (const track of heardTracks(view)) {
    if (plan.room <= 0) return;
    const bus = `${key}/${track.id}`;
    if (!free(plan.busKeys, bus)) continue;
    plan.room--;
    plan.buses.push({ key: bus, track, by, marked: anyMarked(view.tracks), into: key });
    const played = playedOn(view, track.id);
    const list = within(played, from - by, to - by);
    // As for what lowers the music (`speaksFor` in `ducking.ts`): the marks inside count, and where
    // there are none, the one on the track that the compound clip is on.
    const speaks = anyMarked(view.tracks) ? track.speech : around.speaks;
    const inner = { list: played, open, close, speaks };
    // The compound clips on the track are gone into run by run, each run where its first piece lies.
    const runs = runsOn(plan, p, list, by, from, to, `${key}/`, inside);
    let next = 0;
    for (const c of list) {
      if (plan.room <= 0) return;
      const a = Math.max(from, c.start + by);
      const b = Math.min(to, clipEnd(c) + by);
      if (b <= a) continue;
      const own = `${key}/${c.id}`;
      if (c.seqId != null) {
        if (next < runs.length && runs[next].key === own) enter(plan, p, runs[next++], bus, inside, inner);
      } else if (free(plan.clipKeys, own)) {
        plan.room--;
        const clip = movedBy(c, by);
        plan.voices.push({ key: own, clip, bus, from: a, to: b });
        const spoken = speaks || pictured(view.clips).has(c.linkId ?? '');
        edges(plan, own, spoken, beginOf(clip, played, p, open), endOf(clip, played, p, close));
      }
    }
  }
}

/**
 * Whether the sound of the compound clip `c`, reached by way of `path`, is heard at all. It plays
 * at normal speed only: at any other, backwards or held it is silent, here and in every export.
 * And it is silent where its picture draws nothing: its sequence is gone, is one of those on the
 * way to it already, or lies deeper than compound clips can be nested.
 */
function sounds(p: Project, c: Clip, path: readonly ID[]): boolean {
  if (!onIdentityClock(c)) return false;
  const state = instanceState(p, c, path);
  return state === 'ok' || state === 'empty';
}

/**
 * What a search for a sound has found out so far. `silent` holds the stretches of sequences in which
 * nothing is heard, so that a sequence shown a thousand times is searched once. `cut` counts the
 * compound clips that were not gone into because they lie inside themselves: what was found below
 * such a place holds for this way to it only, and is not remembered.
 */
interface Listening {
  silent: Set<string>;
  cut: number;
  steps: number;
}

/**
 * The most clips one search looks at. Only a document put together to be searched for ever has as
 * many that are all silent; past them nothing is taken to be heard.
 */
const LISTEN_LIMIT = 200_000;

/**
 * Whether something is heard in the frames `[from, to)` of the sequence `seq`, reached by way of
 * `path`: whether the plan of a compound clip that shows them would have a voice there with a file
 * that is in the project. It stops at the first it finds.
 */
export function soundWithin(p: Project, seq: ID, from: number, to: number, path: readonly ID[]): boolean {
  return listen(p, seq, from, to, path, { silent: new Set(), cut: 0, steps: 0 });
}

function listen(p: Project, seq: ID, from: number, to: number, path: readonly ID[], l: Listening): boolean {
  const key = `${seq}|${path.length}|${from}|${to}`;
  if (l.silent.has(key)) return false;
  const { cut } = l;
  const view = viewOf(p, seq);
  const inside = [...path, seq];
  for (const track of heardTracks(view)) {
    for (const c of within(playedOn(view, track.id), from, to)) {
      if (++l.steps > LISTEN_LIMIT) return false;
      if (c.seqId == null) {
        if (Object.hasOwn(p.assets, c.assetId as ID)) return true;
        continue;
      }
      const state = instanceState(p, c, inside);
      if (state === 'loop') l.cut++;
      if (state !== 'ok') continue;
      const by = distanceOf(asWritten(c), p);
      if (listen(p, c.seqId, Math.max(from, c.start) - by, Math.min(to, clipEnd(c)) - by, inside, l))
        return true;
    }
  }
  if (l.cut === cut) l.silent.add(key);
  return false;
}

const made = new WeakMap<Project, AudioPlan>();

/**
 * The plan of what `p` sounds like, played as the timeline it shows. The same object every time
 * for the same project.
 *
 * From one project to the next, a clip that has not changed and lies where it lay is the same
 * object in both plans, inside compound clips as well. So the two plans can be compared key by
 * key: a voice whose clip is another object has changed, and no other has.
 */
export function audioPlan(p: Project): AudioPlan {
  const known = made.get(p);
  if (known) return known;
  plans++;
  const buses: AudioBus[] = [];
  const voices: AudioVoice[] = [];
  const audible = new Set<ID>();
  // The clips that are played longer than they are, or with other fades (see `withCrossfades`).
  const longer = new Map<ID, Clip>();
  // Of each track, what is played on it.
  const lists = new Map<ID, Clip[]>();
  for (const track of heardTracks(p)) {
    audible.add(track.id);
    buses.push({ key: track.id, track, by: 0, marked: anyMarked(p.tracks), into: null });
    const list = clipsOnTrack(p, track.id);
    const played = withCrossfades(list, p);
    if (played !== list) for (const c of played) longer.set(c.id, c);
    lists.set(track.id, soundingOf(played));
  }
  const plan: Draft = {
    buses,
    sends: [],
    voices,
    stops: new Set(),
    softIn: new Set(),
    softOut: new Set(),
    busKeys: new Set(),
    clipKeys: new Set(),
    room: PLAN_LIMIT,
  };
  // The clips of the timeline itself that play a file: all of them, whatever compound clips add.
  const halves: Clip[] = [];
  for (const own of Object.values(p.clips)) {
    if (own.type !== 'audio' || !own.enabled || own.audioMuted || !audible.has(own.trackId)) continue;
    const c = longer.get(own.id) ?? own;
    if (c.seqId != null) halves.push(c);
    else if (c.assetId) {
      voices.push({ key: c.id, clip: c, bus: c.trackId, from: c.start, to: clipEnd(c) });
      const list = lists.get(c.trackId)!;
      const spoken = p.tracks[c.trackId].speech || pictured(p.clips).has(c.linkId ?? '');
      edges(plan, c.id, spoken, beginOf(c, list, p, EVER), endOf(c, list, p, NEVER));
    }
  }
  if (halves.length) {
    for (const bus of buses) plan.busKeys.add(bus.key);
    for (const voice of voices) plan.clipKeys.add(voice.key);
    // Compound clips in an order the document settles: where the plan is full, it is full at the
    // same clip for everyone.
    halves.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const path = [p.seq];
    // Those of a track that continue one another go in together, where the first of them lies.
    const open = new Map<ID, Open>();
    const runs: Shown[][] = [];
    for (const c of halves) {
      if (!sounds(p, c, path)) continue;
      let onTrack = open.get(c.trackId);
      if (!onTrack) open.set(c.trackId, (onTrack = new Map()));
      const begun = chain(onTrack, shown(c, c.id, p));
      if (begun) runs.push(begun);
    }
    for (const run of runs) {
      const { trackId } = run[0].clip;
      enter(plan, p, settled(run, 0, -Infinity, Infinity), trackId, path, {
        list: lists.get(trackId)!,
        open: EVER,
        close: NEVER,
        speaks: p.tracks[trackId].speech,
      });
    }
  }
  const { sends, stops, softIn, softOut } = plan;
  const done: AudioPlan = { buses, sends, voices, stops, softIn, softOut };
  made.set(p, done);
  return done;
}

/** The sends of a plan by the key of the send whose buses they take their sound from: the runs. */
const runsOf = memoByRef((plan: AudioPlan) => {
  const runs = new Map<string, AudioSend[]>();
  for (const send of plan.sends) {
    const key = send.mix ?? send.key;
    const run = runs.get(key);
    if (run) run.push(send);
    else runs.set(key, [send]);
  }
  return runs;
});

const NO_SENDS: readonly AudioSend[] = [];

/**
 * The pieces of the run whose first piece has the key `key`, in the order they are heard: the
 * sends that take the sound of the buses whose `into` is `key`. For a compound clip that is a run
 * by itself that is the one send. None for any other key: a later piece of a run is found by the
 * `mix` its send names.
 */
export function piecesOf(plan: AudioPlan, key: string): readonly AudioSend[] {
  return runsOf(plan).get(key) ?? NO_SENDS;
}

/** A voice as one compound clip lets it be heard: in the frames `[from, to)` of the root timeline. */
export interface HeardVoice {
  voice: AudioVoice;
  from: number;
  to: number;
}

/**
 * For every run of a plan, by the key of its first piece: the voices that play through it,
 * however deep inside, in the order they begin to sound, and for each the latest frame that it or
 * one of those before it sounds up to.
 */
const voicesUnder = memoByRef((plan: AudioPlan) => {
  const buses = new Map(plan.buses.map((b): [string, AudioBus] => [b.key, b]));
  const under = new Map<string, AudioVoice[]>();
  for (const voice of plan.voices) {
    // From bus to send to bus, as its sound goes. No way out is longer than compound clips nest.
    let bus = buses.get(voice.bus);
    for (let steps = 0; bus && bus.into !== null && steps < 64; steps++) {
      const list = under.get(bus.into);
      if (list) list.push(voice);
      else under.set(bus.into, [voice]);
      const first = runsOf(plan).get(bus.into)?.[0];
      bus = first ? buses.get(first.into) : undefined;
    }
  }
  const out = new Map<string, { voices: AudioVoice[]; ends: number[] }>();
  for (const [key, voices] of under) {
    voices.sort((a, b) => a.from - b.from);
    let end = -Infinity;
    out.set(key, { voices, ends: voices.map((v) => (end = Math.max(end, v.to))) });
  }
  return out;
});

/**
 * What is heard through the send `key`: the voices that play through the compound clip, however
 * deep inside it, each with the frames in which this compound clip lets it be heard, in the
 * order they begin to sound. For a piece of a run those are the voices of the run that sound
 * within the piece's own frames, and a voice that sounds across a cut is in the answer for the
 * piece on either side of it, with the frames that are that piece's. Whoever draws the sound of
 * one compound clip draws these: the keys of the voices say which run they belong to, not which
 * piece they are heard through.
 *
 * It does not look at every voice of a long run for each of its pieces: only at those that begin
 * before the piece ends, back to where none can reach into it any more.
 */
export function heardThrough(plan: AudioPlan, key: string): HeardVoice[] {
  const send = plan.sends.length ? sendOf(plan).get(key) : undefined;
  const under = send && voicesUnder(plan).get(send.mix ?? send.key);
  if (!send || !under) return [];
  const { voices, ends } = under;
  // The first voice that begins at the end of the piece or after it: none from there on is heard.
  let lo = 0;
  let hi = voices.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (voices[mid].from < send.to) lo = mid + 1;
    else hi = mid;
  }
  const out: HeardVoice[] = [];
  for (let i = lo - 1; i >= 0 && ends[i] > send.from; i--) {
    const voice = voices[i];
    if (voice.to > send.from)
      out.push({ voice, from: Math.max(voice.from, send.from), to: Math.min(voice.to, send.to) });
  }
  return out.reverse();
}

const sendOf = memoByRef(
  (plan: AudioPlan) => new Map(plan.sends.map((s): [string, AudioSend] => [s.key, s])),
);

const busOf = memoByRef((plan: AudioPlan) => new Map(plan.buses.map((b): [string, AudioBus] => [b.key, b])));

/**
 * The compound clip of the timeline being played through which `voice` is heard at `frame`: the
 * outermost of the compound clips it is inside, and where that one is a piece of a run, the piece
 * in whose frames `frame` lies. Whoever has to point at a clip of the timeline for a voice that is
 * inside compound clips points at this one: nothing further in is on the timeline. Null for a
 * voice of the timeline itself, and at a frame at which that compound clip is not heard.
 */
export function outermostAt(plan: AudioPlan, voice: AudioVoice, frame: number): AudioSend | null {
  let run: readonly AudioSend[] = NO_SENDS;
  // From bus to send to bus, as its sound goes. No way out is longer than compound clips nest.
  let bus = busOf(plan).get(voice.bus);
  for (let steps = 0; bus && bus.into !== null && steps < 64; steps++) {
    const pieces = piecesOf(plan, bus.into);
    if (!pieces.length) break;
    run = pieces;
    bus = busOf(plan).get(pieces[0].into);
  }
  // The pieces of a run follow one another frame on frame: the first that ends after the frame.
  let lo = 0;
  let hi = run.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (run[mid].to <= frame) lo = mid + 1;
    else hi = mid;
  }
  return lo < run.length && run[lo].from <= frame ? run[lo] : null;
}
