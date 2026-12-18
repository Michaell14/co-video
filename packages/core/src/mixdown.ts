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
 * Everything in a plan is counted in frames of the timeline being played ("root frames"), and
 * everything has a key that says which occurrence it is: the ids of the compound clips gone into,
 * outermost first, then its own, joined by '/'. On the timeline itself a key is the bare id.
 */
import { audibleTracks, clipEnd, clipsOnTrack, tracksOf } from './query';
import { instanceState, viewOf } from './sequences';
import { secondsToFrame } from './time';
import type { Clip, ID, Project, Track } from './types';
import { memoByRef } from './util';

/** A track's chain of EQ, compressor, fader and pan, and where it plays into. */
export interface AudioBus {
  key: string;
  track: Track;
  /** The key of the send it plays into: the compound clip this is a track of. Null: the master. */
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
}

/** A clip that plays a file. */
export interface AudioVoice {
  key: string;
  /**
   * The clip as it lies on the root timeline, whole: where it starts there, and its own length,
   * gain, fades and keyframes. A compound clip that shows only a part of it does not cut it short
   * here, so that its fades stay where they are in the sequence.
   */
  clip: Clip;
  /** The key of the bus it plays into. */
  bus: string;
  /** The frames `[from, to)` of the root timeline in which it may sound: never more than the clip's own. */
  from: number;
  to: number;
}

export interface AudioPlan {
  buses: AudioBus[];
  sends: AudioSend[];
  voices: AudioVoice[];
}

/**
 * The most that compound clips add to one plan, counted in voices, sends and buses. Every compound
 * clip adds what it shows once more, and one that shows many others, each of which shows many,
 * multiplies: a document of a few thousand clips can be put together to ask for billions of
 * voices. No project that was edited by hand comes near this many. Past it, compound clips add
 * nothing more, in an order that depends on the document alone, so everyone hears the same.
 */
export const PLAN_LIMIT = 200_000;

/** Whether a clip plays what it shows as it is: at normal speed, forwards, on no ramp, not held. */
const onIdentityClock = (c: Clip): boolean => c.speed === 1 && !c.ramp && !c.reverse && !c.freeze;

const heard = new WeakMap<Project['tracks'], Track[]>();

/**
 * The audio tracks of the sequence `view` shows that are heard, in the order they are listed. Mute
 * and solo count within the one sequence: a solo inside a compound clip silences nothing outside it.
 *
 * Kept for each record of tracks. A sequence is gone into once for every compound clip that shows
 * it, and going through all its tracks each time, muted ones too, would cost the one number times
 * the other.
 */
function heardTracks(view: Project): Track[] {
  let list = heard.get(view.tracks);
  if (!list) {
    const audible = audibleTracks(view);
    heard.set(view.tracks, (list = tracksOf(view).audio.filter((t) => audible.has(t.id))));
  }
  return list;
}

/** For a track's clips in order of start: how far the clips up to and including each one reach. */
const reachOf = memoByRef((list: Clip[]): number[] => {
  const reach: number[] = [];
  let most = -Infinity;
  for (const c of list) reach.push((most = Math.max(most, clipEnd(c))));
  return reach;
});

/**
 * The clips of `list` (a track's clips in order of start) that share a frame with `[from, to)`, in
 * that order. Found without looking at the rest of the track: a sequence is gone through once for
 * every compound clip that shows it, and a long one can be shown in many short pieces.
 */
function within(list: Clip[], from: number, to: number): Clip[] {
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

/**
 * Add what the compound clip `half` plays to the plan: itself as a send, the tracks of its
 * sequence as buses into it, and the clips of the sequence that sound in `[from, to)` as voices.
 * `half` is in root frames, `key` is its own, `into` the bus of the track it is on, `path` the
 * sequences gone into on the way to it, the one being played first.
 */
function enter(
  plan: Draft,
  p: Project,
  half: Clip,
  key: string,
  into: string,
  path: readonly ID[],
  from: number,
  to: number,
): void {
  if (plan.room <= 0 || !free(plan.clipKeys, key)) return;
  plan.room--;
  plan.sends.push({ key, clip: half, into, from, to });
  const seq = half.seqId as ID;
  const view = viewOf(p, seq);
  const inside = [...path, seq];
  // The clip begins at the frame of its sequence that `sourceIn` names, and from there on a frame
  // of the sequence is a frame of the timeline: its contents lie this many frames later out here.
  const by = half.start - secondsToFrame(half.sourceIn, p.settings);
  for (const track of heardTracks(view)) {
    if (plan.room <= 0) return;
    const bus = `${key}/${track.id}`;
    if (!free(plan.busKeys, bus)) continue;
    plan.room--;
    plan.buses.push({ key: bus, track, into: key });
    for (const c of within(clipsOnTrack(view, track.id), from - by, to - by)) {
      if (plan.room <= 0) return;
      if (c.type !== 'audio' || !c.enabled || c.audioMuted) continue;
      const a = Math.max(from, c.start + by);
      const b = Math.min(to, clipEnd(c) + by);
      if (b <= a) continue;
      const own = `${key}/${c.id}`;
      if (c.seqId != null) {
        if (sounds(p, c, inside)) enter(plan, p, movedBy(c, by), own, bus, inside, a, b);
      } else if (c.assetId && free(plan.clipKeys, own)) {
        plan.room--;
        plan.voices.push({ key: own, clip: movedBy(c, by), bus, from: a, to: b });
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
  for (const track of heardTracks(p)) {
    audible.add(track.id);
    buses.push({ key: track.id, track, into: null });
  }
  // The clips of the timeline itself that play a file: all of them, whatever compound clips add.
  const halves: Clip[] = [];
  for (const c of Object.values(p.clips)) {
    if (c.type !== 'audio' || !c.enabled || c.audioMuted || !audible.has(c.trackId)) continue;
    if (c.seqId != null) halves.push(c);
    else if (c.assetId) voices.push({ key: c.id, clip: c, bus: c.trackId, from: c.start, to: clipEnd(c) });
  }
  const plan: Draft = { buses, sends: [], voices, busKeys: new Set(), clipKeys: new Set(), room: PLAN_LIMIT };
  if (halves.length) {
    for (const bus of buses) plan.busKeys.add(bus.key);
    for (const voice of voices) plan.clipKeys.add(voice.key);
    // Compound clips in an order the document settles: where the plan is full, it is full at the
    // same clip for everyone.
    halves.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const path = [p.seq];
    for (const c of halves)
      if (sounds(p, c, path)) enter(plan, p, c, c.id, c.trackId, path, c.start, clipEnd(c));
  }
  const done: AudioPlan = { buses: plan.buses, sends: plan.sends, voices: plan.voices };
  made.set(p, done);
  return done;
}
