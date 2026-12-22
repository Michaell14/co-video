/**
 * Sequences: the timelines of a project, and the clips that show one of them (compound clips).
 *
 * A `Project` is always the project seen from one sequence, `p.seq`: its `tracks`, `clips` and
 * `markers` are that sequence's, and `p.sequences` has every sequence. Much code makes a changed
 * copy of a project by hand, `{ ...p, clips }`, for a preview or a step of an operation, and such a
 * copy still carries the old `p.sequences[p.seq]`. So everything here reads a project by one rule:
 * for the sequence a project shows, the records at its top are the ones that count, and what
 * `sequences` says of that sequence is passed over.
 *
 * Clips can show sequences that show sequences, and two people can each make one half of a loop at
 * the same moment. Nothing here assumes there is none: every walk through the sequences ends.
 */
import { DEFAULT_SETTINGS, MAIN, MAX_NEST, mainSequence, makeTrack } from './defaults';
import { type MediaExtent, sourceTimeAt } from './query';
import { type Fps, clipAtRate, fpsOf, framesToSeconds, secondsToFrame, secondsToFrames } from './time';
import type { Clip, ID, Marker, Project, Sequence, Track, TrackKind } from './types';
import { clamp, memoByRef } from './util';

const NO_TRACKS: Readonly<Record<ID, Track>> = Object.freeze({});
const NO_CLIPS: Readonly<Record<ID, Clip>> = Object.freeze({});
const NO_MARKERS: Readonly<Record<ID, Marker>> = Object.freeze({});
/** The main timeline of a project that was handed over without one. */
const EMPTY_MAIN: Sequence = Object.freeze(mainSequence(NO_TRACKS, NO_CLIPS, NO_MARKERS));
const NONE: readonly ID[] = Object.freeze([]);

/** `record[id]`, when the record has such an entry of its own: an id can be any string, `constructor` too. */
const entry = <T>(record: Readonly<Record<ID, T>>, id: ID): T | undefined =>
  Object.hasOwn(record, id) ? record[id] : undefined;

const sequencesOf = new WeakMap<Project, Readonly<Record<ID, Sequence>>>();

/**
 * Every sequence of the project as it is, by id: `p.sequences`, with the sequence that `p` shows
 * made of the records at the top of `p` wherever the two differ. It is `p.sequences` itself when
 * they do not, and the same object every time for the same `p`.
 *
 * The main timeline is always among them. A view of a sequence that does not exist shows nothing,
 * and its records count for nothing.
 */
export function everySequence(p: Project): Readonly<Record<ID, Sequence>> {
  let all = sequencesOf.get(p);
  if (all) return all;
  all = p.sequences;
  const shown = entry(all, p.seq);
  if (shown) {
    if (shown.tracks !== p.tracks || shown.clips !== p.clips || shown.markers !== p.markers)
      all = { ...all, [p.seq]: { ...shown, tracks: p.tracks, clips: p.clips, markers: p.markers } };
  } else if (p.seq === MAIN) {
    all = { ...all, [MAIN]: mainSequence(p.tracks, p.clips, p.markers) };
  }
  if (!Object.hasOwn(all, MAIN)) all = { ...all, [MAIN]: EMPTY_MAIN };
  sequencesOf.set(p, all);
  return all;
}

/** The sequence `seq` as it is (see `everySequence`), or null when the project has none by that id. */
export function sequenceOf(p: Project, seq: ID): Sequence | null {
  return entry(everySequence(p), seq) ?? null;
}

const views = new WeakMap<Project, Map<ID, Project>>();

/**
 * The project seen from the sequence `seq`: `p` itself when that is the one it shows, and
 * otherwise the same view object every time for the same `p`. Its records are the sequence's own
 * objects, so whatever is kept by their identity carries over from one project to the next for as
 * long as that sequence does not change. A sequence that does not exist gives a view with nothing
 * in it.
 */
export function viewOf(p: Project, seq: ID): Project {
  if (seq === p.seq) return p;
  let made = views.get(p);
  if (!made) views.set(p, (made = new Map()));
  let view = made.get(seq);
  if (!view) {
    const all = everySequence(p);
    const s = entry(all, seq);
    view = {
      settings: p.settings,
      assets: p.assets,
      folders: p.folders,
      tracks: s?.tracks ?? NO_TRACKS,
      clips: s?.clips ?? NO_CLIPS,
      markers: s?.markers ?? NO_MARKERS,
      sequences: all,
      seq,
    };
    made.set(seq, view);
    // The way back leads to `p` itself, when `p` is what a view of it would be.
    if (all === p.sequences && entry(all, p.seq)) views.set(view, new Map([[p.seq, p]]));
  }
  return view;
}

/** The project seen from its main timeline. */
export const rootOf = (p: Project): Project => viewOf(p, MAIN);

/** Every clip of every sequence. The same clips whichever sequence `p` shows. */
export function everyClip(p: Project): Clip[] {
  const out: Clip[] = [];
  for (const s of Object.values(everySequence(p))) for (const c of Object.values(s.clips)) out.push(c);
  return out;
}

/** The clip `id` and the sequence it is in, looking first in the one that `p` shows. */
export function findClip(p: Project, id: ID): { clip: Clip; seq: ID } | null {
  const all = everySequence(p);
  const shown = entry(all, p.seq);
  if (shown && Object.hasOwn(shown.clips, id)) return { clip: shown.clips[id], seq: p.seq };
  for (const seq of Object.keys(all)) {
    if (seq !== p.seq && Object.hasOwn(all[seq].clips, id)) return { clip: all[seq].clips[id], seq };
  }
  return null;
}

/**
 * Whether a clip shows a sequence: the picture or the sound of a compound clip. A clip that was put
 * together without the field, as every clip was before there were compound clips, shows none.
 */
export const isCompound = (c: Clip): boolean => c.seqId != null;

const spanOf = memoByRef((clips: Sequence['clips']): { start: number; end: number } | null => {
  let start = Infinity;
  let end = -Infinity;
  for (const c of Object.values(clips)) {
    start = Math.min(start, c.start);
    end = Math.max(end, c.start + c.duration);
  }
  return end > start ? { start, end } : null;
});

/**
 * The frames a sequence covers, from where its first clip starts to where its last one ends. Null
 * when it has no clips or does not exist.
 */
export function sequenceSpan(p: Project, seq: ID): { start: number; end: number } | null {
  const s = sequenceOf(p, seq);
  return s ? spanOf(s.clips) : null;
}

/**
 * The frame the timeline that `p` shows begins on. The main timeline is a programme and begins on
 * frame 0, whatever is there. What is inside a compound clip has kept the frames it had outside,
 * which can be minutes in, and nothing was ever before it: that timeline begins with its contents.
 */
export function timelineStart(p: Project): number {
  return p.seq === MAIN ? 0 : (sequenceSpan(p, p.seq)?.start ?? 0);
}

/** The compound clips among `clips`. Kept for each record of clips: a sequence changes by getting a new one. */
const instancesIn = memoByRef((clips: Sequence['clips']): Clip[] => Object.values(clips).filter(isCompound));

/** The sequences that the clips of a record show, each once. */
const shownIn = memoByRef((clips: Sequence['clips']): readonly ID[] => [
  ...new Set(instancesIn(clips).map((c) => c.seqId as ID)),
]);

/** The clips that show the sequence `seq`, in every sequence, each with the sequence it is in. */
export function instancesOf(p: Project, seq: ID): { clip: Clip; seq: ID }[] {
  const all = everySequence(p);
  const out: { clip: Clip; seq: ID }[] = [];
  for (const holder of Object.keys(all)) {
    for (const clip of instancesIn(all[holder].clips))
      if (clip.seqId === seq) out.push({ clip, seq: holder });
  }
  return out;
}

/** Sequence → the sequences it leads to, one step along: the ones it shows, or the ones that show it. */
type Step = (seq: ID) => readonly ID[];

/** One step down: the sequences that the clips of `seq` show. */
const inside =
  (all: Readonly<Record<ID, Sequence>>): Step =>
  (seq) => {
    const s = entry(all, seq);
    return s ? shownIn(s.clips) : NONE;
  };

const holdersOf = memoByRef((all: Readonly<Record<ID, Sequence>>): Map<ID, ID[]> => {
  const holders = new Map<ID, ID[]>();
  for (const holder of Object.keys(all)) {
    for (const shown of shownIn(all[holder].clips)) {
      const list = holders.get(shown);
      if (list) list.push(holder);
      else holders.set(shown, [holder]);
    }
  }
  return holders;
});

/** One step up: the sequences that have a clip showing `seq`. */
const around = (all: Readonly<Record<ID, Sequence>>): Step => {
  const holders = holdersOf(all);
  return (seq) => holders.get(seq) ?? NONE;
};

/**
 * Whether the sequence `from` shows the sequence `to` somewhere inside it: through one of its own
 * clips, or through a clip of a sequence it shows, however far down. A sequence reaches itself only
 * round a loop.
 */
export function reaches(p: Project, from: ID, to: ID): boolean {
  const step = inside(everySequence(p));
  const seen = new Set<ID>();
  const open = [from];
  for (let seq = open.pop(); seq !== undefined; seq = open.pop()) {
    for (const next of step(seq)) {
      if (next === to) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      open.push(next);
    }
  }
  return false;
}

/** Past this many a count of nested sequences says no more than "too many". */
const DEEPEST = MAX_NEST + 1;

/** How many sequences a count of nested sequences goes through at most where some of them form a loop. */
const CHAIN_STEPS = 20000;

/** Whether some way from `seq` along `step` comes back to a sequence it has been through. */
function loops(step: Step, seq: ID): boolean {
  // Sequences that are being gone through (false) and ones that are done with (true).
  const done = new Map<ID, boolean>([[seq, false]]);
  const open = [{ seq, next: step(seq), i: 0 }];
  while (open.length) {
    const at = open[open.length - 1];
    if (at.i === at.next.length) {
      done.set(at.seq, true);
      open.pop();
      continue;
    }
    const next = at.next[at.i++];
    const state = done.get(next);
    if (state === false) return true;
    if (state === true) continue;
    done.set(next, false);
    open.push({ seq: next, next: step(next), i: 0 });
  }
  return false;
}

/**
 * The longest chain of sequences that leads on from `seq` along `step`, in steps, counted up to
 * `DEEPEST`. A chain never goes through a sequence twice: where it would close a loop it ends, as
 * drawing does.
 */
function chain(step: Step, seq: ID): number {
  // Without a loop, how far it goes on from a sequence does not depend on the way that led there,
  // and is worked out once for each. With one it does, and every chain is walked; a count that is
  // already full ends the walk.
  const known = loops(step, seq) ? null : new Map<string, number>();
  // Walking every chain takes a handful of steps in any project that came about by editing. One
  // that takes more than this was put together for the purpose, and counts as too deep.
  let steps = known ? Infinity : CHAIN_STEPS;
  const path = new Set<ID>([seq]);
  const walk = (at: ID, room: number): number => {
    if (room === 0) return 0;
    if (--steps < 0) return room;
    const key = `${room} ${at}`;
    const found = known?.get(key);
    if (found !== undefined) return found;
    let best = 0;
    for (const next of step(at)) {
      if (path.has(next)) continue;
      path.add(next);
      best = Math.max(best, 1 + walk(next, room - 1));
      path.delete(next);
      if (best === room) break;
    }
    known?.set(key, best);
    return best;
  };
  return walk(seq, DEEPEST);
}

/**
 * How many compound clips deep the sequence `seq` goes below itself: 0 when none of its clips shows
 * a sequence, 1 when one does and that sequence shows none, and so on down the longest such chain.
 * A clip that shows a sequence which does not exist counts as one step. Counted up to
 * `MAX_NEST + 1`, which is already more than can be nested; a chain ends where it would close a loop.
 * Where sequences form loops in such numbers that the chains cannot all be walked, the answer is
 * that most.
 */
export function below(p: Project, seq: ID): number {
  return chain(inside(everySequence(p)), seq);
}

/**
 * How many compound clips deep the sequence `seq` is itself: the longest chain of sequences each of
 * which has a clip showing the one before, starting from `seq`. 0 for the main timeline and for a
 * sequence that no clip shows. Counted like `below`.
 */
export function above(p: Project, seq: ID): number {
  return seq === MAIN ? 0 : chain(around(everySequence(p)), seq);
}

/** Why a compound clip cannot go into the sequence it shows, or into one that sequence shows. */
export const NEST_LOOP = 'A compound clip cannot be placed inside itself.';
/** Why a compound clip cannot go where it would be nested deeper than `MAX_NEST`. */
export const NEST_DEEP = `Compound clips can be nested ${MAX_NEST} deep at most.`;

/**
 * Whether a clip that shows the sequence `seq` may be placed in the sequence that `p` shows: null
 * when it may, and otherwise the sentence that says why not.
 */
export function nestRefusal(p: Project, seq: ID): string | null {
  // The main timeline has every other one inside it, or can get it, and goes into none.
  if (seq === MAIN || seq === p.seq || reaches(p, seq, p.seq)) return NEST_LOOP;
  if (above(p, p.seq) + 1 + below(p, seq) > MAX_NEST) return NEST_DEEP;
  return null;
}

/**
 * What stands between a clip and the sequence it shows, on the way to it that `path` names: the
 * sequences gone into so far, the one being drawn first and the clip's own last. Without `path`
 * the clip is taken to be in the sequence that `p` shows.
 *
 * - `missing`: the project has no such sequence.
 * - `loop`: the sequence is one of those on the way already.
 * - `deep`: it would be the sequence after the `MAX_NEST`th below the first.
 * - `empty`: the sequence has no clips.
 * - `ok`: none of these, and for any clip that is not a compound clip.
 *
 * In the first three the clip draws nothing and is silent. The answer depends on the document and
 * the way alone, so it is the same for everyone.
 */
export function instanceState(
  p: Project,
  c: Clip,
  path: readonly ID[] = [p.seq],
): 'ok' | 'missing' | 'loop' | 'deep' | 'empty' {
  if (c.seqId == null) return 'ok';
  const s = sequenceOf(p, c.seqId);
  if (!s) return 'missing';
  if (path.includes(c.seqId)) return 'loop';
  if (path.length > MAX_NEST) return 'deep';
  return spanOf(s.clips) ? 'ok' : 'empty';
}

/**
 * The stretch of media a clip can show, in seconds on the axis of its `sourceIn`: the whole file
 * for a clip with an asset, and for a compound clip the stretch its sequence covers as it is now.
 * Undefined when there is no such limit: a title, a still, a file of unknown length, a sequence
 * that is empty or missing.
 */
export function mediaExtent(p: Project, c: Clip): MediaExtent | undefined {
  if (c.seqId != null) {
    const span = sequenceSpan(p, c.seqId);
    if (!span) return undefined;
    return { start: framesToSeconds(span.start, p.settings), end: framesToSeconds(span.end, p.settings) };
  }
  const asset = c.assetId ? p.assets[c.assetId] : undefined;
  return asset && asset.duration > 0 ? { start: 0, end: asset.duration } : undefined;
}

/**
 * The frame of its sequence that a compound clip shows at its local frame `localFrame`. Picture and
 * sound both go by this, so they agree on every frame. `sourceIn` says where in the sequence the
 * clip begins, in seconds; at normal speed the answer is that frame plus `localFrame`.
 */
export function innerFrameAt(clip: Clip, localFrame: number, p: Project): number {
  // Outside its own frames (a transition's handle) the clip holds its first or its last one.
  const f = clamp(localFrame, 0, clip.duration - 1);
  const n0 = secondsToFrame(clip.sourceIn, p.settings);
  let n = n0 + Math.floor(secondsToFrames(sourceTimeAt(clip, f, p) - clip.sourceIn, p.settings) + 1e-6);
  // After a change of frame rate a clip that was moved can run one frame past what it shows. Its
  // last frame, when it lands exactly one frame past the end of the sequence, shows the last one.
  const span = clip.seqId ? sequenceSpan(p, clip.seqId) : null;
  if (span && f === clip.duration - 1 && n === span.end && span.end > span.start) n = span.end - 1;
  return n;
}

/**
 * Everything a clip counts in frames, at the frame rate `to` when it is now at `from` (see
 * `clipAtRate`), and for a compound clip also where in its sequence it begins.
 *
 * That place is kept in seconds, and read as the nearest frame. The clips of the sequence are kept
 * in frames, and each change of rate rounds them anew from where the last one left them. After
 * two changes the two no longer agree: a clip that began on frame 2 at 30 frames a second begins
 * on frame 2 at 24 and on frame 3 back at 30, while the second it began at still reads as frame 2.
 * So the frame a compound clip begins on is rounded the way the starts of the clips inside are,
 * and where that is no longer the frame its seconds read as, the seconds are set to it.
 *
 * This is all that can be said of one clip by itself, and what the shared document goes by where
 * it has to re-time a clip on its own. `changeFrameRate`, which has the sequence the clip shows as
 * well, goes on from here to keep the clip on its contents.
 */
export function clipAtFps(c: Clip, from: Fps, to: Fps): Partial<Clip> {
  const k = fpsOf(to) / fpsOf(from);
  const patch = clipAtRate(c, k);
  if (c.seqId != null) {
    const begins = Math.round(secondsToFrame(c.sourceIn, from) * k);
    if (secondsToFrame(c.sourceIn, to) !== begins) patch.sourceIn = framesToSeconds(begins, to);
  }
  return patch;
}

/**
 * A project showing its main timeline, made of flat records: what a test or a file has. Records
 * that are left out are empty, and the settings are the defaults.
 */
export function projectOf(parts: Partial<Omit<Project, 'sequences' | 'seq'>> = {}): Project {
  const main = mainSequence(parts.tracks ?? {}, parts.clips ?? {}, parts.markers ?? {});
  // In the order a project read from a document or a file has always had its records, which is
  // the order they are written to a file in.
  return {
    settings: parts.settings ?? { ...DEFAULT_SETTINGS },
    assets: parts.assets ?? {},
    tracks: main.tracks,
    clips: main.clips,
    folders: parts.folders ?? {},
    markers: main.markers,
    sequences: { [MAIN]: main },
    seq: MAIN,
  };
}

/**
 * A new track for the sequence that `p` shows. Every edit that adds a track makes it with this:
 * made any other way it would be a track of the main timeline, whichever timeline is being edited.
 */
export function trackFor(p: Project, kind: TrackKind, order: number, name?: string): Track {
  return makeTrack(kind, order, name, p.seq);
}
